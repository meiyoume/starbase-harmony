import { AppStorageV2 } from '@kit.ArkUI'
import { hilog } from '@kit.PerformanceAnalysisKit'
import {
  isVideo, naturalSort, parseQuarkShare, type QuarkEntry, type QuarkShareEntry,
} from 'starbase-core'
import { PreferenceStore } from '../platform/PreferenceStore'
import { appQuarkAuth } from './QuarkAuthStore'

const DOMAIN = 0x000C
const TAG = 'StarbaseDrive'
const KEY_TEMP_FIDS = 'quark_temp_fids_v1'
const PAGE_SIZE = 50

export interface DriveCrumb {
  readonly fid: string
  readonly name: string
}

function errText(e: Error): string {
  return e.message.length > 0 ? e.message : '操作失败，请稍后重试'
}

/**
 * 夸克网盘浏览器状态：我的网盘目录（面包屑 / 搜索 / 分页）与分享目录（粘贴链接解析）。
 * 所有请求都经过 QuarkAuthStore 的共享客户端与防封守卫；页面只负责渲染与交互。
 */
@ObservedV2
export class QuarkDriveStore {
  /** drive = 我的网盘；share = 正在浏览一条分享 */
  @Trace mode: string = 'drive'
  @Trace crumbs: DriveCrumb[] = [{ fid: '0', name: '我的网盘' }]
  @Trace entries: QuarkEntry[] = []
  @Trace shareCrumbs: DriveCrumb[] = []
  @Trace shareEntries: QuarkShareEntry[] = []
  @Trace sharePwdId: string = ''
  @Trace sharePasscode: string = ''
  @Trace shareTitle: string = ''
  @Trace loading: boolean = false
  @Trace loadingMore: boolean = false
  @Trace error: string = ''
  @Trace onlyVideos: boolean = true
  @Trace sortAsc: boolean = true
  @Trace query: string = ''
  @Trace searchMode: boolean = false
  @Trace hasMore: boolean = false
  @Trace shareHasMore: boolean = false
  @Trace tempFids: string[] = []

  private prefs: PreferenceStore | null = null
  private page: number = 1
  private sharePage: number = 1

  async init(prefs: PreferenceStore): Promise<void> {
    this.prefs = prefs
    this.tempFids = this.loadTempFids(prefs)
    this.resetDrive()
  }

  private loadTempFids(prefs: PreferenceStore): string[] {
    const raw = prefs.getString(KEY_TEMP_FIDS, '[]')
    try {
      const parsed = JSON.parse(raw) as Object
      if (!Array.isArray(parsed)) {
        return []
      }
      const out: string[] = []
      for (const v of parsed as Object[]) {
        if (typeof v === 'string' && v.length > 0) {
          out.push(v as string)
        }
      }
      return out
    } catch (e) {
      return []
    }
  }

  private persistTempFids(): void {
    const p = this.prefs
    if (p !== null) {
      p.putString(KEY_TEMP_FIDS, JSON.stringify(this.tempFids))
    }
  }

  /** 记录通过分享转存到 /星幕临时影院的文件（白名单，仅这些允许被温和清理） */
  rememberTempFid(fid: string): void {
    if (fid.length === 0) {
      return
    }
    for (const f of this.tempFids) {
      if (f === fid) {
        return
      }
    }
    this.tempFids = this.tempFids.concat([fid])
    this.persistTempFids()
  }

