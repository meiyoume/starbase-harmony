/**
 * 一起看 WebSocket 客户端（对齐安卓 WatchTogetherClient.kt）。
 *
 * - 一次绑定永久记忆：绑定成功后落盘，之后每次打开 App 用记住的 roomId 重连同一个专属房间；
 * - 自己生成的 clientId 永久不变：断线重连时服务端按 clientId 顶替旧连接，不占房间名额；
 * - 建连后 5 次快速校时（0/250/500/800/1100ms）+ 8s 心跳，18s 无回包断线重连；
 * - 失败/断线按 1s→2s→4s→8s→15s 指数退避；AUTH_FAILED / ROOM_FULL / 被顶替 立即停止重连。
 */
import {
  encodeAction, encodeAnchor, encodeEnter, encodeLeave, encodePing, encodePresence, encodeSyncPull, parseSyncDownstream,
  type SyncAction, type SyncDownstream, type SyncSnapshot,
} from './sync-protocol'
import { isSameSyncMedia, type SyncBarrier, type SyncMedia, type SyncMember, type SyncPresence } from './sync-models'
import { ClockWindow, HINT_PEER_BUFFERING, RemoteCommandGate, estimateClock } from './sync-math'

export const SYNC_HEARTBEAT_MS = 8000
export const SYNC_PONG_TIMEOUT_MS = 18000
export const SYNC_RESUME_PROBE_TIMEOUT_MS = 3000
export const SYNC_CLOCK_WINDOW_SIZE = 8
export const SYNC_LIVE_ANCHOR_CLOCK_WAIT_MS = 800
export const SYNC_CLOSE_REPLACED = 4004
export const SYNC_HEARTBEAT_BURST_GAPS_MS: readonly number[] = [0, 250, 250, 300, 300]
export const SYNC_BACKOFF_MS: readonly number[] = [1000, 2000, 4000, 8000, 15000]

export type SyncConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'auth_failed'

export interface SyncPositionSample {
  positionMs: number
  playing: boolean
  speed: number
}

export interface PeerWatchingInfo {
  media: SyncMedia | null
  title: string
  fromNickname: string
  atMs: number
}

export type SyncToastKind =
  | 'bound' | 'connected' | 'reconnected' | 'peer_joined' | 'peer_left' | 'peer_watching' | 'peer_buffering' | 'peer_ready'
  | 'auth_failed' | 'room_full' | 'error' | 'unbound'

export interface SyncToastEvent {
  kind: SyncToastKind
  message: string
  media: SyncMedia | null
  fromNickname: string
  atMs: number
}

/** 纯远端同步事件（仅由服务端下行触发，本地动作绝不产生） */
export type RemoteSyncEvent =
  | { readonly kind: 'snapshot'; readonly snapshot: SyncSnapshot; readonly peer: SyncMember | null }
  | { readonly kind: 'state'; readonly op: string; readonly seq: number; readonly serverTime: number; readonly playing: boolean; readonly basePosMs: number; readonly speed: number; readonly media: SyncMedia | null; readonly fromNickname: string; readonly fromClientId: string; readonly members: SyncMember[]; readonly barrierId: string; readonly startAtServerTime: number; readonly barrier: SyncBarrier | null }
  | { readonly kind: 'peer_buffering'; readonly fromNickname: string; readonly buffering: boolean; readonly atMs: number }
  | { readonly kind: 'peer_watching'; readonly media: SyncMedia | null; readonly title: string; readonly fromNickname: string; readonly atMs: number }
  | { readonly kind: 'sync_tick'; readonly serverTime: number; readonly basePosMs: number; readonly playing: boolean; readonly speed: number; readonly media: SyncMedia | null; readonly fromClientId: string }

export interface SyncState {
  connection: SyncConnectionState
  bound: boolean
  roomId: string
  clientId: string
  nickname: string
  peerNickname: string
  peer: SyncMember | null
  peerWatching: PeerWatchingInfo | null
  snapshot: SyncSnapshot
  rttMs: number | null
  clockOffsetMs: number
  /** 校时样本数：>0 才允许按偏移做帧级对齐 */
  clockSamples: number
  lastError: string | null
  barrierId: string
  barrierReady: number
  barrierTotal: number
  barrierSelfReady: boolean
  barrierTimeoutAtMs: number
  lateJoining: boolean
  pausedByRemote: boolean
  /** 每次入房/重连首包 +1：用于重置上层"已自动拉起片源"去重键 */
  connectEpoch: number
}

export const EMPTY_SNAPSHOT: SyncSnapshot = {
  roomId: '', media: null, playing: false, basePosMs: 0, speed: 1, serverTime: 0, seq: 0, members: [], barrier: null,
}

export function initialSyncState(bound: boolean, clientId: string): SyncState {
  return {
    connection: 'disconnected', bound, roomId: '', clientId, nickname: '', peerNickname: '', peer: null, peerWatching: null,
    snapshot: EMPTY_SNAPSHOT, rttMs: null, clockOffsetMs: 0, clockSamples: 0, lastError: null,
    barrierId: '', barrierReady: 0, barrierTotal: 0, barrierSelfReady: false, barrierTimeoutAtMs: 0,
    lateJoining: false, pausedByRemote: false, connectEpoch: 0,
  }
}

/** 平台传输层：WebSocket 收发 */
export interface SyncSocketTransport {
  /** 连接并注册回调；返回本次连接的句柄 */
  connect(url: string, handlers: SyncSocketHandlers): SyncSocketHandle
}

export interface SyncSocketHandle {
  send(text: string): boolean
  close(code: number, reason: string): void
  cancel(): void
}

