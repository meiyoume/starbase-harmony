import { ThemeStore, appTheme } from '../store/ThemeStore'

/** 居中的加载指示 */
@ComponentV2
export struct LoadingView {
  @Param boxHeight: number = 0
  @Local theme: ThemeStore = appTheme()

  build() {
    Column() {
      LoadingProgress()
        .width(28)
        .height(28)
        .color(this.theme.tokens.textSecondary)
    }
    .width('100%')
    .height(this.boxHeight > 0 ? this.boxHeight : '100%')
    .justifyContent(FlexAlign.Center)
  }
}
