import { AppStorageV2 } from '@kit.ArkUI'
import {
  decideCorrection, expectedPosMs, seekLeadMs, planBarrierRelease, isSameSyncMedia, HINT_PEER_BUFFERING,
  INITIAL_MUTUAL_BUFFER_STATE, onLocalBuffering, onPeerBuffering, onUserPause, onUserPlay, bufferTick,
  type BufferDecision, type MutualBufferState, type RemoteSyncEvent, type SyncAction, type SyncCorrection,
  type SyncMedia, type SyncPositionSample, type SyncState,
} from 'starbase-core'
import { AvPlayerEngine, INITIAL_PLAYER_TICK, INITIAL_PLAYER_UI, type PlayerEvent, type PlayerTickState, type PlayerUiState } from '../platform/AvPlayerEngine'
import { setTimerHandle, setIntervalHandle, clearTimerHandle, clearIntervalHandle } from '../platform/PlatformTimer'

/** 本地动作上行通道：由 SyncStore 注入，控制器不直接依赖客户端 */
export type SyncUploader = (action: SyncAction) => void

/** 播放器对页面的全部可观察状态（低频） */
export interface PlayerView {
  readonly ui: PlayerUiState
  readonly tick: PlayerTickState
  readonly fullscreen: boolean
  /** 一起看相关 */
  readonly syncing: boolean
  readonly barrierWaiting: boolean
  readonly hint: string
}

/**
 * 播放控制器：协调引擎、观看记录与一起看纠偏。
 * 纠偏阶梯、屏障放行、缓冲互等的判定全部来自 core；这里只负责把它们接到真实播放器上。
 */
@ObservedV2
export class PlayerController {
  @Trace ui: PlayerUiState = INITIAL_PLAYER_UI
  @Trace tick: PlayerTickState = INITIAL_PLAYER_TICK
  @Trace fullscreen: boolean = false
  @Trace syncing: boolean = false
  @Trace barrierWaiting: boolean = false
  @Trace hint: string = ''
  /** 当前基础倍速（用户选择）；纠偏的临时倍率不改这个值 */
  @Trace speed: number = 1
  @Trace volume: number = 1

  private engine: AvPlayerEngine | null = null
  private media: SyncMedia | null = null
  private syncState: SyncState | null = null
  private buffer: MutualBufferState = INITIAL_MUTUAL_BUFFER_STATE
  private baseSpeed: number = 1
  private gentleActive: boolean = false
  private lastHeartbeatAt: number = 0
  private hardSeekCooldownUntil: number = 0
  private driftTimer: number = -1
  private bufferTimer: number = -1
  private anchorTimer: number = -1
  private releaseTimer: number = -1
  private scheduledBarrierId: string = ''
  private uploader: SyncUploader | null = null
  private bufferGate: boolean = true
  /** XComponent 画面 id；引擎尚未创建时先记下，open 后补绑 */
  private surfaceId: string = ''

  /** 缓冲互等开关（设置页可关） */
  setBufferGate(on: boolean): void {
    this.bufferGate = on
  }

  /** 注入上行通道（SyncStore.init 之后调用） */
  setUploader(uploader: SyncUploader): void {
    this.uploader = uploader
  }

  /** 长按 2x 临时倍速（不改基础倍速、不上报同步）；传 null 恢复基础倍速 */
  setTemporarySpeed(rate: number | null): void {
    const e = this.engine
    if (e !== null) {
      e.setSpeed(rate !== null && rate > 0 ? rate : this.baseSpeed)
    }
  }

  /** 切换画面比例（透传给引擎） */
  setScaleType(mode: string): void {
    const e = this.engine
    if (e !== null) {
      e.setScaleType(mode)
    }
  }

  /** 当前播放位置（毫秒），供 report_pos 与进度保存读取 */
  currentPositionMs(): number {
    const e = this.engine
    return e === null ? 0 : e.getPositionMs()
  }

  /** 一起看 report_pos 索要的本机锚点 */
  positionSample(): SyncPositionSample | null {
    const e = this.engine
    if (e === null) {
      return null
    }
    const sample: SyncPositionSample = {
      positionMs: e.getPositionMs(), playing: e.isPlaying(), speed: this.speed > 0 ? this.speed : 1,
    }
    return sample
  }

  /** 本机缓冲状态变化：接入缓冲互等策略 */
  onLocalBuffering(buffering: boolean): void {
    const t = onLocalBuffering(this.buffer, buffering)
    this.applyBufferDecision(t.decision)
    this.buffer = t.state
    const up = this.uploader
    if (up !== null && this.syncing) {
      up({ kind: 'buffering', buffering: buffering })
    }
  }

