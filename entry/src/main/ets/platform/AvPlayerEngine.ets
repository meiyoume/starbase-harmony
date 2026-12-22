import { media } from '@kit.MediaKit'
import { BusinessError } from '@kit.BasicServicesKit'
import { hilog } from '@kit.PerformanceAnalysisKit'

const DOMAIN = 0x0002
const TAG = 'StarbasePlayer'

/** 播放器低频状态：变化频率低，直接驱动 UI */
export interface PlayerUiState {
  readonly prepared: boolean
  readonly playing: boolean
  readonly buffering: boolean
  readonly ended: boolean
  readonly error: string
  readonly durationMs: number
}

/** 高频状态：进度与字幕，每帧都在变，单独隔离避免整页重绘 */
export interface PlayerTickState {
  readonly positionMs: number
  readonly subtitle: string
}

export const INITIAL_PLAYER_UI: PlayerUiState = {
  prepared: false, playing: false, buffering: false, ended: false, error: '', durationMs: 0,
}

export const INITIAL_PLAYER_TICK: PlayerTickState = { positionMs: 0, subtitle: '' }

export type PlayerEvent = 'prepared' | 'playing' | 'paused' | 'completed' | 'error'

export type PlayerEventListener = (event: PlayerEvent, detail: string) => void

interface StateWaiter {
  state: string
  resolve: () => void
}

/**
 * AVPlayer 引擎：只负责把平台播放器包装成可注入的接口，播放策略与纠偏都在 PlayerController / core。
 * surfaceId 只绑定一次，竖屏与全屏切换不重建播放器。
 * 成员与调用方式均对照官方 @ohos.multimedia.media 声明：
 * 带请求头的地址走 createMediaSourceWithUrl + setMediaSource；任意倍率用 setPlaybackRate。
 */
export class AvPlayerEngine {
  private player: media.AVPlayer | null = null
  private surfaceId: string = ''
  private url: string = ''
  private tick: PlayerTickState = INITIAL_PLAYER_TICK
  private readonly tickListeners: Array<(t: PlayerTickState) => void> = []
  private readonly listener: PlayerEventListener
  private readonly stateWaiters: StateWaiter[] = []

  constructor(listener: PlayerEventListener) {
    this.listener = listener
  }

  setTickListener(fn: (t: PlayerTickState) => void): void {
    this.tickListeners.push(fn)
  }

  getCurrentTick(): PlayerTickState {
    return this.tick
  }

  getCurrentUrl(): string {
    return this.url
  }

  getPositionMs(): number {
    const p = this.player
    if (p === null) {
      return 0
    }
    return p.currentTime
  }

  /** 总时长（毫秒）；未就绪为 0；直播等不可寻址的流上官方返回 -1，同样按 0（无时长）处理 */
  getDurationMs(): number {
    const p = this.player
    if (p === null) {
      return 0
    }
    const d = Number(p.duration)
    return Number.isFinite(d) && d > 0 ? d : 0
  }

  isPlaying(): boolean {
    return this.player !== null && this.player.state === 'playing'
  }

  /** XComponent 首次就绪时绑定；之后切全屏只换布局，不重新绑定 */
  attachSurface(surfaceId: string): void {
    if (surfaceId.length === 0) {
      return
    }
    this.surfaceId = surfaceId
    const p = this.player
    if (p !== null) {
      p.surfaceId = surfaceId
    }
  }

  /** 载入并准备；复用同一个播放器实例 */
  async load(url: string, headers: Record<string, string> = {}): Promise<void> {
    this.url = url
    if (this.player === null) {
      this.player = await media.createAVPlayer()
      this.bindEvents(this.player)
    } else {
      await this.reset()
    }
    const p = this.player
    if (Object.keys(headers).length > 0) {
      const src: media.MediaSource = media.createMediaSourceWithUrl(url, headers)
      await p.setMediaSource(src)
    } else {
      p.url = url
    }
    await this.waitForState('initialized')
    if (this.surfaceId.length > 0) {
      p.surfaceId = this.surfaceId
    }
    await p.prepare()
    await this.waitForState('prepared')
  }

  private waitForState(target: string): Promise<void> {
    const p = this.player
    if (p === null || p.state === target) {
      return Promise.resolve()
    }
    return new Promise<void>((resolve: () => void) => {
      this.stateWaiters.push({ state: target, resolve: resolve })
    })
  }

  play(): void {
    const p = this.player
    if (p === null) {
      return
    }
    if (p.state === 'prepared' || p.state === 'paused' || p.state === 'completed') {
      p.play()
    }
  }

  pause(): void {
    const p = this.player
    if (p !== null && p.state === 'playing') {
      p.pause()
    }
  }

  seek(positionMs: number): void {
    const p = this.player
    if (p !== null) {
      p.seek(Math.max(0, positionMs), media.SeekMode.SEEK_CLOSEST)
    }
  }