export interface SyncSocketHandlers {
  onOpen(handle: SyncSocketHandle): void
  onMessage(text: string): void
  onClosing(handle: SyncSocketHandle, code: number, reason: string): void
  onClosed(handle: SyncSocketHandle, code: number, reason: string): void
  onFailure(handle: SyncSocketHandle, detail: string): void
}

/** 绑定存储（平台层用 Preferences 实现） */
export interface SyncBindingStore {
  isBound(): boolean
  clientId(): string
  loadBinding(): { serverUrl: string; roomId: string; secret: string; nickname: string } | null
  saveBinding(invite: { serverUrl: string; roomId: string; secret: string }, nickname: string): void
  clearBinding(): void
  setPeerNickname(nickname: string): void
}

export interface SyncClientDeps {
  readonly transport: SyncSocketTransport
  readonly store: SyncBindingStore
  readonly nowMs: () => number
  /** 定时器（平台层注入 setTimeout / clearTimeout） */
  readonly setTimer: (fn: () => void, ms: number) => number
  readonly clearTimer: (id: number) => void
}

export class WatchTogetherClient {
  private readonly deps: SyncClientDeps
  private readonly gate: RemoteCommandGate = new RemoteCommandGate()
  private readonly clockWindow: ClockWindow = new ClockWindow(SYNC_CLOCK_WINDOW_SIZE)

  private state: SyncState
  private readonly listeners: Array<(s: SyncState) => void> = []
  private readonly toastListeners: Array<(t: SyncToastEvent) => void> = []
  private readonly remoteListeners: Array<(e: RemoteSyncEvent) => void> = []

  private socket: SyncSocketHandle | null = null
  private generation: number = 0
  private manualClose: boolean = false
  private terminalError: string | null = null
  private destroyed: boolean = false
  private pendingInvite: { serverUrl: string; roomId: string; secret: string } | null = null
  private pendingNickname: string = ''
  private currentUrl: string = ''
  private currentRoomId: string = ''
  private currentSecret: string = ''
  private currentNickname: string = ''
  private selfPresence: SyncPresence = 'idle'
  private lastPongAtMs: number = 0
  private positionProvider: (() => SyncPositionSample | null) | null = null
  private pendingLiveAnchor: { snap: SyncSnapshot; peer: SyncMember | null } | null = null
  private reconnectAttempt: number = 0
  private reconnectTimer: number | null = null
  private heartbeatTimer: number | null = null
  private probeTimer: number | null = null
  private liveAnchorTimer: number | null = null
  private burstIndex: number = 0

  constructor(deps: SyncClientDeps) {
    this.deps = deps
    this.state = initialSyncState(deps.store.isBound(), deps.store.clientId())
  }

  getState(): SyncState {
    return this.state
  }

  onState(listener: (s: SyncState) => void): void {
    this.listeners.push(listener)
  }

  onToast(listener: (t: SyncToastEvent) => void): void {
    this.toastListeners.push(listener)
  }

  onRemoteEvent(listener: (e: RemoteSyncEvent) => void): void {
    this.remoteListeners.push(listener)
  }

  private update(patch: Partial<SyncState>): void {
    this.state = { ...this.state, ...patch }
    for (const l of this.listeners) {
      l(this.state)
    }
  }

  private emitToast(kind: SyncToastKind, message: string, media: SyncMedia | null = null, fromNickname: string = ''): void {
    for (const l of this.toastListeners) {
      l({ kind, message: redact(message, this.currentSecret), media, fromNickname, atMs: this.deps.nowMs() })
    }
  }

  private emitRemote(e: RemoteSyncEvent): void {
    for (const l of this.remoteListeners) {
      l(e)
    }
  }

  private cancelTimers(): void {
    for (const id of [this.reconnectTimer, this.heartbeatTimer, this.probeTimer]) {
      if (id !== null) {
        this.deps.clearTimer(id)
      }
    }
    this.reconnectTimer = null
    this.heartbeatTimer = null
    this.probeTimer = null
    this.burstIndex = 0
  }

  /* ==================== 对外入口 ==================== */

  /** 打开 App 时静默重连：读记住的绑定直接连固定专属房间 */
  connectWithSavedBinding(): boolean {
    const binding = this.deps.store.loadBinding()
    if (binding === null) {
      return false
    }
    this.startConnect(binding.serverUrl, binding.roomId, binding.secret, binding.nickname, null)
    return true
  }

  /** 一键绑定口令并立刻连入验证；验证成功（收到 state_snapshot）后落盘永久记住 */
  bindAndConnect(invite: { serverUrl: string; roomId: string; secret: string }, nickname: string): boolean {
    const nick = nickname.trim().length > 0 ? nickname.trim() : '影友'
    this.startConnect(invite.serverUrl, invite.roomId, invite.secret, nick, invite)
    return true
  }

  setPresence(presence: SyncPresence): void {
    if (this.state.lateJoining && presence === 'watching') {
      return
    }
    this.selfPresence = presence
    const ws = this.socket
    if (ws !== null) {
      ws.send(encodePresence(presence))
    }
    const members = this.state.snapshot.members.map((m) => (m.clientId === this.state.clientId ? { ...m, presence } : m))
    this.update({ snapshot: { ...this.state.snapshot, members } })
  }

  sendAction(action: SyncAction): void {
    if (this.state.lateJoining) {
      return
    }
    const ws = this.socket
    if (ws === null || !ws.send(encodeAction(action))) {
      return
    }
    this.update(this.applyLocalAction(action))
  }

  setLateJoining(active: boolean): void {
    if (this.state.lateJoining !== active) {
      this.update({ lateJoining: active })
    }
  }