  /** XComponent 就绪时绑定画面；引擎尚未创建时先记下，open 后补绑 */
  attachSurface(surfaceId: string): void {
    this.surfaceId = surfaceId
    const e = this.engine
    if (e !== null) {
      e.attachSurface(surfaceId)
    }
  }

  /** 打开一个视频；announce=false 用于切清晰度等不改变媒体身份的重载 */
  async open(url: string, headers: Record<string, string>, media: SyncMedia | null, announce: boolean = true): Promise<void> {
    this.stopLoops()
    this.media = media
    let engine = this.engine
    if (engine === null) {
      const created = new AvPlayerEngine((event: PlayerEvent, detail: string) => {
        this.onEngineEvent(event, detail)
      })
      created.setTickListener((t: PlayerTickState) => {
        this.tick = t
      })
      // 播放器的缓冲事件：同步界面缓冲指示，并接入"缓冲互等"策略
      created.setBufferingListener((buffering: boolean) => {
        this.ui = {
          prepared: this.ui.prepared, playing: this.ui.playing, buffering: buffering, ended: this.ui.ended,
          error: this.ui.error, durationMs: this.ui.durationMs,
        }
        this.onLocalBuffering(buffering)
      })
      if (this.surfaceId.length > 0) {
        created.attachSurface(this.surfaceId)
      }
      this.engine = created
      engine = created
    }
    this.ui = { prepared: false, playing: false, buffering: false, ended: false, error: '', durationMs: 0 }
    await engine.load(url, headers)
    // 等待期间页面可能已销毁（release 把 engine 置空），只在仍是同一引擎时补绑画面
    if (this.engine === engine) {
      if (this.surfaceId.length > 0) {
        engine.attachSurface(this.surfaceId)
      }
      engine.setVolume(this.volume)
      if (this.speed !== 1) {
        engine.setSpeed(this.speed)
      }
      if (media !== null && announce) {
        this.upload({ kind: 'media_change', media: media })
      }
      if (this.syncing) {
        this.startLoops()
        const s = this.syncState
        const m = this.media
        const sm = s === null ? null : s.snapshot.media
        if (s !== null && !this.barrierWaiting && s.barrierId.length === 0 && m !== null && sm !== null && isSameSyncMedia(m, sm)) {
          this.alignTo(s.snapshot.basePosMs, s.snapshot.serverTime, s.snapshot.playing, s.snapshot.speed)
        }
      }
    }
  }

  play(announce: boolean = true): void {
    this.hint = ''
    const t = onUserPlay(this.buffer)
    this.buffer = t.state
    const e = this.engine
    if (e !== null) {
      e.play()
    }
    // 用户主动播放 → 上报；远端驱动的播放走 alignTo，不经过这里，避免回声
    if (announce) {
      this.upload({ kind: 'play', positionMs: e === null ? null : e.getPositionMs(), speed: this.baseSpeed })
    }
  }

  pause(): void {
    const t = onUserPause(this.buffer)
    this.buffer = t.state
    const e = this.engine
    if (e !== null) {
      e.pause()
    }
    this.upload({ kind: 'pause', positionMs: e === null ? null : e.getPositionMs() })
  }

  seek(positionMs: number): void {
    const e = this.engine
    if (e !== null) {
      e.seek(positionMs)
    }
    if (this.syncing) {
      this.sendSeek(positionMs)
    }
  }

  setSpeed(rate: number, announce: boolean = true): void {
    const v = rate > 0 ? rate : 1
    this.baseSpeed = v
    this.speed = v
    this.gentleActive = false
    const e = this.engine
    if (e !== null) {
      e.setSpeed(v)
    }
    if (announce && this.syncing) {
      this.upload({ kind: 'speed', speed: v })
    }
  }

  setVolume(volume: number): void {
    const v = Math.max(0, Math.min(1, volume))
    this.volume = v
    const e = this.engine
    if (e !== null) {
      e.setVolume(v)
    }
  }

  /** 退出播放：释放全部资源（定时器 + 播放器） */
  release(): void {
    this.stopLoops()
    const e = this.engine
    this.engine = null
    if (e !== null) {
      e.release()
    }
    this.media = null
    this.syncState = null
    this.syncing = false
    this.barrierWaiting = false
    this.hint = ''
  }

