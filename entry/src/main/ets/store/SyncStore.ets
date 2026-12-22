import { AppStorageV2 } from '@kit.ArkUI'
import {
  WatchTogetherClient, decodeSyncInvite, encodeSyncInvite, generateSyncRoomId, initialSyncState,
  type RemoteSyncEvent, type SyncAction, type SyncBindingStore, type SyncState, type SyncToastEvent,
} from 'starbase-core'
import { HarmonySyncTransport } from '../platform/HarmonySyncTransport'
import { PreferenceStore } from '../platform/PreferenceStore'
import { setTimerHandle, clearTimerHandle } from '../platform/PlatformTimer'
import type { PlayerController } from './PlayerController'

const KEY_SERVER = 'sync_server_url'
const KEY_ROOM = 'sync_room_id'
const KEY_SECRET = 'sync_secret'
const KEY_NICK = 'sync_nickname'
const KEY_CLIENT_ID = 'sync_client_id'

/**
 * 绑定信息走偏好存储（应用沙箱私有目录，其它应用不可读）。
 * 房间口令 secret 也在其中明文保存：core 的 SyncBindingStore 是同步接口，而系统关键资产库只有异步接口，
 * 强行接入需要改动已经过真实中继联调验证的入房流程，这里保留明文，由沙箱隔离兜底。
 */
interface SyncBindingData {
  serverUrl: string
  roomId: string
  secret: string
  nickname: string
}

interface SyncBindingInvite {
  serverUrl: string
  roomId: string
  secret: string
}

class HarmonyBindingStore implements SyncBindingStore {
  private prefs: PreferenceStore

  constructor(prefs: PreferenceStore) {
    this.prefs = prefs
  }

  isBound(): boolean {
    return this.prefs.getString(KEY_ROOM, '').length > 0
  }

  clientId(): string {
    let id = this.prefs.getString(KEY_CLIENT_ID, '')
    if (id.length === 0) {
      id = generateSyncRoomId()
      this.prefs.putString(KEY_CLIENT_ID, id)
    }
    return id
  }

  loadBinding(): SyncBindingData | null {
    const room = this.prefs.getString(KEY_ROOM, '')
    if (room.length === 0) {
      return null
    }
    const binding: SyncBindingData = {
      serverUrl: this.prefs.getString(KEY_SERVER, ''),
      roomId: room,
      secret: this.prefs.getString(KEY_SECRET, ''),
      nickname: this.prefs.getString(KEY_NICK, ''),
    }
    return binding
  }

  saveBinding(invite: SyncBindingInvite, nickname: string): void {
    this.prefs.putString(KEY_SERVER, invite.serverUrl)
    this.prefs.putString(KEY_ROOM, invite.roomId)
    this.prefs.putString(KEY_SECRET, invite.secret)
    this.prefs.putString(KEY_NICK, nickname)
  }

  clearBinding(): void {
    this.prefs.remove(KEY_SERVER)
    this.prefs.remove(KEY_ROOM)
    this.prefs.remove(KEY_SECRET)
    this.prefs.remove(KEY_NICK)
  }

  setPeerNickname(_nickname: string): void {
  }
}

/**
 * 一起看的鸿蒙侧状态：把 core 的客户端接上真实传输、存储与定时器。
 * 冷启动不自动连入；只有用户进过房间且未主动退出时，才在前台恢复后重连。
 */
@ObservedV2
export class SyncStore {
  @Trace state: SyncState
  @Trace toast: SyncToastEvent | null = null

  private client: WatchTogetherClient | null = null
  private binding: HarmonyBindingStore | null = null
  private player: PlayerController | null = null
  private remoteListeners: Array<(e: RemoteSyncEvent) => void> = []

  constructor() {
    this.state = initialSyncState(false, '')
  }

  init(prefs: PreferenceStore): void {
    this.binding = new HarmonyBindingStore(prefs)
    const client = new WatchTogetherClient({
      transport: new HarmonySyncTransport(),
      store: this.binding,
      nowMs: (): number => Date.now(),
      setTimer: (fn: () => void, ms: number): number => setTimerHandle(fn, ms),
      clearTimer: (id: number): void => clearTimerHandle(id),
    })
    client.onState((s: SyncState) => {
      this.state = s
      this.syncPlayerWithState(s)
    })
    client.onToast((t: SyncToastEvent) => {
      this.toast = t
    })
    // 统一转发远端事件：先驱动播放器纠偏，再通知页面级监听（自动拉片 / 本页切集）
    client.onRemoteEvent((e: RemoteSyncEvent) => {
      const p = this.player
      if (p !== null) {
        p.onRemoteEvent(e)
      }
      const listeners = this.remoteListeners.slice()
      for (const l of listeners) {
        l(e)
      }
    })
    this.client = client
    // 冷启动：只把绑定读进状态，不建连
    this.state = client.getState()
  }

