import { webview } from '@kit.ArkWeb'
import { QUARK_COOKIE_URLS, cookieHasSession, mergeQuarkCookies, shouldBlockQuarkUrl, stripWebViewMark } from 'starbase-core'

const QUARK_LOGIN_URL = 'https://pan.quark.cn/'

/** 登录页地址 */
export const QUARK_WEB_LOGIN_URL: string = QUARK_LOGIN_URL

/**
 * 夸克网页登录：在 ArkWeb 里打开登录页，页面加载完成后从五个域读 Cookie 并合并。
 * 合并规则与会话判定都在 core（login-cookies），这里只负责把平台 Cookie 接上去。
 */
export class QuarkWebLogin {
  private readonly controller: webview.WebviewController

  constructor(controller: webview.WebviewController) {
    this.controller = controller
  }

  /** 拦截唤端链接：非 http(s) 一律拦掉，避免登录页变成白屏错误页 */
  shouldOverride(url: string): boolean {
    return shouldBlockQuarkUrl(url)
  }

  /** 从五个域读取并合并 Cookie；不具备会话键时返回 null（不该去调接口） */
  readCookie(): string | null {
    const parts: string[] = []
    for (const url of QUARK_COOKIE_URLS) {
      try {
        parts.push(webview.WebCookieManager.fetchCookieSync(url))
      } catch (e) {
        // 某个域读不到不影响其它域
        void e
      }
    }
    const merged = mergeQuarkCookies(parts)
    return cookieHasSession(merged) ? merged : null
  }

  /** 用户代理：去掉内嵌浏览器标记，避免被引到"App 内"分支；桌面模式用于扫码登录 */
  applyUserAgent(desktop: boolean, desktopUa: string): void {
    try {
      const current = this.controller.getUserAgent()
      this.controller.setCustomUserAgent(desktop ? desktopUa : stripWebViewMark(current))
    } catch (e) {
      void e
    }
  }
}