  /** 由一起看状态驱动：开始同步（进入 WATCHING） */
  startSync(state: SyncState): void {
    this.syncState = state
    this.syncing = true
    this.barrierWaiting = state.barrierId.length > 0
    this.startLoops()
  }

  stopSync(): void {
    this.syncing = false
    this.syncState = null
    this.barrierWaiting = false
    this.stopLoops()
  }

  /** 同步状态变化（由 SyncStore 推送） */
  applySyncState(state: SyncState): void {
    this.syncState = state
    this.barrierWaiting = state.barrierId.length > 0
  }

  /** 处理来自中继的远端事件 */
  onRemoteEvent(event: RemoteSyncEvent): void {
    if (!this.syncing) {
      return
    }
    if (event.kind === 'snapshot' || event.kind === 'state') {
      if (event.kind === 'state' && (event.barrierId.length > 0 || event.startAtServerTime > 0)) {
        this.barrierWaiting = true
        if (event.startAtServerTime > 0) {
          this.scheduleBarrierRelease(event.startAtServerTime, event.basePosMs, event.speed)
        } else {
          const e = this.engine
          if (e !== null && e.isPlaying()) {
            e.pause()
          }
        }
        this.sendBarrierReady()
        return
      }
      this.barrierWaiting = false
      const snap = event.kind === 'snapshot' ? event.snapshot : this.syncState?.snapshot
      if (snap !== undefined && snap !== null) {
        this.alignTo(snap.basePosMs, snap.serverTime, snap.playing, snap.speed)
      }
    }
    this.sendBarrierReady()
    if (event.kind === 'sync_tick') {
      this.alignTo(event.basePosMs, event.serverTime, true, event.speed)
    } else if (event.kind === 'peer_buffering') {
      const t = onPeerBuffering(this.buffer, event.buffering, Date.now())
      this.applyBufferDecision(t.decision)
      this.buffer = t.state
    }
  }

  private sendBarrierReady(): void {
    const s = this.syncState
    if (this.syncing && s !== null && s.barrierId.length > 0 && !s.barrierSelfReady && this.ui.prepared) {
      this.upload({ kind: 'ready', barrierId: s.barrierId })
    }
  }

  /** 本地播放进度变化（约每秒一次，用于上报锚点与纠偏） */
  onTick(): void {
    const e = this.engine
    const s = this.syncState
    if (e === null || !this.syncing || s === null || this.barrierWaiting || s.barrierId.length > 0 || s.lateJoining) {
      return
    }
    const pos = e.getPositionMs()
    this.tick = { positionMs: pos, subtitle: this.tick.subtitle }
    this.runDriftCheck(pos)
  }

  private alignTo(basePosMs: number, serverTime: number, playing: boolean, speed: number): void {
    const e = this.engine
    if (e === null || this.syncState === null) {
      return
    }
    const expected = expectedPosMs(basePosMs, serverTime, Date.now(), this.syncState.clockOffsetMs, speed)
    const corr = decideCorrection(e.getPositionMs(), expected, false, this.baseSpeed)
    this.applyCorrection(corr)
    if (playing && !e.isPlaying()) {
      e.play()
    }
    if (!playing && e.isPlaying()) {
      e.pause()
    }
  }

  private runDriftCheck(localPos: number): number {
    const s = this.syncState
    if (s === null || !s.snapshot.playing) {
      return localPos
    }
    const now = Date.now()
    if (now < this.hardSeekCooldownUntil) {
      return localPos
    }
    const gap = this.lastHeartbeatAt === 0 ? 1000 : now - this.lastHeartbeatAt
    this.lastHeartbeatAt = now
    const expected = expectedPosMs(s.snapshot.basePosMs, s.snapshot.serverTime, now, s.clockOffsetMs, s.snapshot.speed)
    const corr = decideCorrection(localPos, expected, false, this.baseSpeed)
    this.applyCorrection(corr, gap)
    return expected
  }

  private applyCorrection(corr: SyncCorrection, heartbeatGapMs: number = 1000): void {
    const e = this.engine
    if (e === null) {
      return
    }
    if (corr.kind === 'hard_seek') {
      const lead = seekLeadMs(heartbeatGapMs, this.baseSpeed)
      e.seek(Math.max(0, corr.targetPosMs + lead))
      this.hardSeekCooldownUntil = Date.now() + 2500
      this.restoreBaseSpeed()
      return
    }
    if (corr.kind === 'gentle_rate') {
      e.setSpeed(corr.rate)
      this.gentleActive = true
      return
    }
    this.restoreBaseSpeed()
  }

