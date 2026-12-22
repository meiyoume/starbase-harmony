import { Typography } from 'starbase-core'
import { ThemeStore, appTheme } from '../store/ThemeStore'

/**
 * 错误状态卡（对齐 ErrorStateCard）：errorContainer 底色 + onErrorContainer 文字。
 * 重试按钮用 accent 而非红色 —— 红色行动按钮会让人以为点了会更糟。
 */
@ComponentV2
export struct ErrorView {
  @Param @Require message: string
  @Param title: string = '出了点问题'
  @Param retryLabel: string = '重试'
  @Event onRetry: () => void
  @Local theme: ThemeStore = appTheme()

  build() {
    Column({ space: 8 }) {
      Row({ space: 9 }) {
        Column()
          .width(3)
          .height(15)
          .borderRadius(2)
          .backgroundColor(this.theme.tokens.error)
        Text(this.title)
          .fontSize(Typography.cardTitle.size)
          .fontWeight(Typography.cardTitle.weight)
          .fontColor(this.theme.tokens.onErrorContainer)
      }
      Text(this.message)
        .fontSize(Typography.body.size)
        .fontColor(this.theme.tokens.onErrorContainer)
        .opacity(0.82)
      Text(this.retryLabel)
        .fontSize(Typography.button.size)
        .fontWeight(500)
        .fontColor(this.theme.tokens.onAccent)
        .padding({ left: 16, right: 16, top: 9, bottom: 9 })
        .borderRadius(9)
        .backgroundColor(this.theme.tokens.accent)
        .onClick(() => {
          this.onRetry()
        })
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding(18)
    .borderRadius(14)
    .backgroundColor(this.theme.tokens.errorContainer)
    .border({ width: 1, color: this.theme.tokens.error })
    .opacity(1)
  }
}
