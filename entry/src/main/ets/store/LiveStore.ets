import { AppStorageV2 } from '@kit.ArkUI'
import {
  CCTV_CHANNELS, CCTV_GROUP, cctvLiveUrl, liveGroupsFrom, liveTabNames, liveVisibleIn, parseLiveList,
  type LiveCatalog, type LiveChannel, type QuarkRequest, type QuarkResponse, type RawChannel,
} from 'starbase-core'
import { hilog } from '@kit.PerformanceAnalysisKit'
import { HarmonyHttpTransport } from '../platform/HarmonyHttpTransport'

const DOMAIN = 0x0007
const TAG = 'StarbaseLive'

/** 内置 18 套央视的原始形态：与自定义源共用同一套解析、分组与播放流程 */
function cctvRaw(): RawChannel[] {
  const raw: RawChannel[] = []
  for (const c of CCTV_CHANNELS) {
    const r: RawChannel = {
      name: c.name, group: CCTV_GROUP, url: cctvLiveUrl(c.slug), alts: [], ua: '', referer: '', origin: '', headers: {},
    }
    raw.push(r)
  }
  return raw
}

/**
 * 直播频道目录：内置央视零配置可用；用户配置了直播源地址时按需拉取解析。
 * 构造与 init 都不联网。收藏与隐藏是 Set，改动后重建 catalog 引用以触发界面更新。
 */
@ObservedV2
export class LiveStore {
  @Trace catalog: LiveCatalog = { groups: [], favorites: new Set<string>(), hidden: new Set<string>() }
  @Trace loading: boolean = false
  @Trace error: string = ''
  /** 自定义源实际加载到的频道数（0 = 只有内置央视） */
  @Trace customCount: number = 0

  private sourceUrl: string = ''
  private readonly transport: HarmonyHttpTransport = new HarmonyHttpTransport()
  private initialized: boolean = false

  /** 只装配内置频道，不联网 */
  init(): void {
    if (this.initialized) {
      return
    }
    this.initialized = true
    const groups = liveGroupsFrom(cctvRaw())
    const catalog: LiveCatalog = { groups: groups, favorites: new Set<string>(), hidden: new Set<string>() }
    this.catalog = catalog
  }

  /** 记录用户的直播源地址（由设置页写入）；为空表示只用内置频道 */
  setSource(url: string): void {
    this.sourceUrl = url.trim()
  }

  /** 拉取并解析自定义直播源 */
  async loadSource(): Promise<void> {
    const url = this.sourceUrl
    if (url.length === 0 || this.loading) {
      return
    }
    this.loading = true
    this.error = ''
    try {
      const req: QuarkRequest = { url: url, method: 'GET', headers: { 'User-Agent': 'Mozilla/5.0' }, body: '' }
      const resp: QuarkResponse = await this.transport.send(req)
      if (resp.status < 200 || resp.status > 299) {
        this.error = `直播源返回 HTTP ${resp.status}`
      } else {
        this.applySource(parseLiveList(resp.body))
      }
    } catch (e) {
      this.error = (e as Error).message
      hilog.warn(DOMAIN, TAG, 'load source failed: %{public}s', this.error)
    }
    this.loading = false
  }

  private applySource(raw: RawChannel[]): void {
    if (raw.length === 0) {
      this.error = '直播源里没有可用的频道'
      return
    }
    const merged = cctvRaw().concat(raw)
    const old = this.catalog
    const groups = liveGroupsFrom(merged)
    this.catalog = { groups: groups, favorites: old.favorites, hidden: old.hidden }
    this.customCount = raw.length
  }

  /** 分组标签：收藏（有收藏时）+ 全部 + 各分组 */
  tabs(): string[] {
    return liveTabNames(this.catalog)
  }

  visibleIn(group: string | null): LiveChannel[] {
    return liveVisibleIn(this.catalog, group)
  }

  isFavorite(id: string): boolean {
    return this.catalog.favorites.has(id)
  }

  toggleFavorite(id: string): void {
    const favorites = new Set<string>(this.catalog.favorites)
    if (favorites.has(id)) {
      favorites.delete(id)
    } else {
      favorites.add(id)
    }
    this.catalog = { groups: this.catalog.groups, favorites: favorites, hidden: this.catalog.hidden }
  }

  /** 应用退出时释放请求通道 */
  destroy(): void {
    this.transport.destroy()
  }
}

/** 取全局直播目录（唯一真相来源；AppStorageV2.connect 幂等） */
export function appLive(): LiveStore {
  const v: LiveStore | undefined = AppStorageV2.connect(LiveStore, 'live', () => new LiveStore())
  return v === undefined ? new LiveStore() : v
}