  /** 单文件播放完成（≥95%）后温删；未看完不调用 */
  async deleteTempFid(fid: string): Promise<void> {
    if (fid.length === 0) {
      return
    }
    try {
      await appQuarkAuth().getClient().deleteOne(fid)
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'delete temp fid failed: %{public}s', (e as Error).message)
    }
    this.tempFids = this.tempFids.filter((f) => f !== fid)
    this.persistTempFids()
  }

  /** 缓存控制台：清空全部白名单临时转存文件 */
  async clearAllTempFiles(): Promise<number> {
    let done = 0
    const list = this.tempFids.slice()
    for (const fid of list) {
      try {
        await appQuarkAuth().getClient().deleteOne(fid)
        done++
        this.tempFids = this.tempFids.filter((f) => f !== fid)
      } catch (e) {
        hilog.warn(DOMAIN, TAG, 'clear temp fid failed: %{public}s', (e as Error).message)
      }
    }
    this.persistTempFids()
    return done
  }

  resetDrive(): void {
    this.mode = 'drive'
    this.crumbs = [{ fid: '0', name: '我的网盘' }]
    this.entries = []
    this.error = ''
    this.searchMode = false
    this.query = ''
    this.page = 1
    this.hasMore = false
  }

  private currentFid(): string {
    return this.crumbs.length > 0 ? this.crumbs[this.crumbs.length - 1].fid : '0'
  }

  async loadDrive(force: boolean = false): Promise<void> {
    if (this.mode !== 'drive') {
      this.mode = 'drive'
    }
    if (this.loading) {
      return
    }
    this.loading = true
    this.error = ''
    try {
      const fid = this.currentFid()
      const list = await appQuarkAuth().getClient().listDir(fid, 1, PAGE_SIZE, 'file_type:asc,updated_at:desc', force)
      this.entries = list
      this.page = 1
      this.hasMore = list.length >= PAGE_SIZE
      this.searchMode = false
    } catch (e) {
      this.error = errText(e as Error)
      hilog.warn(DOMAIN, TAG, 'loadDrive failed: %{public}s', this.error)
    }
    this.loading = false
  }

  async loadMoreDrive(): Promise<void> {
    if (this.loading || this.loadingMore || !this.hasMore || this.searchMode) {
      return
    }
    this.loadingMore = true
    try {
      const next = this.page + 1
      const list = await appQuarkAuth().getClient().listDir(
        this.currentFid(), next, PAGE_SIZE, 'file_type:asc,updated_at:desc', true,
      )
      this.entries = this.entries.concat(list)
      this.page = next
      this.hasMore = list.length >= PAGE_SIZE
    } catch (e) {
      this.error = errText(e as Error)
    }
    this.loadingMore = false
  }

  async openFolder(e: QuarkEntry): Promise<void> {
    if (!e.isDir) {
      return
    }
    this.crumbs = this.crumbs.concat([{ fid: e.fid, name: e.fileName }])
    await this.loadDrive(true)
  }

  async goCrumb(index: number): Promise<void> {
    if (index < 0 || index >= this.crumbs.length) {
      return
    }
    this.crumbs = this.crumbs.slice(0, index + 1)
    await this.loadDrive(true)
  }

  async goUp(): Promise<void> {
    if (this.crumbs.length <= 1) {
      return
    }
    this.crumbs = this.crumbs.slice(0, this.crumbs.length - 1)
    await this.loadDrive(true)
  }

  /** 网盘内搜索：只在用户显式提交时调用 */
  async search(keyword: string): Promise<void> {
    const q = keyword.trim()
    this.query = q
    if (q.length === 0) {
      this.searchMode = false
      await this.loadDrive(true)
      return
    }
    this.loading = true
    this.error = ''
    try {
      const list = await appQuarkAuth().getClient().searchFiles(q, 1, PAGE_SIZE)
      this.entries = list
      this.mode = 'drive'
      this.searchMode = true
      this.hasMore = false
      this.page = 1
    } catch (e) {
      this.error = errText(e as Error)
    }
    this.loading = false
  }

  /** 解析并打开一条分享链接（支持 pan.quark.cn/s/... 与口令文案） */
  async openShare(rawText: string): Promise<string> {
    const ref = parseQuarkShare(rawText)
    if (ref === null) {
      return '没有识别到夸克分享链接'
    }
    this.mode = 'share'
    this.loading = true
    this.error = ''
    this.sharePwdId = ref.pwdId
    this.sharePasscode = ref.passcode ?? ''
    this.shareTitle = ref.title ?? ''
    this.shareCrumbs = [{ fid: '0', name: this.shareTitle.length > 0 ? this.shareTitle : '分享目录' }]
    this.shareEntries = []
    this.sharePage = 1
    this.shareHasMore = false
    try {
      const list = await appQuarkAuth().getClient().listShare(
        this.sharePwdId, this.sharePasscode.length > 0 ? this.sharePasscode : null, '0', 1,
      )
      this.shareEntries = list
      this.shareHasMore = list.length >= 100
    } catch (e) {
      this.error = errText(e as Error)
      hilog.warn(DOMAIN, TAG, 'openShare failed: %{public}s', this.error)
      this.loading = false
      return this.error
    }
    this.loading = false
    return ''
  }

  exitShare(): void {
    this.shareEntries = []
    this.shareCrumbs = []
    this.sharePwdId = ''
    this.sharePasscode = ''
    this.shareTitle = ''
    this.shareHasMore = false
    this.error = ''
    this.resetDrive()
    this.loadDrive(false)
  }

  async loadMoreShare(): Promise<void> {
    if (this.loading || this.loadingMore || !this.shareHasMore || this.sharePwdId.length === 0) {
      return
    }
    this.loadingMore = true
    try {
      const next = this.sharePage + 1
      const pdir = this.shareCrumbs.length > 0 ? this.shareCrumbs[this.shareCrumbs.length - 1].fid : '0'
      const list = await appQuarkAuth().getClient().listShare(
        this.sharePwdId, this.sharePasscode.length > 0 ? this.sharePasscode : null, pdir, next,
      )
      this.shareEntries = this.shareEntries.concat(list)
      this.sharePage = next
      this.shareHasMore = list.length >= 100
    } catch (e) {
      this.error = errText(e as Error)
    }
    this.loadingMore = false
  }

  async openShareFolder(e: QuarkShareEntry): Promise<void> {
    if (!e.isDir) {
      return
    }
    this.shareCrumbs = this.shareCrumbs.concat([{ fid: e.fid, name: e.fileName }])
    await this.loadShareDir(e.fid)
  }

  async goShareCrumb(index: number): Promise<void> {
    if (index < 0 || index >= this.shareCrumbs.length) {
      return
    }
    this.shareCrumbs = this.shareCrumbs.slice(0, index + 1)
    const fid = this.shareCrumbs[this.shareCrumbs.length - 1].fid
    await this.loadShareDir(fid)
  }

  private async loadShareDir(pdirFid: string): Promise<void> {
    this.loading = true
    this.error = ''
    try {
      const list = await appQuarkAuth().getClient().listShare(
        this.sharePwdId, this.sharePasscode.length > 0 ? this.sharePasscode : null, pdirFid, 1,
      )
      this.shareEntries = list
      this.sharePage = 1
      this.shareHasMore = list.length >= 100
    } catch (e) {
      this.error = errText(e as Error)
    }
    this.loading = false
  }

  /** 我的网盘可见条目：仅看视频过滤 + 文件名自然排序（可正倒序） */
  visibleDriveEntries(): QuarkEntry[] {
    let list: QuarkEntry[] = []
    for (const e of this.entries) {
      if (this.onlyVideos && !e.isDir && !isVideo(e.fileName)) {
        continue
      }
      list.push(e)
    }
    list = naturalSort(list, (e: QuarkEntry): string => e.fileName)
    if (!this.sortAsc) {
      list.reverse()
    }
    return list
  }

  visibleShareEntries(): QuarkShareEntry[] {
    let list: QuarkShareEntry[] = []
    for (const e of this.shareEntries) {
      if (this.onlyVideos && !e.isDir && !isVideo(e.fileName)) {
        continue
      }
      list.push(e)
    }
    list = naturalSort(list, (e: QuarkShareEntry): string => e.fileName)
    if (!this.sortAsc) {
      list.reverse()
    }
    return list
  }

  /** 当前目录内用于选集的视频条目（不受仅看视频开关影响，排序与展示一致） */
  driveVideos(): QuarkEntry[] {
    let list: QuarkEntry[] = []
    for (const e of this.entries) {
      if (!e.isDir && isVideo(e.fileName)) {
        list.push(e)
      }
    }
    list = naturalSort(list, (e: QuarkEntry): string => e.fileName)
    if (!this.sortAsc) {
      list.reverse()
    }
    return list
  }
}

/** 取全局网盘浏览状态（唯一真相来源；AppStorageV2.connect 幂等） */
export function appQuarkDrive(): QuarkDriveStore {
  const v: QuarkDriveStore | undefined = AppStorageV2.connect(QuarkDriveStore, 'quarkDrive', () => new QuarkDriveStore())
  return v === undefined ? new QuarkDriveStore() : v
}
