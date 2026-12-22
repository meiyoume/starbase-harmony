/**
 * 原生多源搜盘引擎（对齐安卓 PanSearchEngine.kt v3.2.2 的流式渐进聚合）。
 *
 * 四条硬规矩：
 *  1. 单源超时，失败静默跳过 —— 任何一个源挂掉都不能让整页空白；
 *  2. 按源独立冷却 —— 单源最小间隔 1.5s，403/429 只冷却它自己 45s，其余源毫秒级照常返回；
 *  3. 失败不缓存 —— 只有至少拿到 1 条有效结果才写 5 分钟缓存；
 *  4. 冷启动零外网 —— 构造时不发任何请求，第一次 search 才建连。
 */
import { objOf, strOf } from '../quark/models'
import {
  buildPanSouPostBody, getUrlFor, isNonVideoResource, methodUpperOf, normalizeKeyword, parseJsonText,
  simplifyKeyword, sortByTime, type PanProtocol, type PanResource, type PanSearchResult, type PanSourceConfig,
  type PanSourceStat,
} from './pan-parser'
import {
  hashScore, parsePanHtml, parsePanSouJson, parseSaveUrl, parseSseHashes, parseSsePlain, parseYunso,
  resourceFromDecryptedHash, type HashItem,
} from './pan-protocols'

export const PAN_SOURCE_TIMEOUT_MS = 12000
export const PAN_RETRY_DELAY_MS = 800
export const PAN_CACHE_TTL_MS = 5 * 60 * 1000
export const PAN_MIN_INTERVAL_MS = 1500
export const PAN_COOLDOWN_MS = 45000
export const PAN_MAX_PER_SOURCE = 60
export const PAN_MAX_TOTAL = 60
export const PAN_HASH_DECRYPT_MAX = 15
export const PAN_DECRYPT_CONCURRENCY = 3
export const PAN_DECRYPT_TIMEOUT_MS = 6000
export const PANSOU_TOP_DECRYPT_URL = 'https://pansou.top/api/other/save_url'
export const PAN_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/** 平台传输层：只负责发请求 */
export interface PanTransport {
  send(req: { readonly url: string; readonly method: 'GET' | 'POST'; readonly headers: Readonly<Record<string, string>>; readonly body: string }): Promise<{ readonly status: number; readonly body: string }>
}

/** 默认免费搜盘接口源（2026-12-11 实网逐个复测后的清单，与安卓 DefaultPanSites.SOURCES 一致） */
export const DEFAULT_PAN_SOURCES: readonly PanSourceConfig[] = [
  {
    id: 'pansou-io', name: 'PanSou 聚合',
    endpoint: 'https://api.pansou.io/api/search?kw={kw}&res=merge&src=all&cloud_types=quark',
    enabled: true, builtin: true, method: 'GET', protocol: 'json',
  },
  {
    id: 'pansou-im', name: '盘搜 IM',
    endpoint: 'https://www.pansou.im/api/other/web_search?title={kw}&is_type=quark&limit=50',
    enabled: true, builtin: true, method: 'GET', protocol: 'sse',
  },
  {
    id: 'pansou-top', name: '盘搜 TOP',
    endpoint: 'https://pansou.top/api/other/web_search?title={kw}&is_type=quark&limit=20',
    enabled: true, builtin: true, method: 'GET', protocol: 'sse_hash',
  },
  {
    id: 'pansou', name: 'PanSou 备用',
    endpoint: 'https://so.252035.xyz/api/search',
    enabled: false, builtin: true, method: 'POST', protocol: 'json',
  },
]

/** 首页热搜胶囊 */
export const PAN_HOT_KEYWORDS: readonly string[] = ['流浪地球', '肖申克的救赎', '庆余年', '沙丘', '三体', '奥本海默', '霸王别姬', '阿凡达']

interface SourceGate {
  lastRequestAt: number
  cooldownUntil: number
  lastError: string
}

interface CacheEntry {
  at: number
  value: PanSearchResult
}

interface HttpOutcome {
  code: number
  text: string
}