  requestLiveAnchor(): void {
    const ws = this.socket
    if (ws !== null) {
      ws.send(encodeSyncPull())
    }
  }

  /** 滤波后的稳定 RTT（取最近窗口最低 RTT 样本） */
  filteredRttMs(): number | null {
    if (this.clockWindow.bestRttMs >= 1 && this.clockWindow.bestRttMs <= 10000) {
      return this.clockWindow.bestRttMs
    }
    return this.state.rttMs
  }

  /** 上报本机真实位置锚点；播放中按滤波 RTT/2（上限 600ms）消除单程延迟 */
  sendAnchor(positionMs: number, playing: boolean, speed: number, respondTo: string | null): boolean {
    const ws = this.socket
    if (ws === null) {
      return false
    }
    const safeSpeed = speed > 0 ? speed : 1
    const rtt = this.filteredRttMs() ?? 0
    const halfRttMs = playing && rtt > 0 ? Math.trunc((Math.min(rtt, 600) / 2) * safeSpeed) : 0
    return ws.send(encodeAnchor(positionMs + halfRttMs, playing, safeSpeed, respondTo))
  }

  setPositionProvider(fn: (() => SyncPositionSample | null) | null): void {
    this.positionProvider = fn
  }

  clearBarrier(): void {
    const s = this.state
    if (s.barrierId.length === 0 && !s.barrierSelfReady && s.barrierTotal === 0) {
      return
    }
    this.update({
      snapshot: { ...s.snapshot, barrier: null },
      barrierId: '', barrierReady: 0, barrierTotal: 0, barrierSelfReady: false, barrierTimeoutAtMs: 0, pausedByRemote: false,
    })
  }

  get isManualDisconnected(): boolean {
    return this.manualClose
  }

  /** 用户主动断开（保留绑定） */
  disconnect(): void {
    this.manualClose = true
    this.cancelTimers()
    const ws = this.socket
    this.socket = null
    this.generation++
    if (ws !== null) {
      ws.send(encodeLeave())
      ws.close(1000, 'bye')
    }
    this.update({
      connection: 'disconnected', peer: null, peerNickname: '', peerWatching: null,
      snapshot: { ...this.state.snapshot, members: [], barrier: null },
      barrierId: '', barrierReady: 0, barrierTotal: 0, barrierSelfReady: false, barrierTimeoutAtMs: 0,
      lateJoining: false, pausedByRemote: false,
    })
  }

  /** 一键解绑：断开并彻底擦除记住的口令/房间/昵称 */
  unbind(): void {
    this.disconnect()
    this.pendingInvite = null
    this.pendingNickname = ''
    this.terminalError = null
    this.manualClose = false
    this.reconnectAttempt = 0
    this.gate.reset()
    this.deps.store.clearBinding()
    this.state = initialSyncState(false, this.deps.store.clientId())
    for (const l of this.listeners) {
      l(this.state)
    }
    this.emitToast('unbound', '已解除绑定')
  }

  /** 释放所有资源（离开页面 / 测试收尾） */
  destroy(): void {
    this.destroyed = true
    this.disconnect()
    this.listeners.length = 0
    this.toastListeners.length = 0
    this.remoteListeners.length = 0
  }

  /** 前台恢复时的连接探活/加速重连；冷启动或用户主动退出后绝不自动连入 */
  probeOrReconnectOnResume(): void {
    if (this.destroyed || this.manualClose || this.terminalError !== null) {
      return
    }
    if (this.currentUrl.length === 0 || this.currentRoomId.length === 0) {
      return
    }
    if (this.state.connection === 'reconnecting') {
      if (this.reconnectTimer !== null) {
        this.deps.clearTimer(this.reconnectTimer)
        this.reconnectTimer = null
      }
      this.reconnectAttempt = 0
      this.openSocket()
      return
    }
    if (this.state.connection !== 'connected') {
      return
    }
    const ws = this.socket
    if (ws === null) {
      return
    }
    const prevPong = this.lastPongAtMs
    if (!ws.send(encodePing(this.deps.nowMs(), this.filteredRttMs()))) {
      ws.cancel()
      return
    }
    if (this.probeTimer !== null) {
      this.deps.clearTimer(this.probeTimer)
    }
    this.probeTimer = this.deps.setTimer(() => {
      this.probeTimer = null
      if (!this.destroyed && !this.manualClose && this.terminalError === null && this.socket === ws && this.lastPongAtMs === prevPong) {
        ws.cancel()
      }
    }, SYNC_RESUME_PROBE_TIMEOUT_MS)
  }

  /* ==================== 连接生命周期 ==================== */

  private startConnect(url: string, roomId: string, secret: string, nickname: string, invite: { serverUrl: string; roomId: string; secret: string } | null): void {
    if (this.destroyed) {
      return
    }
    this.cancelTimers()
    this.manualClose = false
    this.terminalError = null
    this.pendingInvite = invite
    this.pendingNickname = nickname
    this.currentUrl = url
    this.currentRoomId = roomId
    this.currentSecret = secret
    this.currentNickname = nickname
    this.reconnectAttempt = 0
    this.gate.reset()
    const old = this.socket
    this.socket = null
    this.generation++
    if (old !== null) {
      old.cancel()
    }
    this.update({
      connection: 'connecting', bound: this.deps.store.isBound(), clientId: this.deps.store.clientId(),
      roomId, nickname, peer: null, peerNickname: '', snapshot: { ...EMPTY_SNAPSHOT, roomId },
      rttMs: null, clockOffsetMs: 0, clockSamples: 0, lastError: null,
      barrierId: '', barrierReady: 0, barrierTotal: 0, barrierSelfReady: false, barrierTimeoutAtMs: 0,
      lateJoining: false, pausedByRemote: false,
    })
    this.openSocket()
  }

