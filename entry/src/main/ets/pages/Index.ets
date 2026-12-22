import { window } from '@kit.ArkUI'
import { hilog } from '@kit.PerformanceAnalysisKit'
import {
  decodeSyncInvite, syncMediaToJson, type RemoteSyncEvent, type SyncMedia,
} from 'starbase-core'
import { AppShell } from '../components/AppShell'
import { PreferenceStore } from '../platform/PreferenceStore'
import { posterCache } from '../platform/PosterCache'
import { readClipboardText, readWindowMetrics, type WindowMetrics } from '../platform/SystemBridge'
import { appCache } from '../store/CacheStore'
import { appDiscover } from '../store/DiscoverStore'
import { appFavorites } from '../store/FavoritesStore'
import { appHistory } from '../store/HistoryStore'
import { appLive } from '../store/LiveStore'
import { appPan } from '../store/PanStore'
import { openMediaFromSync } from '../store/PlaybackActions'
import { appPlayer } from '../store/PlayerController'
import { appQuarkAuth } from '../store/QuarkAuthStore'
import { appQuarkDrive } from '../store/QuarkDriveStore'
import { appSettings } from '../store/SettingsStore'
import { appSync } from '../store/SyncStore'
import { ThemeStore, appTheme } from '../store/ThemeStore'
import { UiState, appUi, type AppTab } from '../store/UiState'
import { DrivePage } from './DrivePage'
import { HomePage } from './HomePage'
import { LivePage } from './LivePage'
import { MinePage } from './MinePage'

const DOMAIN = 0x0006
const TAG = 'StarbaseIndex'
const PREFS_NAME = 'starbase'

/**
 * 应用入口页：初始化各状态仓库（只读本地，不发请求）、维护窗口断点，在外壳里切换四个主标签。
 * 同时承接一起看远端媒体自动拉片与剪贴板邀请口令确认。
 */
@Entry
@ComponentV2
struct Index {
  @Local ui: UiState = appUi()
  @Local ready: boolean = false
  @Local theme: ThemeStore = appTheme()
  @Local inviteVisible: boolean = false
  @Local inviteName: string = ''
  @Local inviteText: string = ''
  @Local notice: string = ''
  private mainWindow: window.Window | null = null
  private initialized: boolean = false
  private pageVisible: boolean = false
  private clipboardSeen: string = ''
  private lastAutoMedia: string = ''
  private syncListener: ((e: RemoteSyncEvent) => void) | null = null

  aboutToAppear(): void {
    if (this.initialized) {
      return
    }
    this.initialized = true
    this.pageVisible = true
    this.bootstrap()
  }

  onPageShow(): void {
    this.pageVisible = true
    if (this.ready) {
      this.checkClipboardInvite()
      this.checkPeerWatching()
    }
  }

  onPageHide(): void {
    this.pageVisible = false
  }

  aboutToDisappear(): void {
    this.pageVisible = false
    if (this.syncListener !== null) {
      appSync().offRemoteEvent(this.syncListener)
      this.syncListener = null
    }
    appQuarkAuth().destroy()
    appPlayer().release()
    appDiscover().destroy()
    appLive().destroy()
    appPan().destroy()
    appSync().destroy()
    appHistory().flush()
    if (this.mainWindow !== null) {
      this.mainWindow.off('windowSizeChange')
      this.mainWindow = null
    }
  }

  /** 启动流程：取上下文与主窗口 → 开偏好存储 → 初始化各仓库（全部只读本地） */
  private async bootstrap(): Promise<void> {
    const ctx = this.getUIContext().getHostContext()
    if (ctx === undefined) {
      hilog.error(DOMAIN, TAG, 'host context missing')
      return
    }
    try {
      const main = await window.getLastWindow(ctx)
      this.mainWindow = main
      this.applyMetrics(readWindowMetrics(main))
      main.on('windowSizeChange', () => {
        if (this.mainWindow !== null) {
          this.applyMetrics(readWindowMetrics(this.mainWindow))
        }
      })
      const prefs = await PreferenceStore.open(ctx, PREFS_NAME)
      appTheme().init(ctx, main)
      await appSettings().init(prefs)
      appTheme().setMode(appSettings().themeMode)
      await appHistory().init(prefs)
      await appFavorites().init(prefs)
      await appQuarkAuth().init(prefs)
      await appQuarkDrive().init(prefs)
      posterCache().init(ctx)
      await appCache().init(prefs)
      appSync().init(prefs)
      appPlayer().setBufferGate(appSettings().syncBufferGate)
      this.syncListener = (e: RemoteSyncEvent): void => {
        this.onSyncRemote(e)
      }
      appSync().onRemoteEvent(this.syncListener)
      appSync().bindPlayer(appPlayer())
      appDiscover().init(prefs)
      appPan().init(prefs)
      appLive().init()
      appLive().setSource(appSettings().liveSourceUrl)
      this.ready = true
      if (this.pageVisible) {
        this.checkClipboardInvite()
        this.checkPeerWatching()
      }
    } catch (e) {
      hilog.error(DOMAIN, TAG, 'bootstrap failed: %{public}s', (e as Error).message)
    }
  }

  private applyMetrics(m: WindowMetrics): void {
    this.ui.widthVp = m.widthVp
    this.ui.heightVp = m.heightVp
    this.ui.landscape = m.landscape
    this.ui.statusBarHeightVp = m.statusBarHeightVp
    this.ui.navBarHeightVp = m.navBarHeightVp
  }

