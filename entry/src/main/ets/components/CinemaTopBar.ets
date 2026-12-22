import { Typography } from 'starbase-core'
import { ThemeStore, appTheme } from '../store/ThemeStore'

/**
 * 极简顶栏：52vp 高，标题占满剩余宽度（最多 2 枚 40vp 圆钮在右）。
 * 图标不用图片资源：按钮内容通过 Builder 传入，由调用方用几何形状或文字自绘。
 */
@ComponentV2
export struct CinemaTopBar {
  @Param @Require title: string
  @BuilderParam actions: () => void
  @Local theme: ThemeStore = appTheme()

  build() {
    Row({ space: 4 }) {
      Text(this.title)
        .fontSize(22)
        .fontWeight(700)
        .fontColor(this.theme.tokens.textPrimary)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
      this.actions()
    }
    .width('100%')
    .height(52)
    .padding({ left: 20, right: 12 })
    .alignItems(VerticalAlign.Center)
  }
}

/** 40vp 圆形极简按钮，外圈留 4vp 触摸余量（点击区 48vp） */
@ComponentV2
export struct CircleIconButton {
  @Param @Require label: string
  @BuilderParam icon: () => void
  @Event onTap: () => void
  @Local theme: ThemeStore = appTheme()

  build() {
    Row() {
      Row() {
        this.icon()
      }
      .width(40)
      .height(40)
      .justifyContent(FlexAlign.Center)
      .borderRadius(20)
      .backgroundColor(this.theme.tokens.surface)
      .border({ width: 0.5, color: this.theme.tokens.border })
    }
    .width(48)
    .height(48)
    .justifyContent(FlexAlign.Center)
    .borderRadius(24)
    .onClick(() => {
      this.onTap()
    })
  }
}

/** 区块标题「热门推荐 ›」；只有真的能进时才显示「全部」 */
@ComponentV2
export struct SectionHeader {
  @Param @Require title: string
  @Param subtitle: string = ''
  @Param more: string = ''
  @Event onMore: () => void
  @Local theme: ThemeStore = appTheme()

  build() {
    Row() {
      Column({ space: 2 }) {
        Text(this.title)
          .fontSize(Typography.sectionTitle.size)
          .fontWeight(600)
          .fontColor(this.theme.tokens.textPrimary)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        if (this.subtitle.length > 0) {
          Text(this.subtitle)
            .fontSize(Typography.meta.size)
            .fontColor(this.theme.tokens.textMuted)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      if (this.more.length > 0) {
        Row({ space: 4 }) {
          Text(this.more)
            .fontSize(Typography.meta.size)
            .fontColor(this.theme.tokens.textSecondary)
          // 右箭头：两段线拼成 ›
          Row()
            .width(6)
            .height(6)
            .border({ width: { right: 1.5, bottom: 1.5 }, color: this.theme.tokens.textMuted })
            .rotate({ angle: -45 })
        }
        .height(36)
        .padding({ left: 8, right: 8 })
        .borderRadius(6)
        .onClick(() => {
          this.onMore()
        })
      }
    }
    .width('100%')
    .padding({ left: 18, right: 18 })
    .alignItems(VerticalAlign.Center)
  }
}

/** 搜索入口胶囊（首页顶栏、片库顶栏、平板侧栏共用同一外形） */
@ComponentV2
export struct SearchTriggerPill {
  @Param placeholder: string = '搜影片、剧集、演员'
  @Event onTap: () => void
  @Local theme: ThemeStore = appTheme()

  build() {
    Row({ space: 8 }) {
      // 放大镜：圆环 + 斜线
      Row() {
        Row()
          .width(8)
          .height(8)
          .border({ width: 1.5, color: this.theme.tokens.textSecondary })
          .borderRadius(4)
          .offset({ x: -1, y: -1 })
        Row()
          .width(5)
          .height(1.5)
          .backgroundColor(this.theme.tokens.textSecondary)
          .rotate({ angle: 45 })
          .offset({ x: 3, y: 3 })
      }
      .width(16)
      .height(16)
      Text(this.placeholder)
        .fontSize(Typography.body.size)
        .fontColor(this.theme.tokens.textSecondary)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
    }
    .height(38)
    .padding({ left: 13, right: 13 })
    .borderRadius(19)
    .backgroundColor(this.theme.tokens.surfaceElevated)
    .border({ width: 1, color: this.theme.tokens.border })
    .onClick(() => {
      this.onTap()
    })
  }
}