  private openSocket(): void {
    if (this.destroyed || this.terminalError !== null) {
      return
    }
    this.generation++
    const gen = this.generation
    const rtt = this.clockWindow.bestRttMs
    const enterJson = encodeEnter(
      this.currentRoomId, this.deps.store.clientId(), this.currentSecret, this.currentNickname, this.selfPresence,
      rtt >= 1 && rtt <= 2000 ? rtt : null,
    )
    let handle: SyncSocketHandle
    handle = this.deps.transport.connect(this.currentUrl, {
      onOpen: (h) => {
        if (this.generation !== gen || this.destroyed) {
          h.cancel()
          return
        }
        this.socket = h
        h.send(enterJson)
      },
      onMessage: (text) => {
        if (this.generation !== gen) {
          return
        }
        this.handleDownstream(text)
      },
      onClosing: (h, code) => {
        if (this.generation !== gen) {
          h.cancel()
          return
        }
        if (code === SYNC_CLOSE_REPLACED) {
          this.handleReplaced(h)
        } else {
          h.close(1000, '')
        }
      },
      onClosed: (h, code, reason) => {
        if (this.generation !== gen) {
          return
        }
        if (code === SYNC_CLOSE_REPLACED) {
          this.handleReplaced(h)
          return
        }
        this.onSocketGone(gen, reason.length > 0 ? reason : `closed:${code}`)
      },
      onFailure: (h, detail) => {
        if (this.generation !== gen) {
          return
        }
        this.onSocketGone(gen, detail)
      },
    })
    if (this.generation === gen && this.socket === null) {
      this.socket = handle
    } else if (this.generation !== gen) {
      handle.cancel()
    }
    void handle
  }

  /** 服务端通知「同一 clientId 在别处连上了，本条被顶替」——不重连，避免互相顶来顶去 */
  private handleReplaced(ws: SyncSocketHandle): void {
    this.terminalError = 'REPLACED'
    if (this.socket === ws) {
      this.socket = null
    }
    this.cancelTimers()
    this.generation++
    ws.close(SYNC_CLOSE_REPLACED, '')
    this.update({ connection: 'disconnected', lastError: 'REPLACED' })
  }

  private onSocketGone(gen: number, reason: string): void {
    if (this.generation !== gen) {
      return
    }
    this.socket = null
    if (this.heartbeatTimer !== null) {
      this.deps.clearTimer(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    if (this.probeTimer !== null) {
      this.deps.clearTimer(this.probeTimer)
      this.probeTimer = null
    }
    this.burstIndex = 0
    if (this.manualClose || this.terminalError !== null || this.destroyed) {
      return
    }
    this.scheduleReconnect(reason)
  }

  private scheduleReconnect(reason: string): void {
    if (this.manualClose || this.terminalError !== null || this.destroyed) {
      return
    }
    if (this.reconnectTimer !== null) {
      this.deps.clearTimer(this.reconnectTimer)
    }
    const delayMs = SYNC_BACKOFF_MS[Math.min(this.reconnectAttempt, SYNC_BACKOFF_MS.length - 1)]
    this.reconnectAttempt++
    const safeReason = redact(reason, this.currentSecret)
    this.update({ connection: 'reconnecting', lastError: safeReason.length > 0 ? safeReason : 'connection lost' })
    this.reconnectTimer = this.deps.setTimer(() => {
      this.reconnectTimer = null
      if (!this.manualClose && this.terminalError === null && !this.destroyed) {
        this.openSocket()
      }
    }, delayMs)
  }

  private failTerminal(code: string): void {
    this.terminalError = code
    this.pendingInvite = null
    this.cancelTimers()
    const ws = this.socket
    this.socket = null
    this.generation++
    if (ws !== null) {
      ws.cancel()
    }
    const authFailed = code === 'AUTH_FAILED'
    const roomFull = code === 'ROOM_FULL'
    this.update({
      connection: authFailed ? 'auth_failed' : 'disconnected', lastError: code, bound: this.deps.store.isBound(),
    })
    this.emitToast(
      authFailed ? 'auth_failed' : roomFull ? 'room_full' : 'error',
      authFailed ? '口令不匹配，绑定失败' : roomFull ? '房间已满，无法加入' : `连接失败：${code}`,
    )
  }

  /** 建连瞬间 5 次快速校时（0/250/500/800/1100ms），之后每 8s 一次；18s 无回包掐断 */
  private startHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      this.deps.clearTimer(this.heartbeatTimer)
    }
    this.burstIndex = 0
    this.scheduleNextHeartbeat(SYNC_HEARTBEAT_BURST_GAPS_MS[0])
  }

  private scheduleNextHeartbeat(delayMs: number): void {
    this.heartbeatTimer = this.deps.setTimer(() => {
      this.heartbeatTimer = null
      if (this.destroyed || this.manualClose || this.terminalError !== null) {
        return
      }
      const ws = this.socket
      if (ws === null) {
        return
      }
      if (!ws.send(encodePing(this.deps.nowMs(), this.filteredRttMs()))) {
        ws.cancel()
        return
      }
      const now = this.deps.nowMs()
      if (this.lastPongAtMs > 0 && now - this.lastPongAtMs > SYNC_PONG_TIMEOUT_MS) {
        ws.cancel()
        return
      }
      this.burstIndex++
      const next = this.burstIndex < SYNC_HEARTBEAT_BURST_GAPS_MS.length ? SYNC_HEARTBEAT_BURST_GAPS_MS[this.burstIndex] : SYNC_HEARTBEAT_MS
      this.scheduleNextHeartbeat(next)
    }, delayMs)
  }

