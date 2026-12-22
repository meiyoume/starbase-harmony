import { Typography } from 'starbase-core'
import { ThemeStore, appTheme } from '../store/ThemeStore'

/**
 * 空状态（对齐 EmptyStateView）：一个细线"空格子" + 一句话 + 可选动作。
 * 不用插画 —— 插画在暗色主题里通常更显廉价。
 */
@ComponentV2
export struct EmptyView {
  @Param @Require message: string
  @Param hint: string = ''
  @Param actionLabel: string = ''
  @Event onAction: () => void
  @Local theme: ThemeStore = appTheme()

  build() {
    Column({ space: 0 }) {
      Column()
        .width(34)
        .height(34)
        .borderRadius(9)
        .border({ width: 1, color: this.theme.tokens.borderStrong })
      Blank()
        .height(15)
      Text(this.message)
        .fontSize(Typography.cardTitle.size)
        .fontWeight(Typography.cardTitle.weight)
        .fontColor(this.theme.tokens.textSecondary)
        .textAlign(TextAlign.Center)
      if (this.hint.length > 0) {
        Blank()
          .height(6)
        Text(this.hint)
          .fontSize(Typography.meta.size)
          .fontColor(this.theme.tokens.textMuted)
          .textAlign(TextAlign.Center)
      }
      if (this.actionLabel.length > 0) {
        Blank()
          .height(16)
        Text(this.actionLabel)
          .fontSize(Typography.button.size)
          .fontWeight(500)
          .fontColor(this.theme.tokens.textSecondary)
          .padding({ left: 16, right: 16, top: 8, bottom: 8 })
          .borderRadius(9)
          .border({ width: 1, color: this.theme.tokens.borderStrong })
          .onClick(() => {
            this.onAction()
          })
      }
    }
    .width('100%')
    .layoutWeight(1)
    .padding({ left: 28, right: 28, top: 40, bottom: 40 })
    .justifyContent(FlexAlign.Center)
  }
}
