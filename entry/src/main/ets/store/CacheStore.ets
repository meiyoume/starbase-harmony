import { AppStorageV2 } from '@kit.ArkUI'
import { PreferenceStore } from '../platform/PreferenceStore'
import { posterCache } from '../platform/PosterCache'
import { appHistory } from './HistoryStore'
import { appQuarkDrive } from './QuarkDriveStore'

const KEY_LIMIT_MB = 'cache_limit_mb'
const KEY_DELETE_ON_FINISH = 'cache_delete_on_finish'
const KEY_CLEAR_HISTORY_ON_CLEAR = 'cache_clear_history_too'

/** 三类缓存统计（图片 / 临时转存 / 观看记录）与上限、看完即焚开关 */
@ObservedV2
export class CacheStore {
  @Trace limitMb: number = 512
  @Trace deleteOnFinish: boolean = true
  @Trace imageCount: number = 0
  @Trace tempCount: number = 0
  @Trace historyCount: number = 0

  private prefs: PreferenceStore | null = null

  async init(prefs: PreferenceStore): Promise<void> {
    this.prefs = prefs
    const limit = prefs.getNumber(KEY_LIMIT_MB, 512)
    this.limitMb = limit > 0 ? limit : 512
    this.deleteOnFinish = prefs.getBool(KEY_DELETE_ON_FINISH, true)
    this.refresh()
  }

  refresh(): void {
    this.imageCount = posterCache().count()
    this.tempCount = appQuarkDrive().tempFids.length
    this.historyCount = appHistory().rows.length
  }

  async setLimitMb(mb: number): Promise<void> {
    const v = Math.max(64, Math.min(8192, Math.round(mb)))
    this.limitMb = v
    if (this.prefs !== null) {
      await this.prefs.putNumber(KEY_LIMIT_MB, v)
    }
  }

  async setDeleteOnFinish(on: boolean): Promise<void> {
    this.deleteOnFinish = on
    if (this.prefs !== null) {
      await this.prefs.putBool(KEY_DELETE_ON_FINISH, on)
    }
  }

  clearImages(): number {
    const n = posterCache().clear()
    this.imageCount = posterCache().count()
    return n
  }

  async clearTempFiles(): Promise<number> {
    const n = await appQuarkDrive().clearAllTempFiles()
    this.tempCount = appQuarkDrive().tempFids.length
    return n
  }

  async clearHistory(): Promise<void> {
    await appHistory().clearAll()
    this.historyCount = appHistory().rows.length
  }

  /** 按分类清理统一入口：kind = images / temp / history */
  async clearByKind(kind: string): Promise<string> {
    if (kind === 'images') {
      const n = this.clearImages()
      return `已清理 ${n} 张海报缓存`
    }
    if (kind === 'temp') {
      const n = await this.clearTempFiles()
      return `已清理 ${n} 个临时转存文件`
    }
    if (kind === 'history') {
      await this.clearHistory()
      return '已清空观看记录'
    }
    return ''
  }
}

export function appCache(): CacheStore {
  const v: CacheStore | undefined = AppStorageV2.connect(CacheStore, 'cache', () => new CacheStore())
  return v === undefined ? new CacheStore() : v
}