export interface PanEngineDeps {
  readonly transport: PanTransport
  readonly sources?: () => readonly PanSourceConfig[]
  readonly clock?: () => number
  /** 节流 / 重试间隔；平台层注入真实延时 */
  readonly delayFn?: ((ms: number) => Promise<void>) | null
  /** 一次性定时器（请求超时与总闸用）；平台层注入真实 setTimeout / clearTimeout */
  readonly setTimer?: (fn: () => void, ms: number) => number
  readonly clearTimer?: (id: number) => void
  readonly random?: () => number
  /** 解密第二段请求的并发上限（默认 3：同一主机同一接口，再高会被判频控） */
  readonly decryptConcurrency?: number
}

export class PanSearchEngine {
  private readonly transport: PanTransport
  private readonly sourcesProvider: () => readonly PanSourceConfig[]
  private readonly clock: () => number
  private readonly delayFn: ((ms: number) => Promise<void>) | null
  private readonly setTimer: ((fn: () => void, ms: number) => number) | null
  private readonly clearTimer: ((id: number) => void) | null
  private readonly random: () => number
  private readonly decryptConcurrency: number
  private readonly cache: Map<string, CacheEntry> = new Map()
  private readonly gates: Map<string, SourceGate> = new Map()

  constructor(deps: PanEngineDeps) {
    this.transport = deps.transport
    this.sourcesProvider = deps.sources ?? ((): readonly PanSourceConfig[] => DEFAULT_PAN_SOURCES)
    this.clock = deps.clock ?? ((): number => Date.now())
    this.delayFn = deps.delayFn ?? null
    this.setTimer = deps.setTimer ?? null
    this.clearTimer = deps.clearTimer ?? null
    this.random = deps.random ?? Math.random
    this.decryptConcurrency = deps.decryptConcurrency ?? PAN_DECRYPT_CONCURRENCY
  }

  private gateOf(id: string): SourceGate {
    let g = this.gates.get(id)
    if (g === undefined) {
      g = { lastRequestAt: 0, cooldownUntil: 0, lastError: '' }
      this.gates.set(id, g)
    }
    return g
  }

  /** 当前正在冷却的源数量（UI 小灰字用） */
  coolingCount(): number {
    const now = this.clock()
    let n = 0
    for (const src of this.sourcesProvider()) {
      if (src.enabled && this.gateOf(src.id).cooldownUntil > now) {
        n++
      }
    }
    return n
  }

  /** 诊断用：源总数 / 启用数 / 缓存条数 */
  stats(): { all: number; enabled: number; cached: number } {
    const all = this.sourcesProvider()
    return { all: all.length, enabled: all.filter((s) => s.enabled).length, cached: this.cache.size }
  }

  /** 等全部源结束再返回的便捷入口（取流末帧） */
  async search(keyword: string, force: boolean = false): Promise<PanSearchResult> {
    return this.searchStream(keyword, force, () => {})
  }

  /** 回调式流式搜索：每产出一帧就回调一次，页面直接渲染渐进结果 */
  async searchStream(
    keyword: string,
    force: boolean,
    onFrame: (frame: PanSearchResult) => void,
  ): Promise<PanSearchResult> {
    const q = normalizeKeyword(keyword)
    if (q.length === 0) {
      const empty: PanSearchResult = { query: '', items: [], sources: [], cached: false, searchingCount: 0 }
      onFrame(empty)
      return empty
    }
    let last: PanSearchResult | null = null
    for await (const frame of this.searchFlow(q, force, false)) {
      last = frame
      onFrame(frame)
    }
    return last ?? { query: q, items: [], sources: [], cached: false, searchingCount: 0 }
  }

