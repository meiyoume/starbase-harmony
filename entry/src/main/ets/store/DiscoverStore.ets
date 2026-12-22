import { AppStorageV2 } from '@kit.ArkUI'
import {
  DOUBAN_CATEGORIES, DoubanDiscoverRepository, DoubanError,
  type DoubanDeps, type DoubanItem, type DoubanLoad, type DoubanResponse, type QuarkRequest, type QuarkResponse,
} from 'starbase-core'
import { hilog } from '@kit.PerformanceAnalysisKit'
import { HarmonyHttpTransport } from '../platform/HarmonyHttpTransport'
import { PreferenceStore } from '../platform/PreferenceStore'

const DOMAIN = 0x0004
const TAG = 'StarbaseDiscover'

/** 首页一个区块的界面状态 */
export interface DiscoverSection {
  readonly id: string
  readonly label: string
  readonly items: DoubanItem[]
  /** 用的是过期缓存（接口失败时的兜底），界面给一条温和的提示 */
  readonly stale: boolean
  /** 接口返回空（通常是被限流），需要重试入口 */
  readonly failed: boolean
  /** 是否还有下一页 */
  readonly hasMore: boolean
  /** 正在请求下一页 */
  readonly loadingMore: boolean
  readonly error: string
}

function emptySection(id: string, label: string): DiscoverSection {
  const s: DiscoverSection = {
    id: id, label: label, items: [], stale: false, failed: false, hasMore: false, loadingMore: false, error: '',
  }
  return s
}

/** 显式复制一个区块并覆盖部分字段（ArkTS 不支持对接口对象做展开） */
function withFields(
  base: DiscoverSection,
  items: DoubanItem[],
  stale: boolean,
  failed: boolean,
  hasMore: boolean,
  loadingMore: boolean,
  error: string,
): DiscoverSection {
  const s: DiscoverSection = {
    id: base.id, label: base.label, items: items, stale: stale, failed: failed,
    hasMore: hasMore, loadingMore: loadingMore, error: error,
  }
  return s
}

/**
 * 豆瓣发现大厅：首页与「片库」页的数据来源。
 * 构造时不发任何请求（首屏 0ms 红线）；init 只建仓库，首个分类由页面在 aboutToAppear 后再拉。
 * 磁盘缓存用偏好存储：键名由 core 的 doubanDiskFileOf 给出。
 */
@ObservedV2
export class DiscoverStore {
  @Trace sections: DiscoverSection[] = []
  /** 首屏是否还在首次加载（决定显示骨架屏） */
  @Trace initialLoading: boolean = false
  /** 首次加载是否已结束过（避免重试时又闪一次骨架屏） */
  @Trace everLoaded: boolean = false

  private repo: DoubanDiscoverRepository | null = null
  private readonly transport: HarmonyHttpTransport = new HarmonyHttpTransport()
  private requestSeq: number = 0

  /** 建立仓库；不联网 */
  init(prefs: PreferenceStore): void {
    const transport = this.transport
    const deps: DoubanDeps = {
      fetch: (url: string, headers: Readonly<Record<string, string>>): Promise<DoubanResponse> => {
        const req: QuarkRequest = { url: url, method: 'GET', headers: headers, body: '' }
        return transport.send(req).then((r: QuarkResponse): DoubanResponse => {
          const out: DoubanResponse = { status: r.status, body: r.body }
          return out
        })
      },
      readDisk: (key: string): Promise<string> => Promise.resolve(prefs.getString(key, '')),
      writeDisk: (key: string, text: string): Promise<void> => prefs.putString(key, text),
      removeDisk: (key: string): Promise<void> => prefs.remove(key),
    }
    this.repo = new DoubanDiscoverRepository(deps)
    this.sections = DOUBAN_CATEGORIES.map((c) => emptySection(c.id, c.label))
  }

  sectionOf(id: string): DiscoverSection | null {
    for (const s of this.sections) {
      if (s.id === id) {
        return s
      }
    }
    return null
  }

  private replace(section: DiscoverSection): void {
    const next: DiscoverSection[] = []
    for (const s of this.sections) {
      next.push(s.id === section.id ? section : s)
    }
    this.sections = next
  }

  /** 拉取一个分类（首页首屏 / 重试）。force 为 true 时跳过缓存 */
  async load(categoryId: string, force: boolean = false): Promise<void> {
    const repo = this.repo
    const current = this.sectionOf(categoryId)
    if (repo === null || current === null) {
      return
    }
    const seq = ++this.requestSeq
    if (!this.everLoaded) {
      this.initialLoading = true
    }
    try {
      const r: DoubanLoad = await repo.load(categoryId, force)
      if (seq !== this.requestSeq) {
        return
      }
      this.replace(withFields(current, r.items, r.stale, r.failed, r.hasMore, false, ''))
    } catch (e) {
      if (seq !== this.requestSeq) {
        return
      }
      const message = e instanceof DoubanError ? e.message : (e as Error).message
      hilog.warn(DOMAIN, TAG, 'discover %{public}s failed: %{public}s', categoryId, message)
      this.replace(withFields(current, current.items, current.stale, false, false, false, message))
    }
    this.initialLoading = false
    this.everLoaded = true
  }

  /** 上拉加载下一页 */
  async loadMore(categoryId: string): Promise<void> {
    const repo = this.repo
    const current = this.sectionOf(categoryId)
    if (repo === null || current === null || !current.hasMore || current.loadingMore) {
      return
    }
    this.replace(withFields(current, current.items, current.stale, current.failed, current.hasMore, true, ''))
    try {
      const r = await repo.loadPage(categoryId, current.items.length, false)
      const merged: DoubanItem[] = current.items.slice()
      for (const n of r.items) {
        if (!merged.some((o) => o.id === n.id)) {
          merged.push(n)
        }
      }
      this.replace(withFields(current, merged, r.stale, r.failed, r.hasMore, false, ''))
    } catch (e) {
      this.replace(withFields(current, current.items, current.stale, current.failed, false, false, ''))
    }
  }

  /** 应用退出时释放请求通道 */
  destroy(): void {
    this.repo = null
    this.transport.destroy()
  }
}

/** 取全局发现大厅（唯一真相来源；AppStorageV2.connect 幂等） */
export function appDiscover(): DiscoverStore {
  const v: DiscoverStore | undefined = AppStorageV2.connect(DiscoverStore, 'discover', () => new DiscoverStore())
  return v === undefined ? new DiscoverStore() : v
}
