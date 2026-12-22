import { ThemeStore, appTheme } from '../store/ThemeStore'

/** 清掉输入法可能塞进来的不可见字符（Cookie 多一个字符就会登录失败） */
export function sanitizeMachineText(raw: string): string {
  return raw.replace(/\n/g, '').replace(/\r/g, '').replace(/\t/g, '')
}

/**
 * 机器串输入框（对齐 MonoTextField）：Cookie / UA / 分享链接 / 一起看口令。
 * 只使用官方 TextInput 参考里确认存在的属性。
 */
@ComponentV2
export struct MonoTextField {
  @Param @Require value: string
  @Param @Require placeholder: string
  @Param password: boolean = false
  @Param minHeight: number = 72
  @Event onChange: (text: string) => void
  @Event onSubmit: () => void
  @Local theme: ThemeStore = appTheme()

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      if (this.value.length === 0) {
        Text(this.placeholder)
          .fontSize(12)
          .fontColor(this.theme.tokens.textSecondary)
          .maxLines(3)
          .padding(12)
      }
      TextInput({ text: this.value, placeholder: '' })
        .type(this.password ? InputType.Password : InputType.Normal)
        .fontSize(12)
        .fontColor(this.theme.tokens.textPrimary)
        .caretColor(this.theme.tokens.accent)
        .backgroundColor(this.theme.tokens.surface)
        .borderRadius(10)
        .border({ width: 0.5, color: this.theme.tokens.border })
        .padding(12)
        .height(this.minHeight)
        .onChange((v: string) => {
          this.onChange(sanitizeMachineText(v))
        })
        .onSubmit(() => {
          this.onSubmit()
        })
    }
    .width('100%')
  }
}

/** 输入框上方的小标签 */
@ComponentV2
export struct FieldLabel {
  @Param @Require text: string
  @Local theme: ThemeStore = appTheme()

  build() {
    Text(this.text)
      .fontSize(12)
      .fontWeight(500)
      .fontColor(this.theme.tokens.textSecondary)
  }
}
