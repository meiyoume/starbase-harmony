import { fileIo as fs } from '@kit.CoreFileKit'
import { window } from '@kit.ArkUI'
import { hilog } from '@kit.PerformanceAnalysisKit'
import {
  DRAG_THRESHOLD_VP, MIN_BRIGHTNESS, applyVertical, episodeGridLabel, formatDelta,
  isInsideSafeArea, isSameSyncMedia, liveChannelById, liveStep, parseQuarkShare, parseSubtitleText, previewDelta,
  seekDelta, shouldSkipIntro, shouldSkipOutro, SubtitleTrack, watchedPercent,
  type LiveChannel, type PlayTrack, type RemoteSyncEvent, type SyncMedia,
  BackAction, afterExitFullscreen, afterFullscreenClick, gestureSpanVp, initialFullscreen,
  onPlayerBack, shouldApply, shouldHoldFullscreen, toIntValue,
} from 'starbase-core'
import { CctvWebPlayer } from '../components/CctvWebPlayer'
import { PlayerProgressBar } from '../components/PlayerProgressBar'
import { PlayerSubtitleLayer } from '../components/PlayerSubtitleLayer'
import { PlayerTimeLabel } from '../components/PlayerTimeLabel'
import { HarmonyHttpTransport } from '../platform/HarmonyHttpTransport'
import { Navigator } from '../platform/Navigator'
import {
  clearIntervalHandle, clearTimerHandle, setIntervalHandle, setTimerHandle,
} from '../platform/PlatformTimer'
import {
  decodePlayPayload, encodePlayPayload, payloadFromParams, type EpisodeOption, type PlayPayload,
} from '../platform/PlayRoute'
import { setOrientation, setWindowBrightness } from '../platform/SystemBridge'
import { appCache } from '../store/CacheStore'
import { appHistory, type HistoryRow } from '../store/HistoryStore'
import { appLive } from '../store/LiveStore'
import {
  buildDriveEpisodePayload, buildLivePayload, buildShareEntryPayload, mediaFromJson, mediaJsonOf,
  openMediaFromSync, type PreparedPayload,
} from '../store/PlaybackActions'
import { PlayerController, appPlayer } from '../store/PlayerController'
import { appQuarkAuth } from '../store/QuarkAuthStore'
import { appQuarkDrive } from '../store/QuarkDriveStore'
import { SettingsStore, appSettings } from '../store/SettingsStore'
import { SyncStore, appSync } from '../store/SyncStore'
import { ThemeStore, appTheme } from '../store/ThemeStore'
import { UiState, appUi } from '../store/UiState'

const DOMAIN = 0x000E
const TAG = 'StarbasePlayerPage'
const SPEEDS: number[] = [0.5, 0.75, 1, 1.25, 1.5, 2]
const INTRO_CHOICES: number[] = [0, 15, 30, 60, 90]
const OUTRO_CHOICES: number[] = [0, 15, 30, 60, 90]

interface PlayerEpisodeView {
  readonly index: number
  readonly fid: string
  readonly fileName: string
}

/**
 * 播放页：竖屏小窗 + 横屏/直播全屏双态，AVPlayer 引擎永不重建。
 * 高频状态拆到 PlayerProgressBar / PlayerTimeLabel / PlayerSubtitleLayer，
 * 控件 3.5 秒自动隐藏；手势力学、返回分层、纠偏都走 core 纯逻辑。
 */
@Entry
@ComponentV2
export struct PlayerPage {
  @Local theme: ThemeStore = appTheme()
  @Local ui: UiState = appUi()
  @Local player: PlayerController = appPlayer()
  @Local settings: SettingsStore = appSettings()
  @Local sync: SyncStore = appSync()
  @Local title: string = ''
  @Local payloadLoaded: boolean = false
  @Local controlsVisible: boolean = true
  @Local locked: boolean = false
  @Local userFullscreen: boolean = false
  @Local drawerOpen: boolean = false
  @Local syncCardOpen: boolean = false
  @Local infoNotice: string = ''
  @Local playerNotice: string = ''
  @Local speedRate: number = 1
  @Local aspectMode: string = 'fit'
  @Local volume: number = 1
  @Local brightnessValue: number = 0.6
  @Local qualityTracks: PlayTrack[] = []
  @Local qualityName: string = ''
  @Local qualityBusy: boolean = false
  @Local subtitleTrack: SubtitleTrack | null = null
  @Local subtitleOffsetMs: number = 0
  @Local subtitleFontSize: number = 18
  @Local subtitleInput: string = ''
  @Local subtitleMsg: string = ''
  @Local gestureLabel: string = ''
  @Local gestureActive: boolean = false
  @Local episodeGrid: boolean = false
  @Local episodeReversed: boolean = false
  @Local episodeFilter: string = ''
  @Local switching: boolean = false
  private xcontroller: XComponentController = new XComponentController()
  @Local payload: PlayPayload | null = null
  private surfaceId: string = ''
  private started: boolean = false
  private disposed: boolean = false
  private mainWindow: window.Window | null = null
  private hideTimer: number = -1
  private tickerTimer: number = -1
  private currentMedia: SyncMedia | null = null
  private syncListener: ((e: RemoteSyncEvent) => void) | null = null
  private introChecked: boolean = false
  private outroTriggered: boolean = false
  private resumeApplied: boolean = false
  private holdingSpeed: boolean = false
  // 手势状态
  private panIgnored: boolean = false
  private panMode: string = ''
  private panLeft: boolean = false
  private panBaseValue: number = 0
  private panLastApplied: number = 0
  private seekOriginMs: number = 0
  private seekTargetMs: number = 0
  private readonly httpTransport: HarmonyHttpTransport = new HarmonyHttpTransport()

  aboutToAppear(): void {
    const params = this.getUIContext().getRouter().getParams()
    this.payload = payloadFromParams(params)
    this.payloadLoaded = true
    if (this.payload !== null) {
      this.title = this.payload.title.length > 0 ? this.payload.title : '正在播放'
      this.currentMedia = mediaFromJson(this.payload.mediaJson)
      this.speedRate = this.settings.playbackSpeed > 0 ? this.settings.playbackSpeed : 1
      this.aspectMode = this.settings.aspectMode
      this.introChecked = this.payload.startMs > 0
      this.player.setSpeed(this.speedRate, !this.payload.joinedFromPeer)
      this.player.setVolume(this.volume)
      this.sync.setPresence('watching')
      this.loadQualityTracks()
    }
    this.userFullscreen = initialFullscreen()
    this.resolveWindow()
    this.syncListener = (e: RemoteSyncEvent): void => {
      this.onRemoteSync(e)
    }
    this.sync.onRemoteEvent(this.syncListener)
    this.pokeControls()
    this.startTicker()
  }

  aboutToDisappear(): void {
    this.disposed = true
    this.sync.setPresence('idle')
    if (this.syncListener !== null) {
      this.sync.offRemoteEvent(this.syncListener)
      this.syncListener = null
    }
    this.persistProgress()
    this.player.release()
    if (this.hideTimer !== -1) {
      clearTimerHandle(this.hideTimer)
      this.hideTimer = -1
    }
    if (this.tickerTimer !== -1) {
      clearIntervalHandle(this.tickerTimer)
      this.tickerTimer = -1
    }
    this.stopTimers()
    this.httpTransport.destroy()
    if (this.mainWindow !== null) {
      setWindowBrightness(this.mainWindow, -1)
      setOrientation(this.mainWindow, false)
      this.mainWindow = null
    }
  }