  private restoreBaseSpeed(): void {
    if (!this.gentleActive) {
      return
    }
    this.gentleActive = false
    const e = this.engine
    if (e !== null) {
      e.setSpeed(this.baseSpeed)
    }
  }

  /** 屏障放行：等到服务器给的时刻再起播，位置差 ≤550ms 不 seek */
  scheduleBarrierRelease(startAtServerTime: number, basePosMs: number, speed: number): void {
    const s = this.syncState
    const e = this.engine
    if (s === null || e === null) {
      return
    }
    if (this.scheduledBarrierId === s.barrierId) {
      return
    }
    this.scheduledBarrierId = s.barrierId
    const plan = planBarrierRelease({
      startAtServerTime: startAtServerTime, basePosMs: basePosMs, speed: speed,
      clockOffsetMs: s.clockOffsetMs, localNowMs: Date.now(), localPosMs: e.getPositionMs(),
      seekLeadMs: seekLeadMs(1000, speed),
    })
    if (this.releaseTimer !== -1) {
      clearTimerHandle(this.releaseTimer)
    }
    this.releaseTimer = setTimerHandle(() => {
      this.releaseTimer = -1
      if (plan.kind === 'seek_then_play') {
        e.seek(plan.seekToMs)
      }
      e.play()
      this.barrierWaiting = false
      this.scheduledBarrierId = ''
    }, plan.waitMs)
  }

  private applyBufferDecision(decision: BufferDecision): void {
    if (!this.bufferGate) {
      return
    }
    const e = this.engine
    if (e === null) {
      return
    }
    if (decision === 'pause_for_peer') {
      e.pause()
      this.hint = HINT_PEER_BUFFERING
      return
    }
    if (decision === 'resume_after_peer') {
      this.hint = ''
      e.play()
    }
  }

  private onEngineEvent(event: PlayerEvent, detail: string): void {
    const durationMs = this.durationOfEngine()
    const next: PlayerUiState = {
      prepared: event === 'prepared' ? true : this.ui.prepared,
      playing: event === 'playing' ? true : (event === 'paused' || event === 'completed') ? false : this.ui.playing,
      buffering: false,
      ended: event === 'completed',
      error: event === 'error' ? detail : '',
      durationMs: event === 'prepared' ? durationMs : this.ui.durationMs,
    }
    this.ui = next
    if (event === 'prepared') {
      const s = this.syncState
      if (this.syncing && s !== null && s.barrierId.length > 0 && !s.barrierSelfReady) {
        this.upload({ kind: 'ready', barrierId: s.barrierId })
      }
    }
  }

  private durationOfEngine(): number {
    const e = this.engine
    return e === null ? 0 : e.getDurationMs()
  }

  /** 本地动作上报给房间（仅在同步观影中） */
  private upload(action: SyncAction): void {
    const up = this.uploader
    if (up !== null && this.syncing) {
      up(action)
    }
  }

  private sendSeek(positionMs: number): void {
    this.upload({ kind: 'seek', positionMs: positionMs })
  }

  private startLoops(): void {
    this.stopLoops()
    this.driftTimer = setIntervalHandle(() => {
      this.onTick()
    }, 1000)
    this.bufferTimer = setIntervalHandle(() => {
      const t = bufferTick(this.buffer, Date.now())
      this.applyBufferDecision(t.decision)
      this.buffer = t.state
    }, 500)
  }

  private stopLoops(): void {
    const ids: number[] = [this.driftTimer, this.bufferTimer, this.anchorTimer, this.releaseTimer]
    for (const id of ids) {
      if (id !== -1) {
        clearIntervalHandle(id)
        clearTimerHandle(id)
      }
    }
    this.driftTimer = -1
    this.bufferTimer = -1
    this.anchorTimer = -1
    this.releaseTimer = -1
  }
}

/** 设置页切换缓冲互等开关：透传给全局播放控制器（避免页面直接持有播放器） */
export function applySyncBufferGate(on: boolean): void {
  const v: PlayerController | undefined = AppStorageV2.connect(PlayerController, 'player', () => new PlayerController())
  const p = v === undefined ? appPlayer() : v
  p.setBufferGate(on)
}

/** 取全局播放控制器（唯一真相来源；AppStorageV2.connect 幂等） */
export function appPlayer(): PlayerController {
  const v: PlayerController | undefined = AppStorageV2.connect(PlayerController, 'player', () => new PlayerController())
  return v === undefined ? new PlayerController() : v
}
