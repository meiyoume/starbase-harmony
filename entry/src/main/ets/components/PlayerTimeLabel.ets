import { formatClock } from 'starbase-core'
import { PlayerController } from '../store/PlayerController'
import { ThemeStore, appTheme } from '../store/ThemeStore'

/** 独立时间标签：只随 tick 高频重绘，不拖累整页 */
@ComponentV2
export struct PlayerTimeLabel {
  @Param @Require player: PlayerController
  @Param durationMs: number = 0
  @Param live: boolean = false
  @Local theme: ThemeStore = appTheme()

  build() {
    Text(this.live ? '直播' : (this.durationMs > 0
      ? `${formatClock(this.player.tick.positionMs)} / ${formatClock(this.durationMs)}`
      : formatClock(this.player.tick.positionMs)))
      .fontSize(11.5)
      .fontFeature('"tnum" on')
      .fontColor(this.theme.tokens.textSecondary)
  }
}
