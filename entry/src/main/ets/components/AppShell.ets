import { pageMaxWidth, Typography } from 'starbase-core'
import { ThemeStore, appTheme } from '../store/ThemeStore'
import type { AppTab } from '../store/UiState'

export type { AppTab }

export interface TabSpec {
  readonly id: AppTab
  readonly label: string
}

/** 四个一级 Tab：搜片 / 网盘 / 直播 / 我的（顺序与任务书矩阵一致） */
export function tabSpecs(): TabSpec[] {
  const specs: TabSpec[] = [
    { id: 'home', label: '搜片' },
    { id: 'drive', label: '网盘' },
    { id: 'live', label: '直播' },
    { id: 'mine', label: '我的' },
  ]
  return specs
}

/** 导航栏高度 / 宽度（vp） */
export const BOTTOM_NAV_HEIGHT = 56
export const SIDE_NAV_WIDTH = 72
/** 最小可点击尺寸（vp），满足 ≥44vp 的触控红线 */
const MIN_TOUCH = 48

/**
 * 应用外壳：<600vp 底部导航栏（高 56），≥600vp 左侧导航栏（宽 72）。
 * 不在外壳套 Scroll —— 各页面自己滚动或用自己的虚拟列表，避免 Scroll 嵌套 List+Repeat 破坏虚拟滚动与高度。
 * 只有「我的」这类阅读型页在平板居中限宽（760），搜片 / 网盘 / 直播铺满可用宽度。
 */
@ComponentV2
export struct AppShell {
  @Param @Require current: AppTab
  @Event onTab: (tab: AppTab) => void
  @Param widthVp: number = 360
  @Param statusBarHeightVp: number = 0
  @Param navBarHeightVp: number = 0
  @BuilderParam content: () => void
  @Local theme: ThemeStore = appTheme()

  build() {
    if (this.widthVp < 600) {
      Column() {
        Column() {
          this.content()
        }
        .width('100%')
        .layoutWeight(1)
        .padding({ top: this.statusBarHeightVp })
        this.bottomNav()
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.theme.tokens.bg)
    } else {
      Row() {
        this.sideNav()
        Column() {
          this.contentArea()
        }
        .layoutWeight(1)
        .height('100%')
        .alignItems(HorizontalAlign.Center)
        .padding({ top: this.statusBarHeightVp, bottom: this.navBarHeightVp })
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.theme.tokens.bg)
    }
  }

  @Builder
  contentArea() {
    if (this.current === 'mine') {
      Column() {
        this.content()
      }
      .width('100%')
      .height('100%')
      .constraintSize({ maxWidth: pageMaxWidth('narrow') })
    } else {
      Column() {
        this.content()
      }
      .width('100%')
      .height('100%')
    }
  }

  @Builder
  bottomNav() {
    Column() {
      Row() {
        ForEach(tabSpecs(), (spec: TabSpec) => {
          this.tabButton(spec, false)
        }, (spec: TabSpec): string => spec.id)
      }
      .height(BOTTOM_NAV_HEIGHT)
      .width('100%')
      .justifyContent(FlexAlign.SpaceAround)
      .alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .padding({ bottom: this.navBarHeightVp })
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: { top: 0.5 }, color: this.theme.tokens.border })
  }

  @Builder
  sideNav() {
    Column() {
      ForEach(tabSpecs(), (spec: TabSpec) => {
        this.tabButton(spec, true)
      }, (spec: TabSpec): string => spec.id)
    }
    .width(SIDE_NAV_WIDTH)
    .height('100%')
    .justifyContent(FlexAlign.Start)
    .padding({ top: this.statusBarHeightVp + 16, bottom: this.navBarHeightVp + 12 })
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: { right: 0.5 }, color: this.theme.tokens.border })
  }

  /** 一个导航项：自绘矢量图标 + 文案 + 选中指示条；点击区 ≥ 48vp */
  @Builder
  tabButton(spec: TabSpec, vertical: boolean) {
    Column({ space: 3 }) {
      if (vertical) {
        Row()
          .width(3)
          .height(18)
          .borderRadius(1.5)
          .backgroundColor(this.current === spec.id ? this.theme.tokens.textPrimary : this.theme.tokens.surface)
          .margin({ bottom: 2 })
      }
      this.tabGlyph(spec.id, this.current === spec.id)
      Text(spec.label)
        .fontSize(Typography.badge.size)
        .fontWeight(this.current === spec.id ? 600 : 400)
        .fontColor(this.current === spec.id ? this.theme.tokens.textPrimary : this.theme.tokens.textSecondary)
      if (!vertical) {
        Row()
          .width(18)
          .height(3)
          .borderRadius(1.5)
          .backgroundColor(this.current === spec.id ? this.theme.tokens.textPrimary : this.theme.tokens.surface)
      }
    }
    .width(vertical ? SIDE_NAV_WIDTH : MIN_TOUCH)
    .height(vertical ? 64 : BOTTOM_NAV_HEIGHT)
    .justifyContent(FlexAlign.Center)
    .borderRadius(8)
    .onClick(() => {
      this.onTab(spec.id)
    })
  }

  /** 纯几何自绘图标：不依赖图片资源，颜色只用语义色 */
  @Builder
  tabGlyph(tab: AppTab, active: boolean) {
    Stack({ alignContent: Alignment.Center }) {
      if (tab === 'home') {
        // 搜片：放大镜
        Row()
          .width(11)
          .height(11)
          .borderRadius(6)
          .border({ width: 1.6, color: active ? this.theme.tokens.textPrimary : this.theme.tokens.textSecondary })
          .offset({ x: -1.5, y: -1.5 })
        Row()
          .width(6)
          .height(1.6)
          .backgroundColor(active ? this.theme.tokens.textPrimary : this.theme.tokens.textSecondary)
          .rotate({ angle: 45 })
          .offset({ x: 4, y: 4 })
      } else if (tab === 'drive') {
        // 网盘：抽屉盒 + 槽口
        Column({ space: 2 }) {
          Row()
            .width(12)
            .height(1.5)
            .borderRadius(1)
            .backgroundColor(active ? this.theme.tokens.textPrimary : this.theme.tokens.textSecondary)
          Row()
            .width(16)
            .height(11)
            .borderRadius(3)
            .border({ width: 1.5, color: active ? this.theme.tokens.textPrimary : this.theme.tokens.textSecondary })
        }
        .alignItems(HorizontalAlign.Center)
      } else if (tab === 'live') {
        // 直播：屏幕 + 播放三角
        Stack({ alignContent: Alignment.Center }) {
          Row()
            .width(18)
            .height(13)
            .borderRadius(3)
            .border({ width: 1.5, color: active ? this.theme.tokens.textPrimary : this.theme.tokens.textSecondary })
          Row()
            .width(0)
            .height(0)
            .border({ width: { left: 4, top: 3, bottom: 3 }, color: active ? this.theme.tokens.textPrimary : this.theme.tokens.textSecondary })
            .offset({ x: 1, y: 0 })
        }
      } else {
        // 我的：头像 + 肩线
        Column({ space: 2 }) {
          Row()
            .width(7)
            .height(7)
            .borderRadius(4)
            .border({ width: 1.5, color: active ? this.theme.tokens.textPrimary : this.theme.tokens.textSecondary })
          Row()
            .width(15)
            .height(7)
            .borderRadius(6)
            .border({ width: 1.5, color: active ? this.theme.tokens.textPrimary : this.theme.tokens.textSecondary })
        }
        .alignItems(HorizontalAlign.Center)
      }
    }
    .width(20)
    .height(20)
  }
}
