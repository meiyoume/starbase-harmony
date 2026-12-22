import { ThemeStore, appTheme } from '../store/ThemeStore'
import { UiState, appUi } from '../store/UiState'

/** 平板居中弹层的宽度上限（任务书矩阵：居中对话框 maxWidth 580–640） */
export const SHEET_TABLET_WIDTH = 600

/**
 * 自适应弹层：手机上是底部抽屉，平板上是限宽居中面板（同一个 bindSheet，按断点切换形态）。
 * 内容用 BuilderParam 传入，只渲染在弹层里；关闭由持有者通过 onClose 改状态完成。
 */
@ComponentV2
export struct AdaptiveSheet {
  @Param @Require show: boolean
  @Param title: string = ''
  @Event onClose: () => void
  @BuilderParam sheetContent: () => void
  @Local theme: ThemeStore = appTheme()
  @Local ui: UiState = appUi()

  build() {
    // 先直接读一次窗口宽度，让本组件依赖它：窗口跨过 600vp 时弹层形态随之切换
    const tablet = this.ui.widthVp >= 600
    Column()
      .width(0)
      .height(0)
      .bindSheet(this.show, this.sheetContent, this.options(tablet))
  }

  private options(tablet: boolean): SheetOptions {
    const opts: SheetOptions = {
      title: this.title,
      showClose: true,
      dragBar: !tablet,
      maskColor: this.theme.tokens.scrimBottom,
      // 拦截关闭：先通知持有者改状态，再由这里真正收起，保证两者一致
      onWillDismiss: (action: DismissSheetAction) => {
        this.onClose()
        action.dismiss()
      },
    }
    if (tablet) {
      opts.preferType = SheetType.CENTER
      opts.width = SHEET_TABLET_WIDTH
      opts.height = SheetSize.FIT_CONTENT
    } else {
      opts.preferType = SheetType.BOTTOM
      opts.height = SheetSize.LARGE
    }
    return opts
  }
}
