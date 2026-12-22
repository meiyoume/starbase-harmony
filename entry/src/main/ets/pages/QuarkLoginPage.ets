import { webview } from '@kit.ArkWeb'
import { QUARK_DESKTOP_UA } from 'starbase-core'
import { CinemaTopBar } from '../components/CinemaTopBar'
import { Navigator } from '../platform/Navigator'
import { QuarkWebLogin, QUARK_WEB_LOGIN_URL } from '../platform/QuarkWebLogin'
import { ThemeStore, appTheme } from '../store/ThemeStore'
import { appUi } from '../store/UiState'
import { QuarkAuthStore, appQuarkAuth } from '../store/QuarkAuthStore'

/**
 * 夸克网页扫码登录页：ArkWeb 打开 pan.quark.cn，登录完成后从五个域合并 Cookie 并落加密存储。
 * 手动粘贴 Cookie 仍保留在网盘页作为次要入口。
 */
@Entry
@ComponentV2
export struct QuarkLoginPage {
  @Local theme: ThemeStore = appTheme()
  @Local auth: QuarkAuthStore = appQuarkAuth()
  @Local loading: boolean = true
  @Local finishing: boolean = false
  @Local message: string = ''
  private controller: webview.WebviewController = new webview.WebviewController()
  private loginHelper: QuarkWebLogin = new QuarkWebLogin(this.controller)
  private loginFailedOnce: boolean = false

  aboutToDisappear(): void {
    // 页面销毁后 Web 组件自行回收；这里不保留额外定时器
  }

  private async readAndLogin(manual: boolean): Promise<void> {
    if (this.finishing) {
      return
    }
    const cookie = this.loginHelper.readCookie()
    if (cookie === null) {
      if (manual) {
        this.message = '还没有检测到登录信息，请完成扫码登录后再点'
      }
      return
    }
    this.finishing = true
    this.message = '正在保存登录状态…'
    const ok = await this.auth.login(cookie, QUARK_DESKTOP_UA)
    this.finishing = false
    if (ok) {
      this.message = '登录成功'
      Navigator.back(this.getUIContext())
    } else {
      this.message = '登录校验未通过，请在页面里重新登录'
      this.loginFailedOnce = true
    }
  }

  build() {
    Column() {
      CinemaTopBar({ title: '夸克网页登录' }) {
        Row({ space: 4 }) {
          if (this.finishing) {
            Text('处理中…')
              .fontSize(12)
              .fontColor(this.theme.tokens.textSecondary)
              .padding({ left: 10, right: 10, top: 8, bottom: 8 })
          } else {
            Text('我已完成登录')
              .fontSize(12)
              .fontWeight(600)
              .fontColor(this.theme.tokens.accent)
              .padding({ left: 10, right: 10, top: 8, bottom: 8 })
              .onClick(() => {
                this.readAndLogin(true)
              })
          }
          Text('返回')
            .fontSize(12)
            .fontColor(this.theme.tokens.textSecondary)
            .padding({ left: 8, right: 8, top: 8, bottom: 8 })
            .onClick(() => {
              Navigator.back(this.getUIContext())
            })
        }
      }
      if (this.message.length > 0) {
        Text(this.message)
          .fontSize(12)
          .fontColor(this.theme.tokens.textSecondary)
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 6 })
      }
      Web({ src: QUARK_WEB_LOGIN_URL, controller: this.controller })
        .width('100%')
        .layoutWeight(1)
        .javaScriptAccess(true)
        .domStorageAccess(true)
        .overviewModeAccess(true)
        .metaViewport(true)
        .mixedMode(MixedMode.All)
        .cacheMode(CacheMode.Default)
        .onControllerAttached(() => {
          this.loginHelper.applyUserAgent(true, QUARK_DESKTOP_UA)
        })
        .onPageBegin((_event: OnPageBeginEvent) => {
          this.loading = true
        })
        .onPageEnd((_event: OnPageEndEvent) => {
          this.loading = false
          // 每次页面加载完成都尝试读 Cookie：扫码成功后的跳转页会命中并自动保存
          if (!this.finishing && !this.loginFailedOnce) {
            this.readAndLogin(false)
          }
        })
      if (this.loading) {
        Text('页面加载中…')
          .fontSize(11)
          .fontColor(this.theme.tokens.textSecondary)
          .width('100%')
          .padding({ left: 16, bottom: 8 })
      }
    }
    .width('100%')
    .height('100%')
    .padding({ top: appUi().statusBarHeightVp, bottom: appUi().navBarHeightVp })
    .backgroundColor(this.theme.tokens.bg)
  }
}
