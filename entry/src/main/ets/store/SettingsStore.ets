import { AppStorageV2 } from '@kit.ArkUI'
import { PreferenceStore } from '../platform/PreferenceStore'

const KEY_THEME = 'theme_mode'
const KEY_PLAYER_PREF = 'player_track_pref'
const KEY_INTRO_SKIP = 'intro_skip_ms'
const KEY_OUTRO_SKIP = 'outro_skip_ms'
const KEY_LIVE_SOURCE = 'live_source_url'
const KEY_SYNC_NICKNAME = 'sync_nickname'
const KEY_PLAYBACK_SPEED = 'playback_speed'
const KEY_ASPECT_MODE = 'aspect_mode'
const KEY_AUTO_SWITCH_SOURCE = 'auto_switch_source'
const KEY_SYNC_BUFFER_GATE = 'sync_buffer_gate'

/** 非敏感设置：主题、默认线路、跳过片头、自定义直播源、一起看昵称、播放偏好 */
@ObservedV2
export class SettingsStore {
  @Trace themeMode: string = 'system'
  @Trace playerTrackPref: string = ''
  @Trace introSkipMs: number = 0
  @Trace outroSkipMs: number = 0
  @Trace liveSourceUrl: string = ''
  @Trace nickname: string = ''
  @Trace playbackSpeed: number = 1
  /** fit 适应 / fill 铺满 / stretch 拉伸 */
  @Trace aspectMode: string = 'fit'
  @Trace autoSwitchSource: boolean = true
  @Trace syncBufferGate: boolean = true

  private store: PreferenceStore | null = null

  async init(store: PreferenceStore): Promise<void> {
    this.store = store
    this.themeMode = store.getString(KEY_THEME, 'system')
    this.playerTrackPref = store.getString(KEY_PLAYER_PREF, '')
    this.introSkipMs = store.getNumber(KEY_INTRO_SKIP, 0)
    this.outroSkipMs = store.getNumber(KEY_OUTRO_SKIP, 0)
    this.liveSourceUrl = store.getString(KEY_LIVE_SOURCE, '')
    this.nickname = store.getString(KEY_SYNC_NICKNAME, '')
    const speed = store.getNumber(KEY_PLAYBACK_SPEED, 1)
    this.playbackSpeed = speed > 0 ? speed : 1
    this.aspectMode = store.getString(KEY_ASPECT_MODE, 'fit')
    this.autoSwitchSource = store.getBool(KEY_AUTO_SWITCH_SOURCE, true)
    this.syncBufferGate = store.getBool(KEY_SYNC_BUFFER_GATE, true)
  }

  async setThemeMode(mode: string): Promise<void> {
    this.themeMode = mode
    if (this.store !== null) {
      await this.store.putString(KEY_THEME, mode)
    }
  }

  async setPlayerTrackPref(pref: string): Promise<void> {
    this.playerTrackPref = pref
    if (this.store !== null) {
      await this.store.putString(KEY_PLAYER_PREF, pref)
    }
  }

  async setIntroSkipMs(ms: number): Promise<void> {
    this.introSkipMs = Math.max(0, Math.trunc(ms))
    if (this.store !== null) {
      await this.store.putNumber(KEY_INTRO_SKIP, this.introSkipMs)
    }
  }

  async setOutroSkipMs(ms: number): Promise<void> {
    this.outroSkipMs = Math.max(0, Math.trunc(ms))
    if (this.store !== null) {
      await this.store.putNumber(KEY_OUTRO_SKIP, this.outroSkipMs)
    }
  }

  async setLiveSourceUrl(url: string): Promise<void> {
    this.liveSourceUrl = url
    if (this.store !== null) {
      await this.store.putString(KEY_LIVE_SOURCE, url)
    }
  }

  async setNickname(name: string): Promise<void> {
    this.nickname = name
    if (this.store !== null) {
      await this.store.putString(KEY_SYNC_NICKNAME, name)
    }
  }

  async setPlaybackSpeed(speed: number): Promise<void> {
    const v = speed > 0 ? speed : 1
    this.playbackSpeed = v
    if (this.store !== null) {
      await this.store.putNumber(KEY_PLAYBACK_SPEED, v)
    }
  }

  async setAspectMode(mode: string): Promise<void> {
    const v = mode === 'fill' || mode === 'stretch' ? mode : 'fit'
    this.aspectMode = v
    if (this.store !== null) {
      await this.store.putString(KEY_ASPECT_MODE, v)
    }
  }

  async setAutoSwitchSource(on: boolean): Promise<void> {
    this.autoSwitchSource = on
    if (this.store !== null) {
      await this.store.putBool(KEY_AUTO_SWITCH_SOURCE, on)
    }
  }

  async setSyncBufferGate(on: boolean): Promise<void> {
    this.syncBufferGate = on
    if (this.store !== null) {
      await this.store.putBool(KEY_SYNC_BUFFER_GATE, on)
    }
  }
}

/** 取全局设置（唯一真相来源；AppStorageV2.connect 幂等） */
export function appSettings(): SettingsStore {
  const v: SettingsStore | undefined = AppStorageV2.connect(SettingsStore, 'settings', () => new SettingsStore())
  return v === undefined ? new SettingsStore() : v
}