  /* ==================== 下行处理 ==================== */

  private handleDownstream(text: string): void {
    const msg = parseSyncDownstream(text)
    if (msg === null) {
      return
    }
    switch (msg.type) {
      case 'state_snapshot': this.onSnapshot(msg.liveAnchor, msg.snapshot); break
      case 'state': this.onRemoteState(msg); break
      case 'ack': this.onAck(msg.seq); break
      case 'barrier_status': this.onBarrierStatus(msg); break
      case 'peer_status': this.onPeerStatus(msg.members); break
      case 'peer_buffering': this.onPeerBuffering(msg.from, msg.buffering); break
      case 'peer_watching': this.onPeerWatching(msg.from, msg.media, msg.title); break
      case 'pong': this.onPong(msg.clientTime, msg.serverTime); break
      case 'report_pos': this.onReportPos(msg.requesterId); break
      case 'sync_tick': this.onSyncTick(msg); break
      case 'error': this.onError(msg.code); break
    }
  }

  private onSnapshot(liveAnchor: boolean, snap: SyncSnapshot): void {
    const myId = this.deps.store.clientId()
    const invite = this.pendingInvite
    const newlyBound = invite !== null
    if (invite !== null) {
      this.deps.store.saveBinding(invite, this.pendingNickname)
      this.pendingInvite = null
    }
    if (!liveAnchor) {
      // 仅入房首包重置校时；liveAnchor 回包不得把已测好的偏移打回 0
      this.gate.reset(snap.seq)
      this.reconnectAttempt = 0
      this.lastPongAtMs = this.deps.nowMs()
      this.clockWindow.reset()
    }
    const noClockYet = this.state.clockSamples === 0
    const wasReconnecting = this.state.connection === 'reconnecting'
    const peerMember = pickPrimaryPeer(snap.members, myId)
    const hasWatchingOther = snap.members.some((m) => m.clientId !== myId && m.presence === 'watching')
    const selfMember = snap.members.find((m) => m.clientId === myId) ?? null
    const rawBarrier = snap.barrier !== null && (snap.barrier.members.length === 0 || snap.barrier.members.indexOf(myId) >= 0) ? snap.barrier : null
    const alreadyWatching = (selfMember !== null && selfMember.presence === 'watching') || (this.selfPresence === 'watching' && selfMember !== null)
    const roomPlaying = snap.playing && snap.media !== null
    const lateJoining = rawBarrier === null && roomPlaying && hasWatchingOther && !alreadyWatching
    const peerNick = peerMember === null ? '' : peerMember.nickname
    if (peerNick.length > 0) {
      this.deps.store.setPeerNickname(peerNick)
    }
    const now = this.deps.nowMs()
    const snapPeerWatching = peerMember !== null && peerMember.presence === 'watching' && snap.media !== null
      ? { media: snap.media, title: snap.media.kind === 'live_channel' ? snap.media.channelName : snap.media.title, fromNickname: peerNick, atMs: now }
      : null
    this.update({
      connection: 'connected',
      bound: this.deps.store.isBound(),
      clientId: myId,
      rttMs: liveAnchor ? this.state.rttMs : null,
      clockOffsetMs: liveAnchor ? this.state.clockOffsetMs : 0,
      clockSamples: liveAnchor ? this.state.clockSamples : 0,
      connectEpoch: liveAnchor ? this.state.connectEpoch : this.state.connectEpoch + 1,
      roomId: snap.roomId.length > 0 ? snap.roomId : this.currentRoomId,
      nickname: this.state.nickname.length > 0 ? this.state.nickname : this.currentNickname,
      peer: peerMember,
      peerNickname: peerNick,
      peerWatching: snapPeerWatching ?? (!hasWatchingOther ? null : this.state.peerWatching),
      snapshot: snap,
      lastError: null,
      barrierId: rawBarrier === null ? '' : rawBarrier.id,
      barrierReady: rawBarrier === null ? 0 : rawBarrier.ready.length,
      barrierTotal: rawBarrier === null ? 0 : Math.max(rawBarrier.total, rawBarrier.members.length),
      barrierSelfReady: rawBarrier !== null && rawBarrier.ready.indexOf(myId) >= 0,
      barrierTimeoutAtMs: rawBarrier === null ? 0 : now + (rawBarrier.timeoutMs > 0 ? rawBarrier.timeoutMs : 25000),
      lateJoining,
      pausedByRemote: rawBarrier === null && snap.media !== null && !snap.playing && hasWatchingOther,
    })
    if (!liveAnchor || this.heartbeatTimer === null) {
      this.startHeartbeat()
    }
    if (liveAnchor && noClockYet) {
      // 还没 pong：先把快照挂起，首个 pong 到达后用最新 offset 再触发对齐（最长 800ms 兜底）
      this.pendingLiveAnchor = { snap, peer: peerMember }
      if (this.liveAnchorTimer === null) {
        this.liveAnchorTimer = this.deps.setTimer(() => {
          this.liveAnchorTimer = null
          const pending = this.pendingLiveAnchor
          this.pendingLiveAnchor = null
          if (pending !== null) {
            this.emitRemote({ kind: 'snapshot', snapshot: pending.snap, peer: pending.peer })
          }
        }, SYNC_LIVE_ANCHOR_CLOCK_WAIT_MS)
      }
      return
    }
    this.emitRemote({ kind: 'snapshot', snapshot: snap, peer: peerMember })
    this.emitToast(
      newlyBound ? 'bound' : wasReconnecting ? 'reconnected' : 'connected',
      newlyBound ? '已绑定专属房间' : wasReconnecting ? '已重新连入专属房间' : '已连入专属房间',
    )
  }