  /**
   * 流式渐进聚合：所有启用的源并发启动，任何一个源返回就立刻合并去重排序并产出一帧；
   * 帧里带 searchingCount（还有几个源在路上）；全部结束或到总闸后产出终帧。
   */
  async *searchFlow(keyword: string, force: boolean = false, fromCache: boolean = true): AsyncGenerator<PanSearchResult, void, void> {
    const q = normalizeKeyword(keyword)
    if (q.length === 0) {
      yield { query: '', items: [], sources: [], cached: false, searchingCount: 0 }
      return
    }
    if (!force && fromCache) {
      const hit = this.cache.get(q)
      if (hit !== undefined && this.clock() - hit.at < PAN_CACHE_TTL_MS) {
        yield { ...hit.value, cached: true }
        return
      }
    }

    const all = this.sourcesProvider()
    const now = this.clock()
    const cooled: PanSourceStat[] = []
    const active: PanSourceConfig[] = []
    for (const src of all) {
      const gate = this.gateOf(src.id)
      if (!src.enabled) {
        continue
      }
      if (gate.cooldownUntil > now) {
        cooled.push({ id: src.id, name: src.name, ok: false, count: 0, cooled: true, ms: 0, error: `冷却中（${Math.max(1, Math.trunc((gate.cooldownUntil - now) / 1000))}s）` })
      } else {
        active.push(src)
      }
    }
    if (active.length === 0) {
      yield { query: q, items: [], sources: cooled, cached: false, searchingCount: 0 }
      return
    }

    const startedAt = this.clock()
    const done = new Map<string, { items: PanResource[]; stat: PanSourceStat }>()
    const pending = new Set<string>(active.map((s) => s.id))
    const frame = (): PanSearchResult => {
      const lists: PanResource[][] = []
      const stats: PanSourceStat[] = cooled.slice()
      for (const src of active) {
        const d = done.get(src.id)
        if (d !== undefined) {
          lists.push(d.items)
          stats.push(d.stat)
        }
      }
      return { query: q, items: rankAndDedupe(q, lists), sources: stats, cached: false, searchingCount: pending.size }
    }

    // 立即发一帧"已开始"，让 UI 马上显示加载态
    yield frame()

    const queue: Array<{ id: string; payload: { items: PanResource[]; stat: PanSourceStat } }> = []
    const workers: Promise<void>[] = active.map((src) => this.searchOne(src, q).then(
      (payload) => {
        queue.push({ id: src.id, payload })
      },
      () => {
        // searchOne 永不 reject；这里只是兜底
      },
    ))

    // 总闸：超过 SOURCE_TIMEOUT_MS 就收尾，未回的源补一条明确的超时 stats
    const deadline = startedAt + PAN_SOURCE_TIMEOUT_MS
    let timedOut = false
    while (pending.size > 0) {
      if (queue.length === 0) {
        const allDone = await this.raceUntil(workers, deadline)
        // 等待期间落地的结果先收进帧，再判断是否收尾
        if (queue.length > 0) {
          while (queue.length > 0) {
            const got = queue.shift()
            if (got === undefined) {
              break
            }
            done.set(got.id, got.payload)
            pending.delete(got.id)
            if (pending.size > 0) {
              yield frame()
            }
          }
          continue
        }
        if (allDone) {
          break
        }
        if (this.clock() >= deadline) {
          timedOut = true
          break
        }
      } else {
        const got = queue.shift()
        if (got === undefined) {
          break
        }
        done.set(got.id, got.payload)
        pending.delete(got.id)
        if (pending.size > 0) {
          yield frame()
        }
      }
    }

    // 超时未回的源补 stats —— 绝不让它凭空消失
    for (const src of active) {
      if (pending.has(src.id)) {
        timedOut = true
        done.set(src.id, { items: [], stat: { id: src.id, name: src.name, ok: false, count: 0, cooled: false, ms: this.clock() - startedAt, error: `响应超时（${PAN_SOURCE_TIMEOUT_MS / 1000}s）` } })
      }
    }
    pending.clear()

    let finalFrame = frame()
    // 正常收尾（没有源超时）且完整关键词 0 条 → 自动精简词补搜一次
    if (finalFrame.items.length === 0 && !timedOut) {
      const simpler = simplifyKeyword(q)
      if (simpler.length > 0) {
        const retry = await this.round(simpler, all, cooled)
        if (retry.items.length > 0) {
          finalFrame = { query: q, items: retry.items, sources: retry.sources, cached: false, searchingCount: 0 }
        }
      }
    }

    yield finalFrame
    if (finalFrame.items.length > 0) {
      this.cache.set(q, { at: this.clock(), value: finalFrame })
    }
  }

