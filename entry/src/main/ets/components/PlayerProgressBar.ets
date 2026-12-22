import { setTimerHandle, clearTimerHandle } from '../platform/PlatformTimer'
import { PlayerController } from '../store/PlayerController'
import { ThemeStore, appTheme } from '../store/ThemeStore'

/**
 * 进度条叶子组件：拖拽期间用本地拖拽值（防回弹），松手 seek 后短暂保持目标位置直到播放器追上。
 * 独立于页面，高频 tick 只重绘本条；离开播放器时清理保持定时器。
 */
@ComponentV2
export struct PlayerProgressBar {
  @Param @Require player: PlayerController
  @Param durationMs: number = 0
  @Param live: boolean = false
  @Event onSeek: (ms: number) => void
  @Local theme: ThemeStore = appTheme()
  @Local dragging: boolean = false
  @Local dragMs: number = 0
  @Local holdMs: number = -1
  private holdTimer: number = -1

  aboutToDisappear(): void {
    if (this.holdTimer !== -1) {
      clearTimerHandle(this.holdTimer)
      this.holdTimer = -1
    }
    this.clearHold()
  }

  private clearHold(): void {
    if (this.holdTimer !== -1) {
      clearTimerHandle(this.holdTimer)
      this.holdTimer = -1
    }
    this.holdMs = -1
  }

  private displayMs(): number {
    const max = this.durationMs > 0 ? this.durationMs : 0
    let v = this.player.tick.positionMs
    if (this.dragging) {
      v = this.dragMs
    } else if (this.holdMs >= 0) {
      v = this.holdMs
    }
    return Math.max(0, Math.min(max > 0 ? max : v, v))
  }

  private maxMs(): number {
    return this.durationMs > 0 ? this.durationMs : 1
  }

  private seekTo(ms: number): void {
    const max = this.durationMs > 0 ? this.durationMs : ms
    const target = Math.max(0, Math.min(max, Math.trunc(ms)))
    this.holdMs = target
    if (this.holdTimer !== -1) {
      clearTimerHandle(this.holdTimer)
    }
    this.holdTimer = setTimerHandle(() => {
      this.holdTimer = -1
      this.holdMs = -1
    }, 700)
    this.onSeek(target)
  }

  build() {
    if (this.live) {
      Row() {
        Text('直播中')
          .fontSize(11)
          .fontColor(this.theme.tokens.textSecondary)
      }
      .width('100%')
      .height(28)
      .alignItems(VerticalAlign.Center)
    } else {
      Slider({
        value: this.displayMs(),
        min: 0,
        max: this.maxMs(),
        step: 1000,
        style: SliderStyle.OutSet,
      })
        .width('100%')
        .height(28)
        .blockColor(this.theme.tokens.accent)
        .trackColor(this.theme.tokens.accentSoft)
        .selectedColor(this.theme.tokens.accent)
        .trackThickness(3)
        .enabled(this.durationMs > 0)
        .onChange((value: number, mode: SliderChangeMode) => {
          if (mode === SliderChangeMode.Begin) {
            this.dragging = true
            this.clearHold()
            this.dragMs = value
          } else if (mode === SliderChangeMode.Moving) {
            this.dragging = true
            this.dragMs = value
          } else if (mode === SliderChangeMode.End || mode === SliderChangeMode.Click) {
            this.dragging = false
            this.dragMs = value
            this.seekTo(value)
          }
        })
    }
  }
}
