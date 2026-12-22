import { AppStorageV2 } from '@kit.ArkUI'
import { syncMediaFromJson, syncMediaToJson, type SyncMedia } from 'starbase-core'
import { PreferenceStore } from '../platform/PreferenceStore'
import { setTimerHandle, clearTimerHandle } from '../platform/PlatformTimer'

const KEY_HISTORY = 'watch_history_v1'
const MAX_ROWS = 200

/** 媒体描述 → 可落盘的 JSON 文本；没有则存空串 */
export function mediaToJson(media: SyncMedia | null): string {
  return media === null ? '' : JSON.stringify(syncMediaToJson(media))
}

/** JSON 文本 → 媒体描述；空串或损坏返回 null */
export function mediaFromJson(json: string): SyncMedia | null {
  if (json.length === 0) {
    return null
  }
  try {
    const o: Record<string, Object> | null = JSON.parse(json) as Record<string, Object> | null
    if (o === null) {
      return null
    }
    return syncMediaFromJson(o)
  } catch (e) {
    return null
  }
}

/** 一条观看记录：一条分享 / 一个网盘文件 / 一个直播频道一行，不随选集拆行 */
export interface HistoryRow {
  /** 稳定键（见 core 的 historyKeyOf） */
  key: string
  title: string
  /** 最后一集的文件名；直播为空 */
  episodeName: string
  /** 最后播放位置（毫秒） */
  positionMs: number
  /** 总时长（毫秒）；直播为 0 */
  durationMs: number
  /** 最后观看时间戳 */
  updatedAt: number
  /** 封面（豆瓣或分享标题图） */
  poster: string
  /** 跨端同步用的媒体描述（JSON 文本；空串 = 无） */
  mediaJson: string
  /** 本机续播完整的播放页入参（JSON 文本；旧记录可空，回退 mediaJson 重开） */
  payloadJson: string
}

/**
 * 观看记录：进度保存节流（页面每秒上报一次，这里只写内存），
 * 页面离开时 flush 一次落盘。
 */
@ObservedV2
export class HistoryStore {
  @Trace rows: HistoryRow[] = []

  private store: PreferenceStore | null = null
  private dirty: boolean = false
  private flushTimer: number = -1

  async init(store: PreferenceStore): Promise<void> {
    this.store = store
    const raw = store.getString(KEY_HISTORY, '[]')
    this.rows = parseRows(raw)
  }

  /** 记录/更新进度；同键覆盖，按时间倒序排列 */
  record(row: HistoryRow): void {
    const next: HistoryRow[] = [row]
    for (const r of this.rows) {
      if (r.key !== row.key) {
        next.push(r)
      }
    }
    if (next.length > MAX_ROWS) {
      next.length = MAX_ROWS
    }
    this.rows = next
    this.scheduleFlush()
  }

  findByKey(key: string): HistoryRow | null {
    for (const r of this.rows) {
      if (r.key === key) {
        return r
      }
    }
    return null
  }

  async remove(key: string): Promise<void> {
    this.rows = this.rows.filter((r) => r.key !== key)
    await this.flush()
  }

  async clearAll(): Promise<void> {
    this.rows = []
    if (this.store !== null) {
      await this.store.remove(KEY_HISTORY)
    }
    this.dirty = false
  }

  /** 页面 aboutToDisappear 时调用：立即落盘 */
  async flush(): Promise<void> {
    if (this.flushTimer !== -1) {
      clearTimerHandle(this.flushTimer)
      this.flushTimer = -1
    }
    if (!this.dirty || this.store === null) {
      return
    }
    this.dirty = false
    await this.store.putString(KEY_HISTORY, JSON.stringify(this.rows))
  }

  private scheduleFlush(): void {
    this.dirty = true
    if (this.flushTimer !== -1) {
      return
    }
    this.flushTimer = setTimerHandle(() => {
      this.flushTimer = -1
      this.flush()
    }, 2000)
  }
}

function rowFromRecord(o: Record<string, Object>): HistoryRow | null {
  const key = o['key']
  if (typeof key !== 'string' || key.length === 0) {
    return null
  }
  const row: HistoryRow = {
    key: key,
    title: typeof o['title'] === 'string' ? o['title'] as string : '',
    episodeName: typeof o['episodeName'] === 'string' ? o['episodeName'] as string : '',
    positionMs: typeof o['positionMs'] === 'number' ? o['positionMs'] as number : 0,
    durationMs: typeof o['durationMs'] === 'number' ? o['durationMs'] as number : 0,
    updatedAt: typeof o['updatedAt'] === 'number' ? o['updatedAt'] as number : 0,
    poster: typeof o['poster'] === 'string' ? o['poster'] as string : '',
    mediaJson: typeof o['mediaJson'] === 'string' ? o['mediaJson'] as string : '',
    payloadJson: typeof o['payloadJson'] === 'string' ? o['payloadJson'] as string : '',
  }
  return row
}

function parseRows(raw: string): HistoryRow[] {
  const text = raw.trim()
  if (text.length === 0) {
    return []
  }
  try {
    const parsed: Record<string, Object> = JSON.parse(text) as Record<string, Object>
    if (!Array.isArray(parsed)) {
      return []
    }
    const out: HistoryRow[] = []
    for (const item of parsed as Record<string, Object>[]) {
      if (item === null || typeof item !== 'object') {
        continue
      }
      const row = rowFromRecord(item)
      if (row !== null) {
        out.push(row)
      }
    }
    return out
  } catch (e) {
    return []
  }
}

/** 取全局观看记录（唯一真相来源；AppStorageV2.connect 幂等） */
export function appHistory(): HistoryStore {
  const v: HistoryStore | undefined = AppStorageV2.connect(HistoryStore, 'history', () => new HistoryStore())
  return v === undefined ? new HistoryStore() : v
}