  /**
   * 等待：全部 worker 完成，或到达 deadline。返回是否全部完成。
   * 未注入延时时无法轮询，直接等全部完成（生产环境由平台层保证注入）。
   */
  private raceUntil(workers: readonly Promise<void>[], deadline: number): Promise<boolean> {
    let done = false
    const all = Promise.all(workers).then((): boolean => {
      done = true
      return true
    })
    if (this.setTimer === null || this.clearTimer === null) {
      return all
    }
    const setTimer = this.setTimer
    const clearTimer = this.clearTimer
    const left = deadline - this.clock()
    if (left <= 0) {
      return Promise.resolve(false)
    }
    const alarm = new Promise<boolean>((resolve) => {
      const id = setTimer(() => {
        resolve(done)
      }, left)
      all.then(() => {
        clearTimer(id)
      })
    })
    return Promise.race([all, alarm])
  }

  /** 一轮并发搜索（供补搜复用） */
  private async round(keyword: string, all: readonly PanSourceConfig[], baseStats: readonly PanSourceStat[]): Promise<PanSearchResult> {
    const now = this.clock()
    const active = all.filter((s) => s.enabled && this.gateOf(s.id).cooldownUntil <= now)
    const lists: PanResource[][] = []
    const stats: PanSourceStat[] = baseStats.slice()
    const deadline = now + PAN_SOURCE_TIMEOUT_MS
    const jobs = active.map(async (src) => {
      const payload = await this.searchOne(src, keyword)
      lists.push(payload.items)
      stats.push(payload.stat)
    })
    await this.raceUntil(jobs.map((j) => j.then(() => undefined)), deadline)
    return { query: keyword, items: rankAndDedupe(keyword, lists), sources: stats, cached: false, searchingCount: 0 }
  }

  /** 单源抓取 + 解析。永不抛异常 —— 所有失败折算成 ok=false */
  private async searchOne(src: PanSourceConfig, q: string): Promise<{ items: PanResource[]; stat: PanSourceStat }> {
    const t0 = this.clock()
    const gate = this.gateOf(src.id)

    // 单源最小间隔：只对本源生效
    const since = t0 - gate.lastRequestAt
    if (gate.lastRequestAt > 0 && since < PAN_MIN_INTERVAL_MS) {
      await this.pause(PAN_MIN_INTERVAL_MS - since)
    }
    gate.lastRequestAt = this.clock()

    let body = await this.fetch(src, q)
    // 抖动码温和重试一次（先重试再判冷却：连接级 403 一次就恢复，真限流重试仍 403）
    if (body.code === 502 || body.code === 503 || body.code === 504 || body.code === 403) {
      await this.pause(PAN_RETRY_DELAY_MS)
      gate.lastRequestAt = this.clock()
      body = await this.fetch(src, q)
    }
    // POST 撞 400/405 → 串行回退 GET 重试一次
    let httpCode = body.code
    let payload = body.text
    if (methodUpperOf(src) === 'POST' && (httpCode === 400 || httpCode === 405)) {
      const fb = await this.fetch(src, q, false)
      httpCode = fb.code
      payload = fb.text
    }

    if (payload.indexOf('ERR:') === 0) {
      const reason = payload.substring(4)
      if (httpCode === 403 || httpCode === 429) {
        gate.cooldownUntil = this.clock() + PAN_COOLDOWN_MS
      }
      gate.lastError = reason
      return { items: [], stat: { id: src.id, name: src.name, ok: false, count: 0, cooled: false, ms: this.clock() - t0, error: reason } }
    }

    let items: PanResource[] = []
    try {
      items = await this.parseByProtocol(src, payload)
    } catch {
      const why = '数据解析失败'
      gate.lastError = why
      return { items: [], stat: { id: src.id, name: src.name, ok: false, count: 0, cooled: false, ms: this.clock() - t0, error: why } }
    }
    if (items.length > PAN_MAX_PER_SOURCE) {
      items = items.slice(0, PAN_MAX_PER_SOURCE)
    }
    // 成功：清掉冷却与错误（源恢复了就该立刻用回来）
    gate.cooldownUntil = 0
    gate.lastError = ''
    return { items, stat: { id: src.id, name: src.name, ok: true, count: items.length, cooled: false, ms: this.clock() - t0, error: '' } }
  }

