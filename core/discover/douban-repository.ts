/**
 * 豆瓣发现大厅仓库（对齐安卓 DoubanDiscoverRepository.kt）：分类列表 + 双层缓存。
 * 内存层 30 分钟（同进程切分类 0 请求）；磁盘层 30 分钟（二次冷启毫秒级出海报），
 * 接口失败时用过期磁盘缓存兜底。构造时不发请求。
 */
import { DOUBAN_PAGE_LIMIT, DOUBAN_REFERER, doubanFilterForHome, doubanUrlOf, parseDouban, parseDoubanCache, serializeDoubanCache, type DoubanCacheEntry, type DoubanItem } from './douban-parser'

export const DOUBAN_TIMEOUT_MS = 6000
export const DOUBAN_MEM_TTL_MS = 30 * 60 * 1000
export const DOUBAN_DISK_TTL_MS = 30 * 60 * 1000
const DOUBAN_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export interface DoubanLoad {
  items: DoubanItem[]
  /** 命中任一层缓存 */
  cached: boolean
  /** 用的是过期磁盘缓存（接口失败了） */
  stale: boolean
  /** 接口返回空（通常 = 被限流），需要展示重试 */
  failed: boolean
  /** 是否还有下一页 */
  hasMore: boolean
}

export interface DoubanResponse {
  readonly status: number
  readonly body: string
}

/** 平台传输层与磁盘缓存（鸿蒙上分别是 NetworkKit 与文件/Preferences） */
export interface DoubanDeps {
  readonly fetch: (url: string, headers: Readonly<Record<string, string>>) => Promise<DoubanResponse>
  /** 磁盘键 → 缓存文本；没有返回空串 */
  readonly readDisk: (key: string) => Promise<string>
  readonly writeDisk: (key: string, text: string) => Promise<void>
  readonly removeDisk: (key: string) => Promise<void>
  readonly clock?: () => number
}

/** 失败原因（供 UI 显示温和的重试条） */
export class DoubanError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'DoubanError'
    this.status = status
  }
}

export function doubanHttpMessage(status: number): string {
  if (status === 403 || status === 418) {
    return `豆瓣暂时限制访问（HTTP ${status}）`
  }
  if (status === 429) {
    return '请求太频繁（HTTP 429）'
  }
  if (status >= 500 && status <= 599) {
    return `豆瓣服务异常（HTTP ${status}）`
  }
  return `豆瓣返回 HTTP ${status}`
}

function safeName(s: string): string {
  let out = ''
  for (const ch of s) {
    out += /[A-Za-z0-9_-]/.test(ch) ? ch : '_'
  }
  return out
}

export class DoubanDiscoverRepository {
  private readonly deps: DoubanDeps
  private readonly clock: () => number
  private readonly mem: Map<string, DoubanCacheEntry> = new Map()

  constructor(deps: DoubanDeps) {
    this.deps = deps
    this.clock = deps.clock ?? ((): number => Date.now())
  }

  /** 诊断用：内存层条数 */
  stats(): number {
    return this.mem.size
  }

  async load(categoryId: string, force: boolean = false): Promise<DoubanLoad> {
    return this.loadPage(categoryId, 0, force)
  }

  async loadPage(categoryId: string, start: number = 0, force: boolean = false): Promise<DoubanLoad> {
    if (categoryId.trim().length === 0) {
      return { items: [], cached: false, stale: false, failed: false, hasMore: false }
    }
    const offset = Math.max(0, Math.trunc(start))
    const cacheKey = offset === 0 ? categoryId : `${categoryId}_p${offset}`
    const half = DOUBAN_PAGE_LIMIT / 2

    if (!force) {
      const hit = this.mem.get(cacheKey)
      if (hit !== undefined && this.clock() - hit.at < DOUBAN_MEM_TTL_MS) {
        return { items: hit.items.slice(), cached: true, stale: false, failed: false, hasMore: hit.items.length >= half }
      }
      const disk = await this.readDisk(cacheKey)
      if (disk !== null && this.clock() - disk.at < DOUBAN_DISK_TTL_MS) {
        this.mem.set(cacheKey, disk)
        return { items: disk.items.slice(), cached: true, stale: false, failed: false, hasMore: disk.items.length >= half }
      }
    }

    try {
      const rawItems = await this.fetchPage(categoryId, offset)
      const items = doubanFilterForHome(categoryId, rawItems)
      if (items.length === 0) {
        return { items: [], cached: false, stale: false, failed: offset === 0, hasMore: false }
      }
      const entry: DoubanCacheEntry = { at: this.clock(), items }
      this.mem.set(cacheKey, entry)
      await this.deps.writeDisk(doubanDiskFileOf(cacheKey), serializeDoubanCache(entry))
      return { items: items.slice(), cached: false, stale: false, failed: false, hasMore: rawItems.length >= DOUBAN_PAGE_LIMIT }
    } catch (e) {
      const stale = await this.readDisk(cacheKey)
      if (stale !== null && stale.items.length > 0) {
        return { items: stale.items.slice(), cached: true, stale: true, failed: false, hasMore: stale.items.length >= half }
      }
      throw e instanceof DoubanError ? e : new DoubanError(e instanceof Error ? e.message : String(e), 0)
    }
  }

  private async fetchPage(categoryId: string, offset: number): Promise<DoubanItem[]> {
    const url = doubanUrlOf(categoryId, offset)
    if (url.length === 0) {
      return []
    }
    const resp = await this.deps.fetch(url, {
      'User-Agent': DOUBAN_UA,
      // 豆瓣 JSON 接口不带 Referer 更容易被 418 拦
      Referer: DOUBAN_REFERER,
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'zh-CN,zh;q=0.9',
    })
    if (resp.status < 200 || resp.status > 299) {
      throw new DoubanError(doubanHttpMessage(resp.status), resp.status)
    }
    return parseDouban(categoryId, resp.body)
  }

    /** 坏缓存直接删，不让它每次都拖一遍解析 */
  private async readDisk(cacheKey: string): Promise<DoubanCacheEntry | null> {
    const raw = await this.deps.readDisk(doubanDiskFileOf(cacheKey))
    if (raw.length === 0) {
      return null
    }
    const entry = parseDoubanCache(raw)
    if (entry === null) {
      await this.deps.removeDisk(doubanDiskFileOf(cacheKey))
      return null
    }
    return entry
  }
}

/** 平台层的磁盘键统一加前缀，清理缓存时可按前缀整体删 */
export function doubanDiskFileOf(cacheKey: string): string {
  return `douban_discover_${safeName(cacheKey)}.json`
}