  /** 播放页进入时切 watching，离开时切 idle（同时退出当前屏障，避免拖住对端超时） */
  setPresence(presence: 'watching' | 'idle'): void {
    const c = this.client
    if (c === null) {
      return
    }
    c.setPresence(presence)
    if (presence === 'idle') {
      c.clearBarrier()
    }
  }

  /** 用户主动进入一起看时调用 */
  connectSaved(): boolean {
    const c = this.client
    return c === null ? false : c.connectWithSavedBinding()
  }

  /** 粘贴口令一键绑定 */
  bind(inviteText: string, nickname: string): boolean {
    const c = this.client
    if (c === null) {
      return false
    }
    const invite = decodeSyncInvite(inviteText)
    if (invite === null) {
      return false
    }
    return c.bindAndConnect({ serverUrl: invite.serverUrl, roomId: invite.roomId, secret: invite.secret }, nickname)
  }

  /** 生成邀请口令（分享给电脑版 / 安卓版） */
  createInvite(serverUrl: string, secret: string, nickname: string): string {
    const roomId = generateSyncRoomId()
    return encodeSyncInvite({ serverUrl: serverUrl, secret: secret, roomId: roomId, inviterName: nickname })
  }

  disconnect(): void {
    const c = this.client
    if (c !== null) {
      c.disconnect()
    }
  }

  unbind(): void {
    const c = this.client
    if (c !== null) {
      c.unbind()
    }
  }

  /** 前台恢复时探活 / 加速重连 */
  resume(): void {
    const c = this.client
    if (c !== null) {
      c.probeOrReconnectOnResume()
    }
  }

  /** 应用退出前释放全部资源 */
  destroy(): void {
    const c = this.client
    if (c !== null) {
      c.destroy()
    }
    this.client = null
    this.player = null
    this.remoteListeners.length = 0
  }

  /** 把播放控制器与同步客户端双向接起来：本地上行 → sendAction；远端事件 → 播放器纠偏 */
  bindPlayer(player: PlayerController): void {
    this.player = player
    player.setUploader((action: SyncAction) => {
      this.sendAction(action)
    })
    const c = this.client
    if (c !== null) {
      // report_pos 索要真实进度时回传本机当前锚点
      c.setPositionProvider(() => {
        const p = this.player
        if (p === null || !p.syncing) {
          return null
        }
        return p.positionSample()
      })
      this.syncPlayerWithState(this.state)
    }
  }

  /** 本地控制器的同步动作上行 */
  sendAction(action: SyncAction): void {
    const c = this.client
    if (c !== null) {
      c.sendAction(action)
    }
  }

  private syncPlayerWithState(s: SyncState): void {
    const p = this.player
    if (p === null) {
      return
    }
    if (s.bound && s.connection === 'connected') {
      if (!p.syncing) {
        p.startSync(s)
      } else {
        p.applySyncState(s)
      }
    } else if (s.connection === 'disconnected' && !s.bound) {
      p.stopSync()
    } else {
      p.applySyncState(s)
    }
  }

  /** 注册远端事件监听（页面生命周期内注册，离开时 offRemoteEvent 移除） */
  onRemoteEvent(listener: (e: RemoteSyncEvent) => void): void {
    this.remoteListeners.push(listener)
  }

  offRemoteEvent(listener: (e: RemoteSyncEvent) => void): void {
    this.remoteListeners = this.remoteListeners.filter((l) => l !== listener)
  }

  getClient(): WatchTogetherClient | null {
    return this.client
  }
}

/** 取全局一起看状态（唯一真相来源；AppStorageV2.connect 幂等） */
export function appSync(): SyncStore {
  const v: SyncStore | undefined = AppStorageV2.connect(SyncStore, 'sync', () => new SyncStore())
  return v === undefined ? new SyncStore() : v
}
