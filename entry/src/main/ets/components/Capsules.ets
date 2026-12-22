import { ThemeStore, appTheme } from '../store/ThemeStore'

/** 主要操作胶囊（对齐 PrimaryCapsule）：accent 底、onAccent 字、14vp 半粗 */
@ComponentV2
export struct PrimaryCapsule {
  @Param @Require label: string
  @Param actionEnabled: boolean = true
  @Event onTap: () => void
  @Local theme: ThemeStore = appTheme()

  build() {
    Text(this.label)
      .fontSize(14)
      .fontWeight(600)
      .fontColor(this.theme.tokens.onAccent)
      .maxLines(1)
      .padding({ left: 22, right: 22, top: 12, bottom: 12 })
      .borderRadius(50)
      .backgroundColor(this.actionEnabled ? this.theme.tokens.accent : this.theme.tokens.accentSoft)
      .opacity(this.actionEnabled ? 1 : 0.5)
      .onClick(() => {
        if (this.actionEnabled) {
          this.onTap()
        }
      })
  }
}

/** 次级操作胶囊（对齐 GhostCapsule）：0.5vp borderStrong 描边、textPrimary 字 */
@ComponentV2
export struct GhostCapsule {
  @Param @Require label: string
  @Event onTap: () => void
  @Local theme: ThemeStore = appTheme()

  build() {
    Text(this.label)
      .fontSize(14)
      .fontWeight(500)
      .fontColor(this.theme.tokens.textPrimary)
      .maxLines(1)
      .padding({ left: 20, right: 20, top: 12, bottom: 12 })
      .borderRadius(50)
      .border({ width: 0.5, color: this.theme.tokens.borderStrong })
      .onClick(() => {
        this.onTap()
      })
  }
}
