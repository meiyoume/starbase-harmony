import { TRACK_CHOICES, isValidSourceUrl, normalizeTrackPref, pageMaxWidth } from 'starbase-core'
import { CinemaTopBar } from '../components/CinemaTopBar'
import { FieldLabel, MonoTextField } from '../components/MonoTextField'
import { Navigator } from '../platform/Navigator'
import { appLive } from '../store/LiveStore'
import { SettingsStore, appSettings } from '../store/SettingsStore'
import { ThemeStore, appTheme } from '../store/ThemeStore'
import { appUi } from '../store/UiState'

const SPEED_CHOICES: number[] = [0.75, 1, 1.25, 1.5, 2]
const ASPECT_CHOICES: string[] = ['fit', 'fill', 'stretch']
const SKIP_CHOICES: number[] = [0, 15, 30, 60, 90]

interface TrackChoice {
  readonly value: string
  readonly label: string
}

/**
 * 播放偏好：默认倍速、画面比例、自动换源、片头片尾跳过、夸克轨道偏好，以及自定义直播源。
 * 所有改动即时写入偏好存储，由设置页与播放页共用。
 */
@Entry
@ComponentV2
export struct PlaybackPrefsPage {
  @Local theme: ThemeStore = appTheme()
  @Local settings: SettingsStore = appSettings()
  @Local liveDraft: string = ''
  @Local liveMsg: string = ''
  private loaded: boolean = false

  aboutToAppear(): void {
    if (!this.loaded) {
      this.loaded = true
      this.liveDraft = this.settings.liveSourceUrl
    }
  }

  private aspectLabel(v: string): string {
    if (v === 'fill') {
      return '铺满'
    }
    if (v === 'stretch') {
      return '拉伸'
    }
    return '适应'
  }

  private saveLiveSource(): void {
    const raw = this.liveDraft.trim()
    if (raw.length === 0) {
      this.clearLiveSource()
      return
    }
    if (!isValidSourceUrl(raw)) {
      this.liveMsg = '地址无效：只支持 http/https 且必须包含主机名'
      return
    }
    this.settings.setLiveSourceUrl(raw)
    appLive().setSource(raw)
    this.liveDraft = raw
    this.liveMsg = '已保存；到直播页点刷新后按新直播源加载'
  }

  private clearLiveSource(): void {
    this.liveDraft = ''
    this.settings.setLiveSourceUrl('')
    appLive().setSource('')
    this.liveMsg = '已恢复内置央视频道'
  }