  private onAck(seq: number): void {
    if (!this.gate.accept(seq)) {
      return
    }
    // ack 不含新的 basePosMs，绝不拿它覆写 snapshot.serverTime；只推进 seq
    this.update({ snapshot: { ...this.state.snapshot, seq: Math.max(this.state.snapshot.seq, seq) } })
  }

  private onRemoteState(msg: Extract<SyncDownstream, { type: 'state' }>): void {
    if (!this.gate.accept(msg.seq)) {
      return
    }
    const fromNick = msg.from === null ? '' : msg.from.nickname
    const fromId = msg.from === null ? '' : msg.from.clientId
    const now = this.deps.nowMs()
    this.gate.withRemoteApply(() => {
      const cur = this.state
      const members = msg.members.length > 0 ? msg.members : cur.snapshot.members
      const peer = msg.members.length > 0 ? pickPrimaryPeer(members, cur.clientId) : cur.peer
      const hasWatchingOther = msg.members.length > 0
        ? members.some((m) => m.clientId !== cur.clientId && m.presence === 'watching')
        : peer !== null && peer.presence === 'watching'
      const nextWatching: PeerWatchingInfo | null = !hasWatchingOther
        ? null
        : msg.media !== null && (msg.op === 'media_change' || msg.op === 'play')
          ? { media: msg.media, title: msg.media.kind === 'live_channel' ? msg.media.channelName : msg.media.title, fromNickname: fromNick.length > 0 ? fromNick : (peer === null ? '' : peer.nickname), atMs: now }
          : cur.peerWatching
      const incomingBarrier = msg.barrier
      const barrierId = msg.barrierId.length > 0 ? msg.barrierId : (incomingBarrier === null ? '' : incomingBarrier.id)
      // 只认"与我有关"的屏障：成员表里没有我 → 我是待机设备，绝不记 barrierId
      const barrierMine = incomingBarrier === null || incomingBarrier.members.length === 0 || incomingBarrier.members.indexOf(cur.clientId) >= 0
      const releasedForOthers = msg.startAtServerTime > 0 && incomingBarrier === null && barrierId.length > 0 && cur.barrierId !== barrierId
      const ignoreBarrier = !barrierMine || releasedForOthers
      const nextBarrierId = ignoreBarrier ? '' : incomingBarrier !== null ? incomingBarrier.id : barrierId.length > 0 ? barrierId : ''
      const membersSize = members.length
      const nextBarrierTotal = ignoreBarrier
        ? 0
        : incomingBarrier !== null
          ? Math.max(incomingBarrier.total, incomingBarrier.members.length)
          : barrierId.length > 0 ? (msg.startAtServerTime > 0 && cur.barrierTotal <= 0 ? membersSize : cur.barrierTotal) : 0
      const nextBarrierReady = ignoreBarrier
        ? 0
        : incomingBarrier !== null
          ? incomingBarrier.ready.length
          : barrierId.length > 0 && msg.startAtServerTime > 0 ? Math.max(nextBarrierTotal, cur.barrierReady) : 0
      const nextSelfReady = ignoreBarrier
        ? false
        : incomingBarrier !== null
          ? incomingBarrier.ready.indexOf(cur.clientId) >= 0
          : barrierId.length > 0 && msg.startAtServerTime > 0
      const nextLateJoining = incomingBarrier !== null ? false : msg.op === 'play' ? false : cur.lateJoining
      const nextPausedByRemote = msg.op === 'pause' ? true : msg.op === 'play' || msg.op === 'media_change' ? false : cur.pausedByRemote
      this.update({
        snapshot: {
          ...cur.snapshot,
          media: msg.media ?? cur.snapshot.media, playing: msg.playing, basePosMs: msg.basePosMs, speed: msg.speed,
          serverTime: msg.serverTime, seq: msg.seq, members, barrier: incomingBarrier,
        },
        peer,
        peerNickname: peer === null ? cur.peerNickname : peer.nickname,
        peerWatching: nextWatching,
        barrierId: nextBarrierId,
        barrierReady: nextBarrierReady,
        barrierTotal: nextBarrierTotal,
        barrierSelfReady: nextSelfReady,
        barrierTimeoutAtMs: incomingBarrier !== null
          ? now + (incomingBarrier.timeoutMs > 0 ? incomingBarrier.timeoutMs : 25000)
          : barrierId.length > 0 ? cur.barrierTimeoutAtMs : 0,
        lateJoining: nextLateJoining,
        pausedByRemote: nextPausedByRemote,
      })
    })
    const snap = this.state
    const isSelf = fromId.length > 0 && fromId === snap.clientId
    if (!isSelf) {
      this.emitRemote({
        kind: 'state', op: msg.op, seq: msg.seq, serverTime: msg.serverTime, playing: msg.playing, basePosMs: msg.basePosMs,
        speed: msg.speed, media: msg.media, fromNickname: fromNick, fromClientId: fromId, members: snap.snapshot.members,
        barrierId: msg.barrierId, startAtServerTime: msg.startAtServerTime, barrier: msg.barrier,
      })
    }
    const peerNick = snap.peer === null ? '' : snap.peer.nickname
    if (peerNick.length > 0) {
      this.deps.store.setPeerNickname(peerNick)
    }
  }

