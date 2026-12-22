import { textAt, type SubtitleTrack } from 'starbase-core'
import { PlayerController } from '../store/PlayerController'
import { ThemeStore, appTheme } from '../store/ThemeStore'

/** 外挂字幕独立渲染层：只订阅 tick 与字幕轨，不触发页面其它区域重绘 */
@ComponentV2
export struct PlayerSubtitleLayer {
  @Param @Require player: PlayerController
  @Param track: SubtitleTrack | null = null
  @Param offsetMs: number = 0
  @Param fontSize: number = 18
  @Local theme: ThemeStore = appTheme()

  private text(): string {
    const t = this.track
    if (t === null) {
      return ''
    }
    return textAt(t, this.player.tick.positionMs, this.offsetMs)
  }

  build() {
    if (this.text().length > 0) {
      Text(this.text())
        .fontSize(this.fontSize)
        .fontWeight(500)
        .fontColor(this.theme.tokens.textPrimary)
        .textAlign(TextAlign.Center)
        .maxLines(3)
        .padding({ left: 12, right: 12, top: 6, bottom: 6 })
        .borderRadius(8)
        .backgroundColor(this.theme.tokens.scrimBottom)
        .margin({ bottom: 72, left: 18, right: 18 })
    } else {
      Row()
        .height(0)
    }
  }
}
