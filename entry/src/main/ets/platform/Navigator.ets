import { router } from '@kit.ArkUI'
import { hilog } from '@kit.PerformanceAnalysisKit'

const NAV_DOMAIN = 0x0005
const NAV_TAG = 'StarbaseNav'

/**
 * 页面跳转助手：统一走 UIContext 的路由，避免各页面各写一套。
 * 目标页面必须登记在 resources/base/profile/main_pages.json 里。
 */
export class Navigator {
  /** 进入二级页；栈满或页面不存在时返回 false，由调用方决定是否提示 */
  static async push(ui: UIContext, page: string, params: Record<string, Object>): Promise<boolean> {
    try {
      const options: router.RouterOptions = { url: page, params: params }
      await ui.getRouter().pushUrl(options)
      return true
    } catch (e) {
      hilog.warn(NAV_DOMAIN, NAV_TAG, 'push %{public}s failed: %{public}s', page, (e as Error).message)
      return false
    }
  }

  /** 返回上一页 */
  static back(ui: UIContext): void {
    try {
      ui.getRouter().back()
    } catch (e) {
      hilog.warn(NAV_DOMAIN, NAV_TAG, 'back failed: %{public}s', (e as Error).message)
    }
  }
}