  private async parseByProtocol(src: PanSourceConfig, payload: string): Promise<PanResource[]> {
    const p: PanProtocol = src.protocol
    if (p === 'json') {
      return sortByTime(parsePanSouJson(parseJsonText(payload), src.name))
    }
    if (p === 'html') {
      return parsePanHtml(payload, src.name)
    }
    if (p === 'sse') {
      return sortByTime(parseSsePlain(payload, src.name))
    }
    if (p === 'yunso') {
      return sortByTime(parseYunso(payload, src.name))
    }
    // sse_hash：先过滤非影视、按"像正片"打分，只解前 N 条，并发受限
    const all = parseSseHashes(payload).filter((h) => !isNonVideoResource(h.title))
    const ranked = all
      .map((h, i) => ({ h, i }))
      .sort((a, b) => {
        const d = hashScore(b.h.title) - hashScore(a.h.title)
        return d !== 0 ? d : a.i - b.i
      })
      .map((x) => x.h)
      .slice(0, PAN_HASH_DECRYPT_MAX)
    const decrypted = await this.decryptHashes(ranked)
    const out: PanResource[] = []
    for (let i = 0; i < ranked.length; i++) {
      const r = resourceFromDecryptedHash(ranked[i], decrypted[i] ?? '', src.name)
      if (r !== null) {
        out.push(r)
      }
    }
    return sortByTime(out)
  }

  /** 批量解密（并发受限）；返回与入参等长同序的列表，失败位置是空串 */
  private async decryptHashes(items: readonly HashItem[]): Promise<string[]> {
    const out: string[] = items.map(() => '')
    let next = 0
    const worker = async (): Promise<void> => {
      for (;;) {
        const i = next
        next++
        if (i >= items.length) {
          return
        }
        out[i] = await this.decryptHash(items[i].hash)
      }
    }
    const workers: Promise<void>[] = []
    for (let k = 0; k < Math.min(this.decryptConcurrency, Math.max(1, items.length)); k++) {
      workers.push(worker())
    }
    await Promise.all(workers)
    return out
  }

  /** pansou.top 第二段：把站内哈希换成真夸克链；失败一律返回空串 */
  private async decryptHash(hash: string): Promise<string> {
    if (hash.trim().length === 0) {
      return ''
    }
    try {
      const resp = await this.withTimeout(
        this.transport.send({
          url: PANSOU_TOP_DECRYPT_URL,
          method: 'POST',
          headers: { 'User-Agent': PAN_UA, Accept: 'application/json', Origin: 'https://pansou.top', Referer: 'https://pansou.top/' },
          body: JSON.stringify({ url: encodeURIComponent(hash), title: '' }),
        }),
        PAN_DECRYPT_TIMEOUT_MS,
      )
      return parseSaveUrl(resp.body)
    } catch {
      return ''
    }
  }

  /** 一次带超时的抓取；任何网络异常折算成 ERR: 文本 */
  private async fetch(src: PanSourceConfig, q: string, usePost: boolean = methodUpperOf(src) === 'POST'): Promise<HttpOutcome> {
    const postBase = src.endpoint.split('?')[0] ?? ''
    const url = usePost ? postBase : getUrlFor(src, q)
    const accept = src.protocol === 'html'
      ? 'text/html,*/*'
      : src.protocol === 'sse' || src.protocol === 'sse_hash'
        ? 'text/event-stream'
        : 'application/json,text/plain,*/*'
    const headers: Record<string, string> = {
      'User-Agent': PAN_UA,
      Accept: accept,
      'Accept-Language': 'zh-CN,zh;q=0.9',
    }
    if (usePost) {
      headers['Content-Type'] = 'application/json; charset=utf-8'
    }
    try {
      const resp = await this.withTimeout(
        this.transport.send({ url, method: usePost ? 'POST' : 'GET', headers, body: usePost ? buildPanSouPostBody(q) : '' }),
        PAN_SOURCE_TIMEOUT_MS,
      )
      if (resp.status < 200 || resp.status > 299) {
        return { code: resp.status, text: `ERR:${httpHint(resp.status)}` }
      }
      return { code: resp.status, text: resp.body }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      const timedOut = msg.indexOf('timeout') >= 0 || msg === 'ETIMEDOUT'
      return { code: 0, text: `ERR:${timedOut ? `响应超时（${PAN_SOURCE_TIMEOUT_MS / 1000}s）` : '网络连接异常'}` }
    }
  }

