import { AbilityConstant, UIAbility, Want } from '@kit.AbilityKit'
import { window } from '@kit.ArkUI'
import { hilog } from '@kit.PerformanceAnalysisKit'
import { SYSTEM_BAR_TRANSPARENT, SYSTEM_ICON_LIGHT } from '../platform/SystemColors'

const DOMAIN = 0x0001
const TAG = 'StarbaseEntry'

/**
 * 应用入口：设置沉浸式全屏与系统栏样式，然后加载首页。
 * 构造与 onWindowStageCreate 里不做任何网络请求 —— 首屏 0ms。
 * 主窗口由 Index 页通过 window.getLastWindow 自行获取。
 */
export default class EntryAbility extends UIAbility {
  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    super.onCreate(want, launchParam)
    hilog.info(DOMAIN, TAG, 'onCreate')
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    super.onWindowStageCreate(windowStage)
    windowStage.getMainWindow().then((mainWindow: window.Window) => {
      // 沉浸式：内容延伸到状态栏与导航栏下方，由页面自己处理避让
      mainWindow.setWindowLayoutFullScreen(true).catch((e: Error) => {
        hilog.warn(DOMAIN, TAG, 'setWindowLayoutFullScreen failed: %{public}s', e.message)
      })
      // 系统栏透明；图标深浅随主题在 ThemeStore 里切换（初始为深色主题 → 浅色图标）
      const barProps: window.SystemBarProperties = {
        statusBarColor: SYSTEM_BAR_TRANSPARENT,
        navigationBarColor: SYSTEM_BAR_TRANSPARENT,
        statusBarContentColor: SYSTEM_ICON_LIGHT,
        navigationBarContentColor: SYSTEM_ICON_LIGHT,
      }
      mainWindow.setWindowSystemBarProperties(barProps).catch((e: Error) => {
        hilog.warn(DOMAIN, TAG, 'setWindowSystemBarProperties failed: %{public}s', e.message)
      })
    })
    windowStage.loadContent('pages/Index', (err) => {
      if (err.code) {
        hilog.error(DOMAIN, TAG, 'loadContent failed: %{public}s', JSON.stringify(err))
        return
      }
      hilog.info(DOMAIN, TAG, 'loadContent ok')
    })
  }

  onForeground(): void {
    super.onForeground()
    hilog.info(DOMAIN, TAG, 'onForeground')
  }

  onBackground(): void {
    super.onBackground()
    hilog.info(DOMAIN, TAG, 'onBackground')
  }

  onDestroy(): void {
    super.onDestroy()
    hilog.info(DOMAIN, TAG, 'onDestroy')
  }
}