  private onBarrierStatus(msg: Extract<SyncDownstream, { type: 'barrier_status' }>): void {
    if (msg.barrierId.length === 0) {
      return
    }
    const cur = this.state
    if (msg.cancelled) {
      if (cur.barrierId === msg.barrierId) {
        this.update({ snapshot: { ...cur.snapshot, barrier: null }, barrierId: '', barrierReady: 0, barrierTotal: 0, barrierSelfReady: false, barrierTimeoutAtMs: 0 })
      }
      return
    }
    if (cur.barrierId.length > 0 && cur.barrierId === msg.barrierId) {
      const total = msg.total > 0 ? msg.total : msg.members > 0 ? msg.members : cur.barrierTotal
      this.update({
        barrierReady: msg.ready,
        barrierTotal: total,
        barrierSelfReady: cur.barrierSelfReady || (total > 0 && msg.ready >= total),
        barrierTimeoutAtMs: msg.timeoutMs > 0 ? this.deps.nowMs() + msg.timeoutMs : cur.barrierTimeoutAtMs,
      })
    }
  }

  private onPeerStatus(members: SyncMember[]): void {
    const myId = this.deps.store.clientId()
    const others = members.filter((m) => m.clientId !== myId)
    const peer = pickPrimaryPeer(members, myId)
    const prevOthers = this.state.snapshot.members.filter((m) => m.clientId !== myId)
    const prevPeer = this.state.peer
    const hadBufferingOther = prevOthers.some((m) => m.buffering)
    const hasBufferingOther = others.some((m) => m.buffering)
    const hasWatchingOther = others.some((m) => m.presence === 'watching')
    if (peer !== null && peer.nickname.length > 0) {
      this.deps.store.setPeerNickname(peer.nickname)
    }
    const now = this.deps.nowMs()
    const cur = this.state
    const nextWatching: PeerWatchingInfo | null = !hasWatchingOther
      ? null
      : cur.peerWatching !== null
        ? cur.peerWatching
        : cur.snapshot.media !== null
          ? { media: cur.snapshot.media, title: mediaTitle(cur.snapshot.media), fromNickname: peer === null ? '' : peer.nickname, atMs: now }
          : null
    this.update({ snapshot: { ...cur.snapshot, members }, peer, peerNickname: peer === null ? '' : peer.nickname, peerWatching: nextWatching })
    // 正在缓冲的对端离线或退出观影 → 立刻解除缓冲互等暂停
    if (hadBufferingOther && !hasBufferingOther) {
      this.emitRemote({ kind: 'peer_buffering', fromNickname: '', buffering: false, atMs: now })
    }
    const joined = others.find((o) => prevOthers.every((p) => p.clientId !== o.clientId)) ?? null
    const left = prevOthers.find((p) => others.every((o) => o.clientId !== p.clientId)) ?? null
    if (joined !== null) {
      this.emitToast('peer_joined', `${joined.nickname} 已加入房间`, null, joined.nickname)
    } else if (left !== null) {
      this.emitToast('peer_left', `${left.nickname} 已离开房间`, null, left.nickname)
    } else if (peer !== null && prevPeer === null) {
      this.emitToast('peer_joined', `${peer.nickname} 已加入房间`, null, peer.nickname)
    } else if (peer === null && prevPeer !== null) {
      this.emitToast('peer_left', `${prevPeer.nickname} 已离开房间`, null, prevPeer.nickname)
    }
  }

  private onPeerBuffering(from: SyncMember | null, buffering: boolean): void {
    const fromId = from === null ? '' : from.clientId
    const cur = this.state
    const members = cur.snapshot.members.map((m) => {
      const hit = fromId.length > 0 ? m.clientId === fromId : m.clientId !== cur.clientId
      return hit ? { ...m, buffering } : m
    })
    this.update({ snapshot: { ...cur.snapshot, members }, peer: pickPrimaryPeer(members, cur.clientId) ?? cur.peer })
    const nick = from === null ? '' : from.nickname
    const now = this.deps.nowMs()
    const stillBuffering = this.state.snapshot.members.some((m) => m.clientId !== this.state.clientId && m.buffering)
    if (buffering || !stillBuffering) {
      this.emitRemote({ kind: 'peer_buffering', fromNickname: nick, buffering, atMs: now })
    }
    if (buffering) {
      this.emitToast('peer_buffering', HINT_PEER_BUFFERING, null, nick)
    } else if (!stillBuffering) {
      this.emitToast('peer_ready', '对方已就绪', null, nick)
    }
  }

  private onPeerWatching(from: SyncMember | null, media: SyncMedia | null, title: string): void {
    const finalTitle = title.length > 0 ? title : media === null ? '' : mediaTitle(media)
    const fromNick = from === null ? '' : from.nickname
    const now = this.deps.nowMs()
    this.update({ peerWatching: { media, title: finalTitle, fromNickname: fromNick, atMs: now } })
    this.emitRemote({ kind: 'peer_watching', media, title: finalTitle, fromNickname: fromNick, atMs: now })
    this.emitToast(
      'peer_watching',
      finalTitle.length === 0 ? '对方正在看片 · 点击同步加入' : `对方正在看《${finalTitle}》· 点击同步加入`,
      media, fromNick,
    )
  }