  onBackPress(): boolean {
    if (this.payload === null) {
      return false
    }
    if (this.locked) {
      return true
    }
    if (this.drawerOpen) {
      this.drawerOpen = false
      return true
    }
    const action = onPlayerBack(this.isFullscreen(), this.locked, false, false)
    if (action === BackAction.IGNORE) {
      return true
    }
    if (action === BackAction.CLOSE_PANEL) {
      this.drawerOpen = false
      return true
    }
    if (action === BackAction.EXIT_FULLSCREEN) {
      if (this.payload.live || this.payload.cctvUrl.length > 0) {
        return false
      }
      if (this.userFullscreen) {
        this.exitFullscreen()
        return true
      }
      return false
    }
    return false
  }

  private stopTimers(): void {
    if (this.hideTimer !== -1) {
      clearTimerHandle(this.hideTimer)
      this.hideTimer = -1
    }
    if (this.tickerTimer !== -1) {
      clearIntervalHandle(this.tickerTimer)
      this.tickerTimer = -1
    }
  }

  private async resolveWindow(): Promise<void> {
    try {
      const ctx = this.getUIContext().getHostContext()
      if (ctx !== undefined) {
        this.mainWindow = await window.getLastWindow(ctx)
      }
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'resolveWindow failed: %{public}s', (e as Error).message)
    }
  }

  private startTicker(): void {
    this.tickerTimer = setIntervalHandle(() => {
      this.onTicker()
    }, 1000)
  }

  private pokeControls(): void {
    this.controlsVisible = true
    if (this.hideTimer !== -1) {
      clearTimerHandle(this.hideTimer)
    }
    this.hideTimer = setTimerHandle(() => {
      this.hideTimer = -1
      if (!this.disposed && !this.drawerOpen && !this.locked) {
        this.controlsVisible = false
      }
    }, 3500)
  }

  private toggleControls(): void {
    if (this.locked) {
      return
    }
    if (this.controlsVisible) {
      this.controlsVisible = false
      if (this.hideTimer !== -1) {
        clearTimerHandle(this.hideTimer)
        this.hideTimer = -1
      }
    } else {
      this.pokeControls()
    }
  }

  /* ==================== 播放与载荷 ==================== */

  private isFullscreen(): boolean {
    if (this.payload !== null && this.payload.live) {
      return true
    }
    return shouldHoldFullscreen(this.ui.landscape, this.userFullscreen)
  }

  private stageHeightVp(): number {
    if (this.isFullscreen()) {
      return this.ui.heightVp
    }
    return Math.max(180, Math.min(300, this.ui.widthVp * 9 / 16))
  }

  private onSurfaceReady(): void {
    if (this.disposed || this.payload === null) {
      return
    }
    const sid = this.xcontroller.getXComponentSurfaceId()
    if (sid.length === 0) {
      return
    }
    this.surfaceId = sid
    if (this.payload.cctvUrl.length > 0) {
      return
    }
    this.player.attachSurface(this.surfaceId)
    this.startPlayback()
  }

  private waitingJoinedStart(p: PlayPayload): boolean {
    if (!p.joinedFromPeer) {
      return false
    }
    const st = this.sync.state
    return st.lateJoining || st.barrierId.length > 0 || this.player.barrierWaiting
  }

  private async startPlayback(): Promise<void> {
    const p = this.payload
    if (p === null || this.started || this.disposed) {
      return
    }
    if (p.cctvUrl.length > 0) {
      return
    }
    this.started = true
    try {
      await this.player.open(p.url, p.headers, this.currentMedia, !p.joinedFromPeer)
      if (this.surfaceId.length === 0 || this.disposed) {
        return
      }
      if (!this.waitingJoinedStart(p)) {
        this.player.play(!p.joinedFromPeer)
      }
      this.applyStartSeek(p, this.player.ui.durationMs)
      this.player.setSpeed(this.speedRate, !p.joinedFromPeer)
      this.player.setScaleType(this.aspectMode)
    } catch (e) {
      this.playerNotice = (e as Error).message
      hilog.warn(DOMAIN, TAG, 'play open failed: %{public}s', this.playerNotice)
    }
  }

  private applyStartSeek(p: PlayPayload, durationMs: number): void {
    if (p.live || p.startMs <= 0) {
      this.resumeApplied = true
      return
    }
    if (durationMs <= 0) {
      this.resumeApplied = false
      return
    }
    const target = Math.min(durationMs - 1000, p.startMs)
    if (target > 0) {
      this.player.seek(target)
    }
    this.resumeApplied = true
  }

  private async applyNewPayload(next: PlayPayload): Promise<void> {
    const p = next
    const sid = this.surfaceId
    this.payload = p
    this.title = p.title.length > 0 ? p.title : '正在播放'
    this.currentMedia = mediaFromJson(p.mediaJson)
    this.introChecked = p.startMs > 0
    this.outroTriggered = false
    this.resumeApplied = false
    this.playerNotice = ''
    if (p.cctvUrl.length > 0) {
      // 央视官方页走 CctvWebPlayer，如旧 AVPlayer 在播先释放
      this.player.release()
      this.started = false
      this.surfaceId = ''
      this.loadQualityTracks()
      return
    }
    if (sid.length === 0) {
      // 从央视页切回原生播放器：等新的 XComponent 就绪后由 onSurfaceReady 启动
      this.started = false
      this.player.setSpeed(this.speedRate, !p.joinedFromPeer)
      this.loadQualityTracks()
      return
    }
    this.player.setSpeed(this.speedRate, !p.joinedFromPeer)
    try {
      await this.player.open(p.url, p.headers, this.currentMedia, !p.joinedFromPeer)
      if (this.disposed) {
        return
      }
      this.surfaceId = sid
      this.player.attachSurface(sid)
      this.started = true
      if (!this.waitingJoinedStart(p)) {
        this.player.play(!p.joinedFromPeer)
      }
      this.applyStartSeek(p, this.player.ui.durationMs)
      this.player.setScaleType(this.aspectMode)
    } catch (e) {
      this.playerNotice = (e as Error).message
    }
    this.loadQualityTracks()
  }

  private episodeCount(): number {
    const p = this.payload
    if (p === null) {
      return 0
    }
    if (p.shareEpisodes.length > 0) {
      return p.shareEpisodes.length
    }
    if (p.driveEpisodes.length > 0) {
      return p.driveEpisodes.length
    }
    return 0
  }

  private episodes(): EpisodeOption[] {
    const p = this.payload
    if (p === null) {
      return []
    }
    return p.shareEpisodes.length > 0 ? p.shareEpisodes : p.driveEpisodes
  }

  private hasNextEpisode(): boolean {
    const p = this.payload
    return p !== null && p.episodeIndex + 1 < this.episodeCount()
  }

  private async switchEpisode(index: number, fromRemote: boolean = false): Promise<void> {
    const base = this.payload
    if (base === null || index < 0 || index === base.episodeIndex || this.switching) {
      return
    }
    if (index >= this.episodeCount()) {
      return
    }
    this.switching = true
    this.playerNotice = '正在切换选集…'
    this.persistProgress()
    let prepared: PreparedPayload
    if (base.shareEpisodes.length > 0 && base.sharePwdId.length > 0) {
      prepared = await buildShareEntryPayload(
        base.sharePwdId, base.sharePasscode, base.title, base.shareEpisodes, index, base.poster,
      )
    } else {
      prepared = await buildDriveEpisodePayload(base, index)
    }
    this.switching = false
    if (prepared.payload === null) {
      this.playerNotice = prepared.error
      return
    }
    prepared.payload.joinedFromPeer = fromRemote
    this.playerNotice = ''
    this.pokeControls()
    await this.applyNewPayload(prepared.payload)
  }

  private async switchLiveStep(delta: number): Promise<void> {
    const p = this.payload
    if (p === null || !p.live || p.channelId.length === 0) {
      return
    }
    const cur = liveChannelById(appLive().catalog, p.channelId)
    if (cur === null) {
      return
    }
    const next: LiveChannel | null = liveStep(appLive().catalog, p.channelId, delta, null)
    if (next === null || next.id === p.channelId) {
      return
    }
    const np = buildLivePayload(next, 0)
    await this.applyNewPayload(np)
    this.playerNotice = `已切到 ${next.name}`
  }

  private persistProgress(): void {
    const p = this.payload
    if (p === null || p.live || p.cctvUrl.length > 0) {
      return
    }
    const pos = this.player.currentPositionMs()
    const dur = this.player.ui.durationMs
    if (pos <= 0) {
      return
    }
    const key = p.historyKey.length > 0 ? p.historyKey : `url:${p.url}`
    const row: HistoryRow = {
      key: key, title: p.title, episodeName: p.episodeName, positionMs: pos, durationMs: dur,
      updatedAt: Date.now(), poster: p.poster, mediaJson: p.mediaJson, payloadJson: encodePlayPayload(p),
    }
    appHistory().record(row)
    appHistory().flush()
    if (p.savedFid.length > 0 && dur > 0 && watchedPercent(pos, dur) >= 95 && appCache().deleteOnFinish) {
      appQuarkDrive().deleteTempFid(p.savedFid)
    }
  }

  private onTicker(): void {
    const p = this.payload
    if (this.disposed || p === null || p.live || p.cctvUrl.length > 0) {
      return
    }
    const dur = this.player.ui.durationMs
    const pos = this.player.currentPositionMs()
    if (dur <= 0 || pos <= 0) {
      return
    }
    if (!this.resumeApplied && p.startMs > 0) {
      this.applyStartSeek(p, dur)
    }
    if (!this.introChecked && p.startMs <= 0 && shouldSkipIntro(pos, this.settings.introSkipMs, false)) {
      this.introChecked = true
      this.player.seek(this.settings.introSkipMs)
      this.playerNotice = '已跳过片头'
      return
    }
    if (!this.outroTriggered && shouldSkipOutro(pos, dur, this.settings.outroSkipMs, this.hasNextEpisode())) {
      this.outroTriggered = true
      this.switchEpisode(p.episodeIndex + 1)
    }
  }

  /* ==================== 清晰度 / 设置 ==================== */

  private currentFid(): string {
    const p = this.payload
    if (p === null) {
      return ''
    }
    return p.savedFid.length > 0 ? p.savedFid : p.driveFid
  }

  private async loadQualityTracks(): Promise<void> {
    const p = this.payload
    if (p === null || p.live) {
      return
    }
    const fid = this.currentFid()
    if (fid.length === 0 || !appQuarkAuth().loggedIn) {
      return
    }
    try {
      const opts = await appQuarkAuth().getClient().resolvePlayOptions(fid, false)
      const list: PlayTrack[] = []
      for (const t of opts.transcodeTracks) {
        const track: PlayTrack = { name: t.name, url: t.url }
        list.push(track)
      }
      if (opts.original !== null) {
        const orig: PlayTrack = { name: opts.original.name, url: opts.original.url }
        list.push(orig)
      }
      const dedup: PlayTrack[] = []
      for (const t of list) {
        let seen = false
        for (const d of dedup) {
          if (d.url === t.url) {
            seen = true
            break
          }
        }
        if (!seen) {
          dedup.push(t)
        }
      }
      this.qualityTracks = dedup
      for (const t of dedup) {
        if (t.url === p.url) {
          this.qualityName = t.name
          break
        }
      }
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'load quality failed: %{public}s', (e as Error).message)
    }
  }

  private async switchQuality(track: PlayTrack): Promise<void> {
    const p = this.payload
    if (p === null || this.qualityBusy || track.url === p.url) {
      return
    }
    this.qualityBusy = true
    const pos = this.player.currentPositionMs()
    this.playerNotice = `正在切换到 ${track.name}…`
    try {
      await this.player.open(track.url, p.headers, this.currentMedia, false)
      if (this.surfaceId.length > 0) {
        this.player.attachSurface(this.surfaceId)
      }
      this.player.play()
      if (pos > 0) {
        this.player.seek(pos)
      }
      p.url = track.url
      this.qualityName = track.name
      this.playerNotice = ''
    } catch (e) {
      this.playerNotice = (e as Error).message
    }
    this.qualityBusy = false
    this.pokeControls()
  }

  private setSpeedRate(rate: number): void {
    const v = rate > 0 ? rate : 1
    this.speedRate = v
    this.player.setSpeed(v)
    this.settings.setPlaybackSpeed(v)
    this.pokeControls()
  }

  private cycleSpeed(): void {
    let idx = 0
    for (let i = 0; i < SPEEDS.length; i++) {
      if (SPEEDS[i] === this.speedRate) {
        idx = i
        break
      }
    }
    this.setSpeedRate(SPEEDS[(idx + 1) % SPEEDS.length])
  }

  private setAspect(mode: string): void {
    const v = mode === 'fill' || mode === 'stretch' ? mode : 'fit'
    this.aspectMode = v
    this.player.setScaleType(v)
    this.settings.setAspectMode(v)
    this.pokeControls()
  }

  private setIntroSkip(seconds: number): void {
    const ms = seconds * 1000
    this.settings.setIntroSkipMs(ms)
    this.introChecked = ms <= 0 ? true : false
    this.playerNotice = ms > 0 ? `片头跳过 ${seconds}s` : '已关闭片头跳过'
  }

  private setOutroSkip(seconds: number): void {
    const ms = seconds * 1000
    this.settings.setOutroSkipMs(ms)
    this.outroTriggered = false
    this.playerNotice = ms > 0 ? `片尾提前 ${seconds}s` : '已关闭片尾跳过'
  }

  /* ==================== 外挂字幕 ==================== */

  private async mountSubtitle(): Promise<void> {
    const raw = this.subtitleInput.trim()
    if (raw.length === 0) {
      this.subtitleMsg = '请输入字幕地址、文件路径或粘贴 SRT/ASS 文本'
      return
    }
    let text = raw
    try {
      if (raw.indexOf('http://') === 0 || raw.indexOf('https://') === 0) {
        this.subtitleMsg = '正在下载字幕…'
        const resp = await this.httpTransport.send({
          url: raw, method: 'GET', headers: { 'User-Agent': 'Mozilla/5.0' }, body: '',
        })
        if (resp.status < 200 || resp.status > 299) {
          this.subtitleMsg = `字幕下载失败：HTTP ${resp.status}`
          return
        }
        text = resp.body
      } else if (raw.indexOf('/') === 0 || raw.indexOf('file://') === 0) {
        const path = raw.indexOf('file://') === 0 ? raw.substring(7) : raw
        text = fs.readTextSync(path)
      }
      const cues = parseSubtitleText(text)
      if (cues.length === 0) {
        this.subtitleMsg = '没有解析到可用字幕，请检查格式（SRT / ASS / WebVTT）'
        return
      }
      this.subtitleTrack = new SubtitleTrack(cues)
      this.subtitleOffsetMs = 0
      this.subtitleMsg = `已挂载 ${cues.length} 条字幕`
    } catch (e) {
      this.subtitleMsg = `字幕挂载失败：${(e as Error).message}`
    }
  }

  private unmountSubtitle(): void {
    this.subtitleTrack = null
    this.subtitleOffsetMs = 0
    this.subtitleMsg = '已卸载外挂字幕'
  }

  private shiftSubtitle(deltaMs: number): void {
    const v = Math.max(-10000, Math.min(10000, this.subtitleOffsetMs + deltaMs))
    this.subtitleOffsetMs = v
  }

  private changeSubtitleFont(delta: number): void {
    this.subtitleFontSize = Math.max(12, Math.min(34, this.subtitleFontSize + delta))
  }

  /* ==================== 手势 ==================== */

  private onStageTap(): void {
    if (this.locked) {
      return
    }
    this.toggleControls()
  }

  private onDoubleTap(): void {
    if (this.locked) {
      return
    }
    this.togglePlay()
  }

  private togglePlay(): void {
    if (this.player.ui.playing) {
      this.player.pause()
    } else {
      this.player.play()
    }
    this.pokeControls()
  }

  private startHoldSpeed(): void {
    if (this.locked || this.payload === null || this.payload.live) {
      return
    }
    this.holdingSpeed = true
    this.player.setTemporarySpeed(2)
    this.gestureLabel = '2x 快进中'
  }

  private endHoldSpeed(): void {
    if (!this.holdingSpeed) {
      return
    }
    this.holdingSpeed = false
    this.player.setTemporarySpeed(null)
    this.gestureLabel = ''
  }

  private onPanStart(event: GestureEvent): void {
    this.panIgnored = true
    this.panMode = ''
    if (this.locked || this.payload === null) {
      return
    }
    const width = this.ui.widthVp
    const height = this.stageHeightVp()
    let x = width / 2
    let y = height / 2
    if (event.fingerList.length > 0) {
      x = event.fingerList[0].localX
      y = event.fingerList[0].localY
    }
    if (!isInsideSafeArea(x, y, width, height)) {
      return
    }
    this.panIgnored = false
    this.panLeft = x < width / 2
    if (this.payload.live) {
      this.panMode = 'channel'
    }
  }

  private onPanUpdate(event: GestureEvent): void {
    if (this.panIgnored || this.locked || this.payload === null) {
      return
    }
    if (this.payload.live) {
      if (Math.abs(event.offsetY) >= DRAG_THRESHOLD_VP) {
        this.gestureLabel = event.offsetY < 0 ? '继续上滑切换下一台' : '继续下滑切换上一台'
      }
      return
    }
    if (this.panMode === '') {
      if (Math.abs(event.offsetX) < 6 && Math.abs(event.offsetY) < 6) {
        return
      }
      if (Math.abs(event.offsetX) > Math.abs(event.offsetY)) {
        this.panMode = 'seek'
        this.seekOriginMs = this.player.currentPositionMs()
        this.seekTargetMs = this.seekOriginMs
      } else {
        this.panMode = this.panLeft ? 'brightness' : 'volume'
        this.panBaseValue = this.panLeft ? this.brightnessValue : this.volume
        this.panLastApplied = Math.round(this.panBaseValue * 100)
      }
    }
    if (this.panMode === 'seek') {
      const target = seekDelta(
        this.seekOriginMs, event.offsetX, this.player.ui.durationMs, this.ui.widthVp,
      )
      this.seekTargetMs = target
      const delta = previewDelta(target, this.seekOriginMs)
      this.gestureLabel = Math.abs(event.offsetX) >= DRAG_THRESHOLD_VP ? formatDelta(delta) : ''
      this.gestureActive = true
      return
    }
    const span = gestureSpanVp(this.stageHeightVp())
    if (span <= 0) {
      return
    }
    const minValue = this.panMode === 'brightness' ? MIN_BRIGHTNESS : 0
    const value = applyVertical(this.panBaseValue, event.offsetY, span, 1, minValue)
    if (shouldApply(value * 100, this.panLastApplied)) {
      this.panLastApplied = toIntValue(value * 100)
      if (this.panMode === 'brightness') {
        this.brightnessValue = value
        if (this.mainWindow !== null) {
          setWindowBrightness(this.mainWindow, value)
        }
        this.gestureLabel = `亮度 ${Math.round(value * 100)}%`
      } else {
        this.volume = value
        this.player.setVolume(value)
        this.gestureLabel = `音量 ${Math.round(value * 100)}%`
      }
      this.gestureActive = true
    }
  }

  private onPanEnd(event: GestureEvent): void {
    if (this.panIgnored || this.locked || this.payload === null) {
      this.resetPan()
      return
    }
    if (this.payload.live) {
      if (Math.abs(event.offsetY) >= DRAG_THRESHOLD_VP) {
        this.switchLiveStep(event.offsetY < 0 ? 1 : -1)
      }
      this.resetPan()
      return
    }
    if (this.panMode === 'seek' && Math.abs(event.offsetX) >= DRAG_THRESHOLD_VP) {
      this.player.seek(this.seekTargetMs)
      this.playerNotice = formatDelta(previewDelta(this.seekTargetMs, this.seekOriginMs))
      this.pokeControls()
    }
    this.resetPan()
  }

  private resetPan(): void {
    this.panIgnored = true
    this.panMode = ''
    this.gestureLabel = ''
    this.gestureActive = false
  }

  /* ==================== 全屏 / 返回 / 一起看 ==================== */

  private async toggleFullscreen(): Promise<void> {
    if (this.isFullscreen()) {
      this.exitFullscreen()
      return
    }
    this.userFullscreen = afterFullscreenClick()
    if (this.mainWindow !== null) {
      await setOrientation(this.mainWindow, true)
    }
    this.pokeControls()
  }

  private exitFullscreen(): void {
    this.userFullscreen = afterExitFullscreen()
    if (this.mainWindow !== null) {
      setOrientation(this.mainWindow, false)
    }
    this.pokeControls()
  }

  private backButton(): void {
    if (this.drawerOpen) {
      this.drawerOpen = false
      return
    }
    const p = this.payload
    if (p !== null && !p.live && p.cctvUrl.length === 0 && this.userFullscreen) {
      this.exitFullscreen()
      return
    }
    Navigator.back(this.getUIContext())
  }

  private onRemoteSync(event: RemoteSyncEvent): void {
    const p = this.payload
    if (this.disposed || p === null) {
      return
    }
    let media: SyncMedia | null = null
    if (event.kind === 'state' && (event.op === 'media_change' || event.op === 'play')) {
      media = event.media
    } else if (event.kind === 'snapshot') {
      media = event.snapshot.media
    } else if (event.kind === 'sync_tick') {
      media = event.media
    }
    if (media === null || isSameSyncMedia(this.currentMedia, media)) {
      return
    }
    if (media.kind === 'live_channel') {
      const ch = liveChannelById(appLive().catalog, media.channelId)
      if (ch !== null) {
        const next = buildLivePayload(ch, 0, true)
        this.applyNewPayload(next)
      }
      return
    }
    if (media.kind === 'quark_share') {
      const parsed = parseQuarkShare(media.shareUrl)
      const pwd = parsed === null ? '' : parsed.pwdId
      if (pwd.length > 0 && pwd === p.sharePwdId && p.shareEpisodes.length > 0) {
        let idx = -1
        for (let i = 0; i < p.shareEpisodes.length; i++) {
          const ep = p.shareEpisodes[i]
          if ((media.sourceShareFid.length > 0 && ep.fid === media.sourceShareFid) || ep.fileName === media.episodeName) {
            idx = i
            break
          }
        }
        if (idx < 0 && media.episodeIndex >= 0 && media.episodeIndex < p.shareEpisodes.length) {
          idx = media.episodeIndex
        }
        if (idx >= 0) {
          this.switchEpisode(idx, true)
          return
        }
      }
      this.soakRemoteMedia(media)
      return
    }
    if (media.kind === 'quark_drive') {
      if (p.driveEpisodes.length > 0) {
        let idx = -1
        for (let i = 0; i < p.driveEpisodes.length; i++) {
          if (p.driveEpisodes[i].fid === media.driveFid) {
            idx = i
            break
          }
        }
        if (idx >= 0) {
          this.switchEpisode(idx, true)
          return
        }
      }
      this.soakRemoteMedia(media)
    }
  }

  private soakRemoteMedia(media: SyncMedia): void {
    this.currentMedia = media
    openMediaFromSync(this.getUIContext(), media).then((msg: string) => {
      if (msg.length > 0 && !this.disposed) {
        this.playerNotice = msg
      }
    })
  }

  private syncStateText(): string {
    const s = this.sync.state
    if (!s.bound) {
      return '未绑定 · 可与电脑/安卓同步观影'
    }
    if (s.connection === 'connected') {
      if (s.peerNickname.length > 0) {
        return `已连接 · 与 ${s.peerNickname} 同步中`
      }
      return '已连接 · 等待对方加入'
    }
    if (s.connection === 'connecting' || s.connection === 'reconnecting') {
      return '正在连接房间…'
    }
    return '已绑定 · 未连接'
  }

  private async openShareDirectory(): Promise<void> {
    const p = this.payload
    if (p === null || p.sharePwdId.length === 0) {
      return
    }
    const extra = p.sharePasscode.length > 0 ? ` 提取码 ${p.sharePasscode}` : ''
    const link = `https://pan.quark.cn/s/${p.sharePwdId}${extra}`
    appUi().tab = 'drive'
    this.infoNotice = '正在打开分享目录…'
    const err = await appQuarkDrive().openShare(link)
    if (err.length > 0) {
      this.infoNotice = err
      return
    }
    Navigator.back(this.getUIContext())
  }

  private openSyncManage(): void {
    Navigator.push(this.getUIContext(), 'pages/SyncManagePage', {})
  }

  private isCurrentQuality(t: PlayTrack): boolean {
    const p = this.payload
    return p !== null && (t.url === p.url || t.name === this.qualityName)
  }

  private visibleEpisodes(): PlayerEpisodeView[] {
    const src = this.episodes()
    const out: PlayerEpisodeView[] = []
    const q = this.episodeFilter.trim().toLowerCase()
    for (let i = 0; i < src.length; i++) {
      const e = src[i]
      if (q.length > 0 && e.fileName.toLowerCase().indexOf(q) < 0) {
        continue
      }
      const v: PlayerEpisodeView = { index: i, fid: e.fid, fileName: e.fileName }
      out.push(v)
    }
    if (this.episodeReversed) {
      out.reverse()
    }
    return out
  }

  /* ==================== UI ==================== */

  build() {
    Stack({ alignContent: Alignment.Center }) {
      if (!this.payloadLoaded) {
        Column()
          .width('100%')
          .height('100%')
          .backgroundColor(this.theme.tokens.bg)
      } else if (this.payload === null) {
        this.missingPayload()
      } else if (this.payload.cctvUrl.length > 0) {
        this.cctvView()
      } else if (this.isFullscreen()) {
        this.stage()
      } else {
        this.portraitLayout()
      }
      if (this.drawerOpen) {
        this.drawerOverlay()
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.theme.tokens.bg)
  }

  @Builder
  missingPayload() {
    Column({ space: 12 }) {
      Text('缺少播放地址')
        .fontSize(15)
        .fontColor(this.theme.tokens.textPrimary)
      Text('返回')
        .fontSize(13)
        .fontColor(this.theme.tokens.accent)
        .padding({ left: 16, right: 16, top: 9, bottom: 9 })
        .borderRadius(18)
        .backgroundColor(this.theme.tokens.accentSoft)
        .onClick(() => {
          Navigator.back(this.getUIContext())
        })
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.Center)
  }

  @Builder
  cctvView() {
    Stack({ alignContent: Alignment.Top }) {
      if (this.payload !== null) {
        CctvWebPlayer({ url: this.payload.cctvUrl, channelName: this.title })
      }
      this.topControls()
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.theme.tokens.bg)
    .gesture(PanGesture({ fingers: 1, distance: 8 })
      .onActionEnd((event: GestureEvent) => {
        if (Math.abs(event.offsetY) >= DRAG_THRESHOLD_VP) {
          this.switchLiveStep(event.offsetY < 0 ? 1 : -1)
        }
      }))
  }

  @Builder
  portraitLayout() {
    Column() {
      Column() {
        this.stage()
      }
      .width('100%')
      .height(this.stageHeightVp())
      Scroll() {
        this.infoContent()
      }
      .width('100%')
      .layoutWeight(1)
      .scrollBar(BarState.Off)
      .align(Alignment.Top)
    }
    .width('100%')
    .height('100%')
  }

  @Builder
  infoContent() {
    Column({ space: 12 }) {
      Column({ space: 4 }) {
        Text(this.title)
          .fontSize(18)
          .fontWeight(700)
          .fontColor(this.theme.tokens.textPrimary)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        if (this.payload !== null) {
          Text(this.episodeSubtitle())
            .fontSize(12)
            .fontColor(this.theme.tokens.textSecondary)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        if (this.infoNotice.length > 0 || this.playerNotice.length > 0) {
          Text(this.infoNotice.length > 0 ? this.infoNotice : this.playerNotice)
            .fontSize(11.5)
            .fontColor(this.theme.tokens.textSecondary)
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      this.quickPills()
      this.syncCard()
      if (this.episodes().length > 0) {
        this.episodeSection()
      }
      if (this.payload !== null && this.payload.sharePwdId.length > 0) {
        Text('浏览分享目录')
          .fontSize(12.5)
          .fontWeight(500)
          .fontColor(this.theme.tokens.accent)
          .padding({ left: 14, right: 14, top: 8, bottom: 8 })
          .borderRadius(18)
          .backgroundColor(this.theme.tokens.accentSoft)
          .onClick(() => {
            this.openShareDirectory()
          })
      }
      Blank().height(20)
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 14 })
    .alignItems(HorizontalAlign.Start)
  }

  private episodeSubtitle(): string {
    const p = this.payload
    if (p === null) {
      return ''
    }
    const parts: string[] = []
    if (p.episodeName.length > 0) {
      parts.push(p.episodeName)
    }
    if (p.live) {
      parts.push('直播')
    } else if (p.episodeIndex >= 0 && this.episodeCount() > 0) {
      parts.push(`第 ${p.episodeIndex + 1} / ${this.episodeCount()} 集`)
    }
    return parts.join(' · ')
  }

  @Builder
  pill(label: string, action: () => void) {
    Text(label)
      .fontSize(11.5)
      .fontWeight(500)
      .fontColor(this.theme.tokens.textPrimary)
      .padding({ left: 11, right: 11, top: 7, bottom: 7 })
      .borderRadius(15)
      .backgroundColor(this.theme.tokens.surface)
      .border({ width: 0.5, color: this.theme.tokens.border })
      .onClick(() => {
        action()
      })
  }

  @Builder
  quickPills() {
    List({ space: 7 }) {
      ListItem() {
        this.pill(this.qualityName.length > 0 ? this.qualityName : '清晰度', () => {
          this.drawerOpen = true
        })
      }
      ListItem() {
        this.pill(`${this.speedRate}x`, () => {
          this.cycleSpeed()
        })
      }
      ListItem() {
        this.pill(this.aspectLabel(), () => {
          this.setAspect(this.aspectMode === 'fit' ? 'fill' : this.aspectMode === 'fill' ? 'stretch' : 'fit')
        })
      }
      ListItem() {
        this.pill(this.subtitleTrack === null ? '字幕' : '字幕已挂', () => {
          this.drawerOpen = true
        })
      }
      ListItem() {
        this.pill(this.locked ? '已锁定' : '锁定', () => {
          this.locked = true
          this.controlsVisible = false
        })
      }
    }
    .listDirection(Axis.Horizontal)
    .scrollBar(BarState.Off)
    .height(36)
    .width('100%')
  }

  private aspectLabel(): string {
    if (this.aspectMode === 'fill') {
      return '画面铺满'
    }
    if (this.aspectMode === 'stretch') {
      return '画面拉伸'
    }
    return '画面适应'
  }

  @Builder
  syncCard() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text('一起看')
          .fontSize(13)
          .fontWeight(600)
          .fontColor(this.theme.tokens.textPrimary)
        Text(this.syncStateText())
          .fontSize(11)
          .fontColor(this.theme.tokens.textSecondary)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        Text(this.syncCardOpen ? '收起' : '展开')
          .fontSize(11)
          .fontColor(this.theme.tokens.textSecondary)
          .padding({ left: 6, right: 6, top: 4, bottom: 4 })
          .onClick(() => {
            this.syncCardOpen = !this.syncCardOpen
          })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      if (this.syncCardOpen) {
        Text(this.syncDetailText())
          .fontSize(11.5)
          .lineHeight(17)
          .fontColor(this.theme.tokens.textSecondary)
        Row({ space: 8 }) {
          Text('一起看管理')
            .fontSize(11.5)
            .fontWeight(500)
            .fontColor(this.theme.tokens.textPrimary)
            .padding({ left: 11, right: 11, top: 6, bottom: 6 })
            .borderRadius(8)
            .border({ width: 0.5, color: this.theme.tokens.borderStrong })
            .onClick(() => {
              this.openSyncManage()
            })
        }
      }
    }
    .width('100%')
    .padding(12)
    .borderRadius(12)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(HorizontalAlign.Start)
  }

  private syncDetailText(): string {
    const s = this.sync.state
    const parts: string[] = []
    if (s.bound) {
      if (s.peerNickname.length > 0) {
        parts.push(`对方：${s.peerNickname}`)
      }
      if (s.barrierId.length > 0) {
        parts.push(`同步等待 ${s.barrierReady}/${s.barrierTotal}`)
      }
      if (this.player.hint.length > 0) {
        parts.push(this.player.hint)
      }
      parts.push('切集与片源会自动同步')
    } else {
      parts.push('绑定房间后，本机播放的分享/网盘/直播会自动同步给对方')
    }
    return parts.join(' · ')
  }

  @Builder
  episodeSection() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text(`选集 · 共 ${this.episodes().length} 集`)
          .fontSize(14)
          .fontWeight(600)
          .fontColor(this.theme.tokens.textPrimary)
          .layoutWeight(1)
        Text(this.episodeReversed ? '倒序' : '正序')
          .fontSize(11)
          .fontColor(this.theme.tokens.textSecondary)
          .padding({ left: 9, right: 9, top: 5, bottom: 5 })
          .borderRadius(7)
          .backgroundColor(this.theme.tokens.surface)
          .border({ width: 0.5, color: this.theme.tokens.border })
          .onClick(() => {
            this.episodeReversed = !this.episodeReversed
          })
        Text(this.episodeGrid ? '列表' : '网格')
          .fontSize(11)
          .fontColor(this.theme.tokens.textSecondary)
          .padding({ left: 9, right: 9, top: 5, bottom: 5 })
          .borderRadius(7)
          .backgroundColor(this.theme.tokens.surface)
          .border({ width: 0.5, color: this.theme.tokens.border })
          .onClick(() => {
            this.episodeGrid = !this.episodeGrid
          })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      TextInput({ text: this.episodeFilter, placeholder: '搜集数 / 集名' })
        .height(34)
        .width('100%')
        .fontSize(12)
        .fontColor(this.theme.tokens.textPrimary)
        .placeholderFont({ size: 11.5 })
        .placeholderColor(this.theme.tokens.textSecondary)
        .backgroundColor(this.theme.tokens.surface)
        .border({ width: 0.5, color: this.theme.tokens.border })
        .borderRadius(9)
        .padding({ left: 10, right: 10 })
        .onChange((v: string) => {
          this.episodeFilter = v
        })
      if (this.episodeGrid) {
        List({ space: 6 }) {
          Repeat<PlayerEpisodeView>(this.visibleEpisodes())
            .each((ri: RepeatItem<PlayerEpisodeView>) => {
              ListItem() {
                this.episodeGridCell(ri.item)
              }
            })
            .key((e: PlayerEpisodeView): string => e.fid)
            .virtualScroll({ totalCount: this.visibleEpisodes().length })
        }
        .lanes(4)
        .width('100%')
        .height(190)
        .scrollBar(BarState.Off)
      } else {
        List({ space: 6 }) {
          Repeat<PlayerEpisodeView>(this.visibleEpisodes())
            .each((ri: RepeatItem<PlayerEpisodeView>) => {
              ListItem() {
                this.episodeListRow(ri.item)
              }
            })
            .key((e: PlayerEpisodeView): string => e.fid)
            .virtualScroll({ totalCount: this.visibleEpisodes().length })
        }
        .width('100%')
        .height(210)
        .scrollBar(BarState.Off)
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  episodeGridCell(e: PlayerEpisodeView) {
    Text(episodeGridLabel(e.fileName, e.index))
      .fontSize(12)
      .fontWeight(600)
      .fontFeature('"tnum" on')
      .fontColor(this.isCurrentEpisode(e) ? this.theme.tokens.onAccent : this.theme.tokens.textPrimary)
      .maxLines(1)
      .textOverflow({ overflow: TextOverflow.Ellipsis })
      .height(42)
      .width('100%')
      .textAlign(TextAlign.Center)
      .borderRadius(9)
      .backgroundColor(this.isCurrentEpisode(e) ? this.theme.tokens.accent : this.theme.tokens.surface)
      .border({ width: 0.5, color: this.theme.tokens.border })
      .onClick(() => {
        this.switchEpisode(e.index)
      })
  }

  private isCurrentEpisode(e: PlayerEpisodeView): boolean {
    const p = this.payload
    return p !== null && p.episodeIndex === e.index
  }

  @Builder
  episodeListRow(e: PlayerEpisodeView) {
    Row({ space: 8 }) {
      Text(`${e.index + 1}`)
        .fontSize(11.5)
        .fontFeature('"tnum" on')
        .fontColor(this.isCurrentEpisode(e) ? this.theme.tokens.accent : this.theme.tokens.textSecondary)
        .width(30)
      Text(e.fileName)
        .fontSize(12.5)
        .fontWeight(this.isCurrentEpisode(e) ? 600 : 400)
        .fontColor(this.theme.tokens.textPrimary)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
    }
    .width('100%')
    .padding({ left: 10, right: 10, top: 10, bottom: 10 })
    .borderRadius(9)
    .backgroundColor(this.isCurrentEpisode(e) ? this.theme.tokens.accentSoft : this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(VerticalAlign.Center)
    .onClick(() => {
      this.switchEpisode(e.index)
    })
  }

  @Builder
  stage() {
    Stack({ alignContent: Alignment.Center }) {
      if (this.payload !== null && this.payload.cctvUrl.length > 0) {
        CctvWebPlayer({ url: this.payload.cctvUrl, channelName: this.title })
      } else {
        XComponent({ id: 'player_stage', type: XComponentType.SURFACE, controller: this.xcontroller })
          .width('100%')
          .height('100%')
          .onLoad(() => {
            this.onSurfaceReady()
          })
          .onDestroy(() => {
            this.surfaceId = ''
          })
      }
      if (this.subtitleTrack !== null && (this.payload === null || this.payload.cctvUrl.length === 0)) {
        Column() {
          PlayerSubtitleLayer({
            player: this.player,
            track: this.subtitleTrack,
            offsetMs: this.subtitleOffsetMs,
            fontSize: this.subtitleFontSize,
          })
        }
        .width('100%')
        .height('100%')
        .justifyContent(FlexAlign.End)
        .hitTestBehavior(HitTestMode.None)
      }
      if (this.payload !== null && !this.payload.live && this.player.ui.error.length > 0) {
        Text(this.player.ui.error)
          .fontSize(12)
          .fontColor(this.theme.tokens.error)
          .padding({ left: 14, right: 14, top: 8, bottom: 8 })
          .borderRadius(8)
          .backgroundColor(this.theme.tokens.errorContainer)
      } else if (this.playerNotice.length > 0 && !this.controlsVisible) {
        Text(this.playerNotice)
          .fontSize(11.5)
          .fontColor(this.theme.tokens.textSecondary)
          .padding({ left: 12, right: 12, top: 6, bottom: 6 })
          .borderRadius(8)
          .backgroundColor(this.theme.tokens.scrimBottom)
      }
      if (this.locked) {
        Text('已锁定 · 点按解锁')
          .fontSize(11.5)
          .fontColor(this.theme.tokens.textPrimary)
          .padding({ left: 12, right: 12, top: 7, bottom: 7 })
          .borderRadius(14)
          .backgroundColor(this.theme.tokens.scrimBottom)
          .onClick(() => {
            this.locked = false
            this.pokeControls()
          })
      } else if (this.controlsVisible) {
        Column() {
          this.topControls()
          Blank()
          this.bottomControls()
        }
        .width('100%')
        .height('100%')
      }
      if (this.gestureLabel.length > 0) {
        Text(this.gestureLabel)
          .fontSize(16)
          .fontWeight(600)
          .fontColor(this.theme.tokens.textPrimary)
          .padding({ left: 16, right: 16, top: 10, bottom: 10 })
          .borderRadius(12)
          .backgroundColor(this.theme.tokens.scrimBottom)
          .hitTestBehavior(HitTestMode.None)
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.theme.tokens.bg)
    .gesture(GestureGroup(
      GestureMode.Exclusive,
      TapGesture({ count: 1 })
        .onAction(() => {
          this.onStageTap()
        }),
      TapGesture({ count: 2 })
        .onAction(() => {
          this.onDoubleTap()
        }),
      LongPressGesture({ fingers: 1, duration: 450 })
        .onAction(() => {
          this.startHoldSpeed()
        })
        .onActionEnd(() => {
          this.endHoldSpeed()
        })
        .onActionCancel(() => {
          this.endHoldSpeed()
        }),
      PanGesture({ fingers: 1, distance: 5 })
        .onActionStart((event: GestureEvent) => {
          this.onPanStart(event)
        })
        .onActionUpdate((event: GestureEvent) => {
          this.onPanUpdate(event)
        })
        .onActionEnd((event: GestureEvent) => {
          this.onPanEnd(event)
        })
        .onActionCancel(() => {
          this.resetPan()
        }),
    ))
  }

  @Builder
  topControls() {
    Row({ space: 8 }) {
      Text('返回')
        .fontSize(12)
        .fontColor(this.theme.tokens.textPrimary)
        .padding({ left: 11, right: 11, top: 7, bottom: 7 })
        .borderRadius(15)
        .backgroundColor(this.theme.tokens.scrimBottom)
        .onClick(() => {
          this.backButton()
        })
      Text(this.title)
        .fontSize(13)
        .fontWeight(600)
        .fontColor(this.theme.tokens.textPrimary)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
      if (this.payload !== null && !this.payload.live) {
        Text(this.isFullscreen() ? '退出全屏' : '全屏')
          .fontSize(11.5)
          .fontColor(this.theme.tokens.textPrimary)
          .padding({ left: 10, right: 10, top: 7, bottom: 7 })
          .borderRadius(15)
          .backgroundColor(this.theme.tokens.scrimBottom)
          .onClick(() => {
            this.toggleFullscreen()
          })
      }
      Text(this.locked ? '解锁' : '锁定')
        .fontSize(11.5)
        .fontColor(this.theme.tokens.textPrimary)
        .padding({ left: 10, right: 10, top: 7, bottom: 7 })
        .borderRadius(15)
        .backgroundColor(this.theme.tokens.scrimBottom)
        .onClick(() => {
          this.locked = !this.locked
          if (this.locked) {
            this.controlsVisible = false
          } else {
            this.pokeControls()
          }
        })
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: this.ui.statusBarHeightVp + 8 })
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  bottomControls() {
    Column({ space: 6 }) {
      if (this.gestureActive) {
        Text(this.gestureLabel)
          .fontSize(12)
          .fontColor(this.theme.tokens.textSecondary)
      }
      Row({ space: 10 }) {
        Text(this.player.ui.playing ? '暂停' : '播放')
          .fontSize(12.5)
          .fontWeight(600)
          .fontColor(this.theme.tokens.textPrimary)
          .padding({ left: 13, right: 13, top: 7, bottom: 7 })
          .borderRadius(16)
          .backgroundColor(this.theme.tokens.scrimBottom)
          .onClick(() => {
            this.togglePlay()
          })
        PlayerTimeLabel({
          player: this.player,
          durationMs: this.player.ui.durationMs,
          live: this.payload !== null && this.payload.live,
        })
        Blank()
        Text('设置')
          .fontSize(12)
          .fontColor(this.theme.tokens.textPrimary)
          .padding({ left: 11, right: 11, top: 7, bottom: 7 })
          .borderRadius(15)
          .backgroundColor(this.theme.tokens.scrimBottom)
          .onClick(() => {
            this.drawerOpen = true
            this.pokeControls()
          })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      PlayerProgressBar({
        player: this.player,
        durationMs: this.player.ui.durationMs,
        live: this.payload !== null && this.payload.live,
        onSeek: (ms: number) => {
          this.player.seek(ms)
          this.pokeControls()
        },
      })
    }
    .width('100%')
    .padding({ left: 14, right: 14, bottom: 18 + this.ui.navBarHeightVp })
  }

  @Builder
  drawerOverlay() {
    Row() {
      Column()
        .layoutWeight(1)
        .height('100%')
        .backgroundColor(this.theme.tokens.scrimBottom)
        .onClick(() => {
          this.drawerOpen = false
        })
      this.drawerPanel()
    }
    .width('100%')
    .height('100%')
  }

  @Builder
  drawerPanel() {
    Column() {
      Row({ space: 8 }) {
        Text('播放设置')
          .fontSize(15)
          .fontWeight(600)
          .fontColor(this.theme.tokens.textPrimary)
          .layoutWeight(1)
        Text('关闭')
          .fontSize(12)
          .fontColor(this.theme.tokens.textSecondary)
          .padding({ left: 8, right: 8, top: 6, bottom: 6 })
          .onClick(() => {
            this.drawerOpen = false
          })
      }
      .width('100%')
      .padding({ left: 14, right: 14, top: this.ui.statusBarHeightVp + 8, bottom: 6 })
      Scroll() {
        Column({ space: 14 }) {
          this.drawerQuality()
          this.drawerEpisodes()
          this.drawerSpeed()
          this.drawerAspect()
          this.drawerAudioAndSubtitle()
          this.drawerSkips()
          Blank().height(20)
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 4 })
        .alignItems(HorizontalAlign.Start)
      }
      .width('100%')
      .layoutWeight(1)
      .scrollBar(BarState.Off)
    }
    .width(320)
    .height('100%')
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: { left: 0.5 }, color: this.theme.tokens.border })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  drawerHeader(text: string) {
    Text(text)
      .fontSize(12.5)
      .fontWeight(600)
      .fontColor(this.theme.tokens.textPrimary)
  }

  @Builder
  miniChip(label: string, active: boolean, action: () => void) {
    Text(label)
      .fontSize(11.5)
      .fontWeight(active ? 600 : 400)
      .fontColor(active ? this.theme.tokens.onAccent : this.theme.tokens.textSecondary)
      .padding({ left: 10, right: 10, top: 6, bottom: 6 })
      .borderRadius(8)
      .backgroundColor(active ? this.theme.tokens.accent : this.theme.tokens.surfaceElevated)
      .border({ width: 0.5, color: this.theme.tokens.border })
      .onClick(() => {
        action()
      })
  }

  @Builder
  drawerQuality() {
    Column({ space: 6 }) {
      this.drawerHeader('清晰度')
      if (this.payload !== null && this.payload.live) {
        Text('直播流由线路决定')
          .fontSize(11.5)
          .fontColor(this.theme.tokens.textSecondary)
      } else if (this.qualityTracks.length === 0) {
        Text(this.qualityBusy ? '正在切换…' : '当前清晰度已按默认轨道播放')
          .fontSize(11.5)
          .fontColor(this.theme.tokens.textSecondary)
      } else {
        List({ space: 6 }) {
          ForEach(this.qualityTracks, (t: PlayTrack) => {
            ListItem() {
              this.miniChip(t.name, this.isCurrentQuality(t), () => {
                this.switchQuality(t)
              })
            }
          }, (t: PlayTrack): string => t.name + '|' + t.url)
        }
        .listDirection(Axis.Horizontal)
        .scrollBar(BarState.Off)
        .height(32)
        .width('100%')
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  drawerEpisodes() {
    if (this.episodes().length > 0) {
      Column({ space: 6 }) {
        Row({ space: 8 }) {
          this.drawerHeader(`选集（${this.episodes().length}）`)
          Blank()
          Text(this.episodeReversed ? '倒序' : '正序')
            .fontSize(11)
            .fontColor(this.theme.tokens.textSecondary)
            .onClick(() => {
              this.episodeReversed = !this.episodeReversed
            })
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
        List({ space: 4 }) {
          Repeat<PlayerEpisodeView>(this.visibleEpisodes())
            .each((ri: RepeatItem<PlayerEpisodeView>) => {
              ListItem() {
                Text(`${ri.item.index + 1}. ${ri.item.fileName}`)
                  .fontSize(11.5)
                  .fontColor(this.isCurrentEpisode(ri.item) ? this.theme.tokens.accent : this.theme.tokens.textSecondary)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .width('100%')
                  .padding({ left: 8, right: 8, top: 7, bottom: 7 })
                  .borderRadius(7)
                  .backgroundColor(this.isCurrentEpisode(ri.item) ? this.theme.tokens.accentSoft : this.theme.tokens.surfaceElevated)
                  .onClick(() => {
                    this.switchEpisode(ri.item.index)
                  })
              }
            })
            .key((e: PlayerEpisodeView): string => e.fid)
            .virtualScroll({ totalCount: this.visibleEpisodes().length })
        }
        .width('100%')
        .height(150)
        .scrollBar(BarState.Off)
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
    }
  }

  @Builder
  drawerSpeed() {
    Column({ space: 6 }) {
      this.drawerHeader('倍速')
      List({ space: 6 }) {
        ForEach(SPEEDS, (v: number) => {
          ListItem() {
            this.miniChip(`${v}x`, Math.abs(v - this.speedRate) < 0.001, () => {
              this.setSpeedRate(v)
            })
          }
        }, (v: number): string => v.toString())
      }
      .listDirection(Axis.Horizontal)
      .scrollBar(BarState.Off)
      .height(32)
      .width('100%')
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  drawerAspect() {
    Column({ space: 6 }) {
      this.drawerHeader('画面比例')
      Row({ space: 6 }) {
        this.miniChip('适应', this.aspectMode === 'fit', () => {
          this.setAspect('fit')
        })
        this.miniChip('铺满', this.aspectMode === 'fill', () => {
          this.setAspect('fill')
        })
        this.miniChip('拉伸', this.aspectMode === 'stretch', () => {
          this.setAspect('stretch')
        })
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  drawerAudioAndSubtitle() {
    Column({ space: 8 }) {
      this.drawerHeader('音轨')
      Row({ space: 6 }) {
        this.miniChip('默认音轨', true, () => {})
      }
      this.drawerHeader('外挂字幕')
      TextInput({ text: this.subtitleInput, placeholder: '字幕 URL / 本地路径 / 粘贴 SRT·ASS 文本' })
        .height(38)
        .width('100%')
        .fontSize(11.5)
        .fontColor(this.theme.tokens.textPrimary)
        .placeholderFont({ size: 11 })
        .placeholderColor(this.theme.tokens.textSecondary)
        .backgroundColor(this.theme.tokens.surfaceElevated)
        .border({ width: 0.5, color: this.theme.tokens.border })
        .borderRadius(9)
        .padding({ left: 9, right: 9 })
        .onChange((v: string) => {
          this.subtitleInput = v
        })
      Row({ space: 6 }) {
        this.miniChip('挂载字幕', false, () => {
          this.mountSubtitle()
        })
        if (this.subtitleTrack !== null) {
          this.miniChip('卸载', false, () => {
            this.unmountSubtitle()
          })
        }
      }
      if (this.subtitleMsg.length > 0) {
        Text(this.subtitleMsg)
          .fontSize(11)
          .fontColor(this.theme.tokens.textSecondary)
      }
      Row({ space: 6 }) {
        this.miniChip('延迟 -0.5s', false, () => {
          this.shiftSubtitle(-500)
        })
        Text(`${(this.subtitleOffsetMs / 1000).toFixed(1)}s`)
          .fontSize(11)
          .fontFeature('"tnum" on')
          .fontColor(this.theme.tokens.textSecondary)
        this.miniChip('延迟 +0.5s', false, () => {
          this.shiftSubtitle(500)
        })
      }
      .alignItems(VerticalAlign.Center)
      Row({ space: 6 }) {
        this.miniChip('字号 -', false, () => {
          this.changeSubtitleFont(-2)
        })
        Text(`${this.subtitleFontSize}`)
          .fontSize(11)
          .fontFeature('"tnum" on')
          .fontColor(this.theme.tokens.textSecondary)
        this.miniChip('字号 +', false, () => {
          this.changeSubtitleFont(2)
        })
      }
      .alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  drawerSkips() {
    Column({ space: 8 }) {
      this.drawerHeader('跳过片头')
      List({ space: 6 }) {
        ForEach(INTRO_CHOICES, (sec: number) => {
          ListItem() {
            this.miniChip(sec === 0 ? '关闭' : `${sec}s`, this.settings.introSkipMs === sec * 1000, () => {
              this.setIntroSkip(sec)
            })
          }
        }, (sec: number): string => `i${sec}`)
      }
      .listDirection(Axis.Horizontal)
      .scrollBar(BarState.Off)
      .height(32)
      .width('100%')
      this.drawerHeader('跳过片尾')
      List({ space: 6 }) {
        ForEach(OUTRO_CHOICES, (sec: number) => {
          ListItem() {
            this.miniChip(sec === 0 ? '关闭' : `${sec}s`, this.settings.outroSkipMs === sec * 1000, () => {
              this.setOutroSkip(sec)
            })
          }
        }, (sec: number): string => `o${sec}`)
      }
      .listDirection(Axis.Horizontal)
      .scrollBar(BarState.Off)
      .height(32)
      .width('100%')
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }
}
