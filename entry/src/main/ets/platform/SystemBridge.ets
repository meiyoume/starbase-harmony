import { display, window } from '@kit.ArkUI'
import { pasteboard } from '@kit.BasicServicesKit'
import { hilog } from '@kit.PerformanceAnalysisKit'
import { SYSTEM_BAR_TRANSPARENT, SYSTEM_ICON_DARK, SYSTEM_ICON_LIGHT } from './SystemColors'

const DOMAIN = 0x0003
const TAG = 'StarbaseSystem'

/** 窗口断点（vp）：与 core/theme/layout 的阈值一致 */
export interface WindowMetrics {
  readonly widthVp: number
  readonly heightVp: number
  readonly compact: boolean
  readonly landscape: boolean
  /** 状态栏高度（vp），用于顶部避让 */
  readonly statusBarHeightVp: number
  /** 导航条高度（vp），用于底部避让 */
  readonly navBarHeightVp: number
}

/** 读取主窗口的尺寸与安全区（尺寸单位是 px，按屏幕密度换算成 vp） */
export function readWindowMetrics(mainWindow: window.Window): WindowMetrics {
  const props = mainWindow.getWindowProperties()
  const rect = props.windowRect
  const density = display.getDefaultDisplaySync().densityPixels
  const safe = density > 0 ? density : 1
  const top = mainWindow.getWindowAvoidArea(window.AvoidAreaType.TYPE_SYSTEM).topRect.height
  const bottom = mainWindow.getWindowAvoidArea(window.AvoidAreaType.TYPE_NAVIGATION_INDICATOR).bottomRect.height
  const widthVp = rect.width / safe
  const heightVp = rect.height / safe
  const metrics: WindowMetrics = {
    widthVp: widthVp,
    heightVp: heightVp,
    compact: widthVp < 600,
    landscape: widthVp > heightVp,
    statusBarHeightVp: top / safe,
    navBarHeightVp: bottom / safe,
  }
  return metrics
}

/** 切换系统栏图标的深浅：浅色背景用深色图标 */
export async function setSystemBarLight(mainWindow: window.Window, lightBackground: boolean): Promise<void> {
  const icon = lightBackground ? SYSTEM_ICON_DARK : SYSTEM_ICON_LIGHT
  const props: window.SystemBarProperties = {
    statusBarColor: SYSTEM_BAR_TRANSPARENT,
    navigationBarColor: SYSTEM_BAR_TRANSPARENT,
    statusBarContentColor: icon,
    navigationBarContentColor: icon,
  }
  try {
    await mainWindow.setWindowSystemBarProperties(props)
  } catch (e) {
    hilog.warn(DOMAIN, TAG, 'setSystemBarLight failed: %{public}s', (e as Error).message)
  }
}

/** 设置屏幕方向：播放器进入全屏时横屏，退出时跟随传感器 */
export async function setOrientation(mainWindow: window.Window, landscape: boolean): Promise<void> {
  try {
    await mainWindow.setPreferredOrientation(
      landscape ? window.Orientation.LANDSCAPE : window.Orientation.AUTO_ROTATION,
    )
  } catch (e) {
    hilog.warn(DOMAIN, TAG, 'setOrientation failed: %{public}s', (e as Error).message)
  }
}

/** 读取剪贴板文本；读不到或为空返回空串 */
export async function readClipboardText(): Promise<string> {
  try {
    const data = await pasteboard.getSystemPasteboard().getData()
    if (data === null) {
      return ''
    }
    const kv = data.getProperty(pasteboard.MIMETYPE_TEXT_PLAIN)
    if (kv === undefined) {
      return ''
    }
    const text = kv.toString()
    return typeof text === 'string' ? text : ''
  } catch (e) {
    hilog.warn(DOMAIN, TAG, 'readClipboard failed: %{public}s', (e as Error).message)
    return ''
  }
}

/** 写剪贴板（用于「复制邀请口令」） */
export async function writeClipboardText(text: string): Promise<void> {
  const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text)
  await pasteboard.getSystemPasteboard().setData(data)
}

/** 设置窗口亮度（0–1）；恢复系统亮度传 -1 */
export async function setWindowBrightness(mainWindow: window.Window, brightness: number): Promise<void> {
  try {
    await mainWindow.setWindowBrightness(brightness < 0 ? -1 : Math.min(1, Math.max(0, brightness)))
  } catch (e) {
    hilog.warn(DOMAIN, TAG, 'setWindowBrightness failed: %{public}s', (e as Error).message)
  }
}