  /** 剪贴板里出现一起看口令时弹一次确认，不静默绑定 */
  private async checkClipboardInvite(): Promise<void> {
    if (!this.ready || !this.pageVisible) {
      return
    }
    const raw = await readClipboardText()
    const text = raw.trim()
    if (text.length === 0 || text === this.clipboardSeen) {
      return
    }
    const invite = decodeSyncInvite(text)
    if (invite === null) {
      return
    }
    this.clipboardSeen = text
    const s = appSync().state
    if (s.bound && s.roomId.length > 0 && s.roomId === invite.roomId) {
      return
    }
    this.inviteText = text
    this.inviteName = invite.inviterName.length > 0 ? invite.inviterName : '对方'
    this.inviteVisible = true
  }

  private async acceptInvite(): Promise<void> {
    if (this.inviteText.length === 0) {
      return
    }
    const current = appSettings().nickname.trim()
    const nick = current.length > 0 ? current : '鸿蒙用户'
    if (current.length === 0) {
      await appSettings().setNickname(nick)
    }
    const ok = appSync().bind(this.inviteText, nick)
    this.inviteVisible = false
    this.inviteText = ''
    this.notice = ok ? '已识别邀请口令，正在连接房间…' : '邀请口令无法识别'
  }

  /** 进房首包/回到前台时，若对端正开着片源则自动拉起对应播放页 */
  private checkPeerWatching(): void {
    if (!this.ready || !this.pageVisible) {
      return
    }
    const pw = appSync().state.peerWatching
    if (pw === null || pw.media === null) {
      return
    }
    this.tryAutoOpen(pw.media)
  }

  private onSyncRemote(e: RemoteSyncEvent): void {
    if (!this.ready || !this.pageVisible) {
      return
    }
    let media: SyncMedia | null = null
    if (e.kind === 'peer_watching') {
      media = e.media
    } else if (e.kind === 'state') {
      media = e.media
    } else if (e.kind === 'snapshot') {
      media = e.snapshot.media
    } else if (e.kind === 'sync_tick') {
      media = e.media
    }
    if (media === null) {
      return
    }
    this.tryAutoOpen(media)
  }

  private tryAutoOpen(media: SyncMedia): void {
    if (media.kind === 'cms_vod') {
      return
    }
    const key = JSON.stringify(syncMediaToJson(media))
    if (key === this.lastAutoMedia) {
      return
    }
    this.lastAutoMedia = key
    openMediaFromSync(this.getUIContext(), media).then((msg: string) => {
      if (msg.length > 0) {
        this.notice = msg
      }
    })
  }

  @Builder
  tabContent() {
    if (this.ui.tab === 'home') {
      HomePage()
    } else if (this.ui.tab === 'live') {
      LivePage()
    } else if (this.ui.tab === 'drive') {
      DrivePage()
    } else {
      MinePage()
    }
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Column()
        .width('100%')
        .height('100%')
        .backgroundColor(this.theme.tokens.bg)
      if (this.ready) {
        AppShell({
          current: this.ui.tab,
          widthVp: this.ui.widthVp,
          statusBarHeightVp: this.ui.statusBarHeightVp,
          navBarHeightVp: this.ui.navBarHeightVp,
          onTab: (tab: AppTab) => {
            this.ui.tab = tab
          },
        }) {
          this.tabContent()
        }
      }
      if (this.notice.length > 0 && !this.inviteVisible) {
        Text(this.notice)
          .fontSize(12)
          .fontColor(this.theme.tokens.textPrimary)
          .padding({ left: 14, right: 14, top: 9, bottom: 9 })
          .borderRadius(18)
          .backgroundColor(this.theme.tokens.surfaceElevated)
          .border({ width: 0.5, color: this.theme.tokens.border })
          .position({ x: 0, y: this.ui.statusBarHeightVp + 56 })
          .onClick(() => {
            this.notice = ''
          })
      }
      if (this.inviteVisible) {
        this.inviteOverlay()
      }
    }
    .width('100%')
    .height('100%')
  }

  @Builder
  inviteOverlay() {
    Stack({ alignContent: Alignment.Center }) {
      Column()
        .width('100%')
        .height('100%')
        .backgroundColor(this.theme.tokens.scrimBottom)
        .onClick(() => {
          this.inviteVisible = false
          this.inviteText = ''
        })
      Column({ space: 12 }) {
        Text('加入一起看')
          .fontSize(18)
          .fontWeight(600)
          .fontColor(this.theme.tokens.textPrimary)
        Text(`${this.inviteName} 发来一起看邀请，绑定后会同步播放进度与片源。`)
          .fontSize(13)
          .lineHeight(20)
          .fontColor(this.theme.tokens.textSecondary)
        Row({ space: 10 }) {
          Text('取消')
            .fontSize(13)
            .fontWeight(500)
            .fontColor(this.theme.tokens.textPrimary)
            .padding({ left: 20, right: 20, top: 10, bottom: 10 })
            .borderRadius(19)
            .border({ width: 0.5, color: this.theme.tokens.borderStrong })
            .onClick(() => {
              this.inviteVisible = false
              this.inviteText = ''
            })
          Text('绑定并加入')
            .fontSize(13)
            .fontWeight(600)
            .fontColor(this.theme.tokens.onAccent)
            .padding({ left: 20, right: 20, top: 10, bottom: 10 })
            .borderRadius(19)
            .backgroundColor(this.theme.tokens.accent)
            .onClick(() => {
              this.acceptInvite()
            })
        }
        .width('100%')
        .justifyContent(FlexAlign.End)
      }
      .width('84%')
      .constraintSize({ maxWidth: 380 })
      .padding(18)
      .borderRadius(16)
      .backgroundColor(this.theme.tokens.surface)
      .border({ width: 0.5, color: this.theme.tokens.border })
      .alignItems(HorizontalAlign.Start)
    }
    .width('100%')
    .height('100%')
  }
}