  /** 一次带超时的请求；未注入定时器时无法超时，直接等结果 */
  private withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
    if (this.setTimer === null || this.clearTimer === null) {
      return p
    }
    const setTimer = this.setTimer
    const clearTimer = this.clearTimer
    return new Promise<T>((resolve, reject) => {
      const id = setTimer(() => {
        reject(new Error('timeout'))
      }, ms)
      p.then(
        (v) => {
          clearTimer(id)
          resolve(v)
        },
        (e) => {
          clearTimer(id)
          reject(e)
        },
      )
    })
  }

  private async pause(ms: number): Promise<void> {
    if (this.delayFn === null || ms <= 0) {
      return
    }
    await this.delayFn(ms)
  }
}

function httpHint(code: number): string {
  if (code === 400) {
    return '请求参数被拒（400）'
  }
  if (code === 403) {
    return '源站拒绝（403）'
  }
  if (code === 405) {
    return '请求方式不支持（405）'
  }
  if (code === 429) {
    return '请求太频繁（429）'
  }
  if (code === 502 || code === 503 || code === 504) {
    return `源站过载（${code}）`
  }
  if (code >= 500 && code <= 599) {
    return `源站故障（${code}）`
  }
  return `HTTP ${code}`
}

const HIGH_DEF = ['4K', '2160', '杜比视界', 'HDR', '蓝光', '原盘', 'REMUX', 'UHD']

/**
 * 去重 + 智能排序。排序规则：带高清徽章的优先 → 标题与片名贴合度 → 合集略降权 → 同分保持源顺序。
 */
export function rankAndDedupe(query: string, lists: readonly (readonly PanResource[])[]): PanResource[] {
  const seen = new Set<string>()
  const merged: PanResource[] = []
  for (const list of lists) {
    for (const it of list) {
      if (seen.has(it.shareId)) {
        continue
      }
      seen.add(it.shareId)
      // 非影视资源在合并点再拦一道
      if (isNonVideoResource(it.title)) {
        continue
      }
      merged.push(it)
      if (merged.length >= PAN_MAX_TOTAL) {
        break
      }
    }
    if (merged.length >= PAN_MAX_TOTAL) {
      break
    }
  }
  const q = query.toLowerCase()
  const qCore = q.replace(/[（(\[【].*?[)）\]】]/g, '').trim()
  const score = (r: PanResource): number => {
    let s = 0
    if (r.badges.some((b) => HIGH_DEF.some((h) => h.toLowerCase() === b.toLowerCase()))) {
      s += 40
    }
    if (r.badges.some((b) => b.toUpperCase().indexOf('4K') >= 0 || b.toUpperCase().indexOf('HDR') >= 0)) {
      s += 10
    }
    const title = r.title.toLowerCase()
    if (qCore.length > 0 && title.indexOf(qCore) >= 0) {
      s += 30
      const pos = title.indexOf(qCore)
      if (pos >= 0 && pos <= title.length / 3) {
        s += 10
      }
    }
    if (title.indexOf('合集') >= 0 || title.indexOf('全集') >= 0 || title.indexOf('打包') >= 0) {
      s -= 15
    }
    if (r.password.length > 0) {
      s += 2
    }
    return s
  }
  return merged
    .map((item, index) => ({ item, index, s: score(item) }))
    .sort((a, b) => (b.s - a.s !== 0 ? b.s - a.s : a.index - b.index))
    .map((x) => x.item)
}
