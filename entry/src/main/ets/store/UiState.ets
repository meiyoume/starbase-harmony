import { AppStorageV2 } from '@kit.ArkUI'
import { layoutFor, type LayoutBreakpoint } from 'starbase-core'

export type AppTab = 'home' | 'live' | 'drive' | 'mine'

/**
 * 界面形态状态：窗口宽度、安全区、当前主标签。
 * 由 Index 页面在启动和窗口尺寸变化时更新，其余页面与组件只读。
 */
@ObservedV2
export class UiState {
  @Trace widthVp: number = 360
  @Trace heightVp: number = 640
  @Trace statusBarHeightVp: number = 0
  @Trace navBarHeightVp: number = 0
  @Trace landscape: boolean = false
  @Trace tab: AppTab = 'home'

  /** 响应式断点（列数、内边距、两列结果等），全部由 core 的 layoutFor 决定 */
  layout(): LayoutBreakpoint {
    return layoutFor(this.widthVp)
  }

  /** 平板形态：内容区宽度 ≥ 600vp（左侧导航栏） */
  isTablet(): boolean {
    return this.widthVp >= 600
  }
}

/** 取全局界面形态（唯一真相来源；AppStorageV2.connect 幂等） */
export function appUi(): UiState {
  const v: UiState | undefined = AppStorageV2.connect(UiState, 'ui', () => new UiState())
  return v === undefined ? new UiState() : v
}