  private onPong(clientTime: number, serverTime: number): void {
    const now = this.deps.nowMs()
    const est = estimateClock(clientTime, serverTime, now)
    this.lastPongAtMs = now
    if (this.probeTimer !== null) {
      this.deps.clearTimer(this.probeTimer)
      this.probeTimer = null
    }
    this.clockWindow.add(est)
    const filteredOffset = this.clockWindow.bestOffsetMs
    const displayRtt = est.rttMs
    const firstSync = this.state.clockSamples + 1 === 1
    this.update({ rttMs: displayRtt, clockOffsetMs: filteredOffset, clockSamples: this.state.clockSamples + 1 })
    if (firstSync) {
      const pending = this.pendingLiveAnchor
      this.pendingLiveAnchor = null
      if (pending !== null) {
        if (this.liveAnchorTimer !== null) {
          this.deps.clearTimer(this.liveAnchorTimer)
          this.liveAnchorTimer = null
        }
        this.emitRemote({ kind: 'snapshot', snapshot: pending.snap, peer: pending.peer })
      }
    }
  }

  /** 权威观影者被索要真实进度：立刻读本地播放器并回 anchor */
  private onReportPos(requesterId: string): void {
    const sample = this.positionProvider === null ? null : this.positionProvider()
    if (sample === null) {
      return
    }
    this.sendAnchor(sample.positionMs, sample.playing, sample.speed, requesterId.length > 0 ? requesterId : null)
  }

  /** 静默保鲜：不改 seq、不弹提示，只刷新房间时间轴基准 */
  private onSyncTick(msg: Extract<SyncDownstream, { type: 'sync_tick' }>): void {
    const cur = this.state
    if (cur.barrierId.length > 0 || cur.lateJoining) {
      return
    }
    if (!msg.playing || msg.serverTime <= 0) {
      return
    }
    const fromId = msg.from === null ? '' : msg.from.clientId
    if (fromId.length > 0 && fromId === cur.clientId) {
      return
    }
    const incomingMedia = msg.media
    if (incomingMedia === null) {
      return
    }
    const snapMedia = cur.snapshot.media
    if (snapMedia !== null && !isSameSyncMedia(snapMedia, incomingMedia)) {
      return
    }
    const safeSpeed = msg.speed > 0 ? msg.speed : cur.snapshot.speed > 0 ? cur.snapshot.speed : 1
    this.update({
      snapshot: { ...cur.snapshot, playing: true, basePosMs: Math.max(0, msg.basePosMs), speed: safeSpeed, serverTime: msg.serverTime },
      pausedByRemote: false,
    })
    this.emitRemote({
      kind: 'sync_tick', serverTime: msg.serverTime, basePosMs: Math.max(0, msg.basePosMs), playing: true, speed: safeSpeed,
      media: incomingMedia, fromClientId: fromId,
    })
  }

  private onError(code: string): void {
    if (code === 'AUTH_FAILED' || code === 'ROOM_FULL') {
      this.failTerminal(code)
      return
    }
    this.update({ lastError: code })
    this.emitToast('error', `同步错误：${code}`)
  }

  /* ==================== 本地乐观应用 ==================== */

  private applyLocalAction(action: SyncAction): Partial<SyncState> {
    const snap = this.state.snapshot
    switch (action.kind) {
      case 'play':
        return { snapshot: { ...snap, playing: true, basePosMs: action.positionMs ?? snap.basePosMs, speed: action.speed ?? snap.speed }, pausedByRemote: false }
      case 'pause':
        return {
          snapshot: { ...snap, playing: false, basePosMs: action.positionMs ?? snap.basePosMs, barrier: null },
          barrierId: '', barrierReady: 0, barrierTotal: 0, barrierSelfReady: false, barrierTimeoutAtMs: 0, pausedByRemote: false,
        }
      case 'seek':
        return { snapshot: { ...snap, basePosMs: action.positionMs }, pausedByRemote: false }
      case 'speed':
        return { snapshot: { ...snap, speed: action.speed }, pausedByRemote: false }
      case 'media_change':
        return {
          snapshot: { ...snap, media: action.media, basePosMs: 0, playing: true, barrier: null },
          barrierId: '', barrierReady: 0, barrierTotal: 0, barrierSelfReady: false, barrierTimeoutAtMs: 0, pausedByRemote: false,
        }
      case 'ready': {
        const total = this.state.barrierTotal
        const nextReady = this.state.barrierSelfReady ? this.state.barrierReady : Math.min(this.state.barrierReady + 1, Math.max(total, 1))
        return {
          barrierSelfReady: this.state.barrierId.length > 0,
          barrierReady: this.state.barrierId.length > 0 ? nextReady : this.state.barrierReady,
        }
      }
      case 'buffering': {
        const members = snap.members.map((m) => (m.clientId === this.state.clientId ? { ...m, buffering: action.buffering } : m))
        return { snapshot: { ...snap, members }, peer: pickPrimaryPeer(members, this.state.clientId) ?? this.state.peer }
      }
    }
  }
}

/** 多设备同房间时优先挑正在观影的对端 */
export function pickPrimaryPeer(members: ReadonlyArray<SyncMember>, myId: string): SyncMember | null {
  const others = members.filter((m) => m.clientId !== myId)
  return others.find((m) => m.presence === 'watching') ?? others[0] ?? null
}

function mediaTitle(media: SyncMedia): string {
  return media.kind === 'live_channel' ? media.channelName : media.title
}

function redact(raw: string, secret: string): string {
  if (raw.length === 0) {
    return ''
  }
  let out = raw.replace(/STARBASE-SYNC:\/\/[A-Za-z0-9_-]+/g, 'STARBASE-SYNC://***')
  out = out.replace(/"passcode"\s*:\s*"[^"]*"/g, '"passcode":"***"')
  out = out.replace(/passcode=[^\s&,;]+/g, 'passcode=***')
  out = out.replace(/"secret"\s*:\s*"[^"]*"/g, '"secret":"***"')
  if (secret.length > 0) {
    out = out.split(secret).join('***')
  }
  return out
}