  build() {
    Column() {
      Column() {
        CinemaTopBar({ title: '播放偏好' }) {
          Text('返回')
            .fontSize(12)
            .fontColor(this.theme.tokens.textSecondary)
            .padding({ left: 10, right: 10, top: 8, bottom: 8 })
            .onClick(() => {
              Navigator.back(this.getUIContext())
            })
        }
        Scroll() {
          Column({ space: 12 }) {
            this.speedCard()
            this.aspectCard()
            this.sourceCard()
            this.skipCard()
            this.trackCard()
            this.liveSourceCard()
            Blank().height(20)
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 4 })
          .alignItems(HorizontalAlign.Start)
        }
        .width('100%')
        .layoutWeight(1)
        .scrollBar(BarState.Off)
      }
      .width('100%')
      .height('100%')
      .constraintSize({ maxWidth: pageMaxWidth('narrow') })
    }
    .width('100%')
    .height('100%')
    .padding({ top: appUi().statusBarHeightVp, bottom: appUi().navBarHeightVp })
    .backgroundColor(this.theme.tokens.bg)
    .alignItems(HorizontalAlign.Center)
  }

  @Builder
  title(text: string) {
    Text(text)
      .fontSize(14)
      .fontWeight(600)
      .fontColor(this.theme.tokens.textPrimary)
  }

  @Builder
  chip(label: string, active: boolean, action: () => void) {
    Text(label)
      .fontSize(12)
      .fontWeight(active ? 600 : 400)
      .fontColor(active ? this.theme.tokens.onAccent : this.theme.tokens.textSecondary)
      .padding({ left: 12, right: 12, top: 8, bottom: 8 })
      .borderRadius(16)
      .backgroundColor(active ? this.theme.tokens.accent : this.theme.tokens.surfaceElevated)
      .border({ width: 0.5, color: this.theme.tokens.border })
      .onClick(() => {
        action()
      })
  }

  @Builder
  speedCard() {
    Column({ space: 8 }) {
      this.title('默认倍速')
      List({ space: 7 }) {
        ForEach(SPEED_CHOICES, (v: number) => {
          ListItem() {
            this.chip(`${v}x`, Math.abs(this.settings.playbackSpeed - v) < 0.001, () => {
              this.settings.setPlaybackSpeed(v)
            })
          }
        }, (v: number): string => v.toString())
      }
      .listDirection(Axis.Horizontal)
      .scrollBar(BarState.Off)
      .height(36)
      .width('100%')
    }
    .width('100%')
    .padding(14)
    .borderRadius(13)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  aspectCard() {
    Column({ space: 8 }) {
      this.title('画面比例')
      Row({ space: 7 }) {
        ForEach(ASPECT_CHOICES, (v: string) => {
          this.chip(this.aspectLabel(v), this.settings.aspectMode === v, () => {
            this.settings.setAspectMode(v)
          })
        }, (v: string): string => v)
      }
    }
    .width('100%')
    .padding(14)
    .borderRadius(13)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  sourceCard() {
    Row({ space: 8 }) {
      Column({ space: 2 }) {
        this.title('自动换源')
        Text('当前线路失败时尝试同片源其它可用线路')
          .fontSize(11)
          .lineHeight(16)
          .fontColor(this.theme.tokens.textSecondary)
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      Text(this.settings.autoSwitchSource ? '已开启' : '已关闭')
        .fontSize(12)
        .fontWeight(600)
        .fontColor(this.settings.autoSwitchSource ? this.theme.tokens.accent : this.theme.tokens.textSecondary)
        .padding({ left: 12, right: 12, top: 8, bottom: 8 })
        .borderRadius(16)
        .backgroundColor(this.settings.autoSwitchSource ? this.theme.tokens.accentSoft : this.theme.tokens.surfaceElevated)
        .onClick(() => {
          this.settings.setAutoSwitchSource(!this.settings.autoSwitchSource)
        })
    }
    .width('100%')
    .padding(14)
    .borderRadius(13)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  skipCard() {
    Column({ space: 8 }) {
      this.title('片头跳过')
      List({ space: 7 }) {
        ForEach(SKIP_CHOICES, (sec: number) => {
          ListItem() {
            this.chip(sec === 0 ? '关闭' : `${sec}s`, this.settings.introSkipMs === sec * 1000, () => {
              this.settings.setIntroSkipMs(sec * 1000)
            })
          }
        }, (sec: number): string => `i${sec}`)
      }
      .listDirection(Axis.Horizontal)
      .scrollBar(BarState.Off)
      .height(36)
      .width('100%')
      this.title('片尾跳过')
      List({ space: 7 }) {
        ForEach(SKIP_CHOICES, (sec: number) => {
          ListItem() {
            this.chip(sec === 0 ? '关闭' : `${sec}s`, this.settings.outroSkipMs === sec * 1000, () => {
              this.settings.setOutroSkipMs(sec * 1000)
            })
          }
        }, (sec: number): string => `o${sec}`)
      }
      .listDirection(Axis.Horizontal)
      .scrollBar(BarState.Off)
      .height(36)
      .width('100%')
    }
    .width('100%')
    .padding(14)
    .borderRadius(13)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  trackCard() {
    Column({ space: 8 }) {
      this.title('夸克轨道偏好')
      Text('缺轨时自动回落：选原画无原画退转码，选转码无转码退原画。')
        .fontSize(11)
        .lineHeight(16)
        .fontColor(this.theme.tokens.textSecondary)
      ForEach(TRACK_CHOICES, (c: TrackChoice) => {
        Row({ space: 8 }) {
          Text(c.label)
            .fontSize(12.5)
            .fontColor(this.theme.tokens.textPrimary)
            .layoutWeight(1)
          Text(normalizeTrackPref(this.settings.playerTrackPref) === c.value ? '已选中' : '选择')
            .fontSize(11.5)
            .fontWeight(600)
            .fontColor(normalizeTrackPref(this.settings.playerTrackPref) === c.value
              ? this.theme.tokens.accent : this.theme.tokens.textSecondary)
            .padding({ left: 10, right: 10, top: 6, bottom: 6 })
            .borderRadius(8)
            .backgroundColor(normalizeTrackPref(this.settings.playerTrackPref) === c.value
              ? this.theme.tokens.accentSoft : this.theme.tokens.surfaceElevated)
            .onClick(() => {
              this.settings.setPlayerTrackPref(c.value)
            })
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
      }, (c: TrackChoice): string => c.value)
    }
    .width('100%')
    .padding(14)
    .borderRadius(13)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  liveSourceCard() {
    Column({ space: 8 }) {
      this.title('自定义直播源')
      Text('可选：粘贴 M3U / 直播源地址，留空只使用内置央视 18 套频道。')
        .fontSize(11)
        .lineHeight(16)
        .fontColor(this.theme.tokens.textSecondary)
      Column({ space: 5 }) {
        FieldLabel({ text: '直播源地址' })
        MonoTextField({
          value: this.liveDraft,
          placeholder: 'https://example.com/live.m3u',
          minHeight: 56,
          onChange: (v: string) => {
            this.liveDraft = v
          },
          onSubmit: () => {
            this.saveLiveSource()
          },
        })
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      Row({ space: 8 }) {
        this.chip('保存', true, () => {
          this.saveLiveSource()
        })
        this.chip('恢复内置', false, () => {
          this.clearLiveSource()
        })
      }
      if (this.liveMsg.length > 0) {
        Text(this.liveMsg)
          .fontSize(11.5)
          .fontColor(this.theme.tokens.textSecondary)
      }
    }
    .width('100%')
    .padding(14)
    .borderRadius(13)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(HorizontalAlign.Start)
  }
}
