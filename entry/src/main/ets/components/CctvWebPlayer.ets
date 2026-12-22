import { webview } from '@kit.ArkWeb'
import { hilog } from '@kit.PerformanceAnalysisKit'
import {
  CCTV_DESKTOP_UA, CCTV_ERROR_HINT_MS, CCTV_FINALIZE, CCTV_MOBILE_UA, CCTV_MOBILE_UA_RETRY_MS,
  CCTV_SCRIPT, CCTV_STATUS, cctvHasVideoFromStatusJson,
} from 'starbase-core'
import { clearIntervalHandle, setIntervalHandle } from '../platform/PlatformTimer'
import { ThemeStore, appTheme } from '../store/ThemeStore'

const DOMAIN = 0x000D
const TAG = 'StarbaseCctvWeb'

/**
 * 央视官方直播页播放器（ArkWeb）：黑底护罩先上、钉死 <video>、自动点播放遮罩。
 * 桌面 UA 8 秒拿不到画面自动切移动 UA 重载；18 秒仍无画面给温和提示。
 * 离开页面必须 stopAllMedia + 清轮询定时器，防止退出后还有声音。
 */
@ComponentV2
export struct CctvWebPlayer {
  @Param @Require url: string
  @Param channelName: string = ''
  @Local theme: ThemeStore = appTheme()
  @Local srcUrl: string = ''
  @Local loading: boolean = true
  @Local hasVideo: boolean = false
  @Local error: string = ''
  @Local usingMobile: boolean = false
  private controller: webview.WebviewController = new webview.WebviewController()
  private pollTimer: number = -1
  private startedAt: number = 0
  private ticks: number = 0
  private disposed: boolean = false

  aboutToAppear(): void {
    this.srcUrl = this.url
    this.startedAt = Date.now()
  }

  @Monitor('url')
  onUrlChanged(_monitor: IMonitor): void {
    if (this.disposed || this.url === this.srcUrl) {
      return
    }
    this.reload(this.url)
  }

  aboutToDisappear(): void {
    this.disposed = true
    if (this.pollTimer !== -1) {
      clearIntervalHandle(this.pollTimer)
      this.pollTimer = -1
    }
    this.stopPolling()
    try {
      this.controller.stopAllMedia()
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'stopAllMedia failed: %{public}s', (e as Error).message)
    }
  }

  private reload(target: string): void {
    this.srcUrl = target
    this.loading = true
    this.hasVideo = false
    this.error = ''
    this.usingMobile = false
    this.ticks = 0
    this.startedAt = Date.now()
    try {
      this.controller.setCustomUserAgent(CCTV_DESKTOP_UA)
      this.controller.loadUrl(target)
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'reload failed: %{public}s', (e as Error).message)
    }
  }

  private inject(script: string): void {
    try {
      this.controller.runJavaScript(script).then((_result: string) => {
        const ignored = _result
        void ignored
      }).catch((e: Error) => {
        hilog.warn(DOMAIN, TAG, 'inject failed: %{public}s', e.message)
      })
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'inject threw: %{public}s', (e as Error).message)
    }
  }

  private startPolling(): void {
    this.stopPolling()
    this.ticks = 0
    this.startedAt = Date.now()
    this.pollTimer = setIntervalHandle(() => {
      this.pollOnce()
    }, 500)
  }

  private stopPolling(): void {
    if (this.pollTimer !== -1) {
      clearIntervalHandle(this.pollTimer)
      this.pollTimer = -1
    }
  }

  private pollOnce(): void {
    if (this.disposed) {
      return
    }
    this.ticks++
    try {
      this.controller.runJavaScript(CCTV_STATUS).then((raw: string) => {
        this.onStatus(raw)
      }).catch((e: Error) => {
        hilog.warn(DOMAIN, TAG, 'status query failed: %{public}s', e.message)
      })
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'status query threw: %{public}s', (e as Error).message)
    }
  }

  private onStatus(raw: string): void {
    if (this.disposed) {
      return
    }
    if (cctvHasVideoFromStatusJson(raw)) {
      if (!this.hasVideo) {
        this.hasVideo = true
        this.loading = false
        this.error = ''
      }
      return
    }
    const elapsed = Date.now() - this.startedAt
    if (!this.hasVideo && !this.usingMobile && elapsed > CCTV_MOBILE_UA_RETRY_MS) {
      this.usingMobile = true
      this.loading = true
      this.hasVideo = false
      this.error = ''
      this.ticks = 0
      this.startedAt = Date.now()
      try {
        this.controller.setCustomUserAgent(CCTV_MOBILE_UA)
        this.controller.loadUrl(this.srcUrl)
      } catch (e) {
        hilog.warn(DOMAIN, TAG, 'mobile UA reload failed: %{public}s', (e as Error).message)
      }
      return
    }
    if (!this.hasVideo && elapsed > CCTV_ERROR_HINT_MS && this.error.length === 0) {
      this.error = '这个台在官方页里可能限播，换一个台或稍后再试'
    }
    if (this.ticks >= 60) {
      this.stopPolling()
    }
  }

  build() {
    Stack() {
      Web({ src: this.srcUrl, controller: this.controller })
        .width('100%')
        .height('100%')
        .backgroundColor(this.theme.tokens.bg)
        .javaScriptAccess(true)
        .domStorageAccess(true)
        .overviewModeAccess(true)
        .metaViewport(true)
        .mixedMode(MixedMode.All)
        .cacheMode(CacheMode.Default)
        .userAgent(this.usingMobile ? CCTV_MOBILE_UA : CCTV_DESKTOP_UA)
        .onPageBegin((_event: OnPageBeginEvent) => {
          this.loading = true
          this.hasVideo = false
          this.inject(CCTV_SCRIPT)
        })
        .onPageEnd((_event: OnPageEndEvent) => {
          this.loading = false
          this.inject(CCTV_SCRIPT)
          this.inject(CCTV_FINALIZE)
          this.startPolling()
        })
      if (this.loading && !this.hasVideo) {
        Column({ space: 8 }) {
          LoadingProgress()
            .width(26)
            .height(26)
            .color(this.theme.tokens.textSecondary)
          Text(this.channelName.length > 0 ? `正在打开 ${this.channelName}` : '正在打开央视官方直播页')
            .fontSize(12)
            .fontColor(this.theme.tokens.textSecondary)
        }
        .width('100%')
        .height('100%')
        .justifyContent(FlexAlign.Center)
      }
      if (this.error.length > 0) {
        Text(this.error)
          .fontSize(12)
          .fontColor(this.theme.tokens.error)
          .padding({ left: 14, right: 14, top: 8, bottom: 8 })
          .borderRadius(8)
          .backgroundColor(this.theme.tokens.errorContainer)
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.theme.tokens.bg)
  }
}