  /** 任意倍率播放（纠偏会用 0.96 / 1.04 这类非档位值，所以不能用档位枚举的 setSpeed） */
  setSpeed(rate: number): void {
    const p = this.player
    if (p === null || rate <= 0) {
      return
    }
    try {
      p.setPlaybackRate(rate)
    } catch (e) {
      p.setSpeed(this.nearestPlaybackSpeed(rate))
    }
  }

  private nearestPlaybackSpeed(rate: number): media.PlaybackSpeed {
    if (rate <= 0.625) {
      return media.PlaybackSpeed.SPEED_FORWARD_0_50_X
    }
    if (rate <= 0.875) {
      return media.PlaybackSpeed.SPEED_FORWARD_0_75_X
    }
    if (rate <= 1.125) {
      return media.PlaybackSpeed.SPEED_FORWARD_1_00_X
    }
    if (rate <= 1.375) {
      return media.PlaybackSpeed.SPEED_FORWARD_1_25_X
    }
    if (rate <= 1.625) {
      return media.PlaybackSpeed.SPEED_FORWARD_1_50_X
    }
    if (rate <= 1.875) {
      return media.PlaybackSpeed.SPEED_FORWARD_1_75_X
    }
    return media.PlaybackSpeed.SPEED_FORWARD_2_00_X
  }

  /** 音量 0..1（右半屏竖向手势调用） */
  setVolume(volume: number): void {
    const p = this.player
    if (p !== null) {
      const v = Math.max(0, Math.min(1, volume))
      if (p.state === 'prepared' || p.state === 'playing' || p.state === 'paused' || p.state === 'completed') {
        p.setVolume(v)
      }
    }
  }

  /** 画面比例：fill 裁切铺满，其余按保持比例/自适应渲染 */
  setScaleType(mode: string): void {
    const p = this.player
    if (p === null) {
      return
    }
    try {
      p.videoScaleType = mode === 'fill'
        ? media.VideoScaleType.VIDEO_SCALE_TYPE_FIT_CROP
        : media.VideoScaleType.VIDEO_SCALE_TYPE_FIT
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'setScaleType failed: %{public}s', (e as Error).message)
    }
  }

  /** 释放全部资源；页面 aboutToDisappear 必须调用 */
  release(): void {
    const p = this.player
    this.player = null
    this.surfaceId = ''
    this.url = ''
    this.stateWaiters.length = 0
    this.tickListeners.length = 0
    this.tick = INITIAL_PLAYER_TICK
    if (p !== null) {
      try {
        p.release()
      } catch (e) {
        hilog.warn(DOMAIN, TAG, 'release failed: %{public}s', (e as Error).message)
      }
    }
  }

  private bindEvents(p: media.AVPlayer): void {
    p.on('stateChange', (state: string, reason: media.StateChangeReason) => {
      hilog.info(DOMAIN, TAG, 'state %{public}s reason %{public}d', state, reason)
      for (let i = this.stateWaiters.length - 1; i >= 0; i--) {
        if (this.stateWaiters[i].state === state) {
          const w = this.stateWaiters[i]
          this.stateWaiters.splice(i, 1)
          w.resolve()
        }
      }
      switch (state) {
        case 'prepared':
          this.listener('prepared', '')
          break
        case 'playing':
          this.listener('playing', '')
          this.sampleTick()
          break
        case 'paused':
          this.sampleTick()
          this.listener('paused', '')
          break
        case 'completed':
          this.sampleTick()
          this.listener('completed', '')
          break
        default:
          break
      }
    })
    p.on('error', (err: BusinessError) => {
      this.listener('error', err.message)
    })
    p.on('timeUpdate', () => {
      this.sampleTick()
    })
    // 缓冲：开始缓存为 true，结束为 false
    p.on('bufferingUpdate', (infoType: media.BufferingInfoType, value: number) => {
      this.onBuffering(infoType === media.BufferingInfoType.BUFFERING_START)
    })
  }

  /** 缓冲状态变化；由 PlayerController 覆盖为接入"缓冲互等"策略的入口 */
  private onBuffering(buffering: boolean): void {
    const fn = this.bufferingListener
    if (fn !== null) {
      fn(buffering)
    }
  }

  private bufferingListener: ((buffering: boolean) => void) | null = null

  setBufferingListener(fn: (buffering: boolean) => void): void {
    this.bufferingListener = fn
  }

  private async reset(): Promise<void> {
    const p = this.player
    if (p === null) {
      return
    }
    if (p.state === 'playing' || p.state === 'paused' || p.state === 'prepared' || p.state === 'completed') {
      await p.reset()
    }
  }

  /** 采样当前进度并通知高频状态监听者（字幕由 PlayerController 在此基础上叠加） */
  sampleTick(): void {
    const p = this.player
    if (p === null) {
      return
    }
    this.tick = { positionMs: p.currentTime, subtitle: this.tick.subtitle }
    for (const fn of this.tickListeners) {
      fn(this.tick)
    }
  }
}
