import { ThemeStore, appTheme } from '../store/ThemeStore'
import { SkeletonBlock, skeletonPulse, type SkeletonPulse } from './SkeletonBlock'

/**
 * 首页海报网格的骨架：按列数铺满一屏。
 * 这里用 ForEach 是有意的：骨架是列×行的固定占位（≤ 24 个），不滚动、不增长、不来自数据源，
 * 不属于"长列表"；真实内容列表一律 Repeat 虚拟滚动。
 * 本组件是骨架呼吸的宿主：出现时启动共享定时器，销毁时释放。
 */
@ComponentV2
export struct PosterGridSkeleton {
  @Param columns: number = 3
  @Param rows: number = 4
  /** 内容区宽度（vp），用于按 2:3 算出封面占位高度 */
  @Param contentWidthVp: number = 360
  @Local theme: ThemeStore = appTheme()
  private pulse: SkeletonPulse = skeletonPulse()

  aboutToAppear(): void {
    this.pulse.start()
  }

  aboutToDisappear(): void {
    this.pulse.stop()
  }

  /** 封面占位高度：列宽 × 3/2 */
  private coverHeight(): number {
    const side = 16
    const gaps = 10 * (this.columns - 1)
    const colWidth = Math.max(80, (this.contentWidthVp - side * 2 - gaps) / this.columns)
    return Math.round((colWidth * 3) / 2)
  }

  build() {
    Grid() {
      ForEach(this.ids(), (id: string) => {
        GridItem() {
          Column({ space: 8 }) {
            SkeletonBlock({ blockHeight: this.coverHeight(), radius: 10 })
            SkeletonBlock({ blockWidth: '80%', blockHeight: 12 })
            SkeletonBlock({ blockWidth: '50%', blockHeight: 10 })
          }
        }
      }, (id: string): string => id)
    }
    .columnsTemplate(this.template())
    .columnsGap(10)
    .rowsGap(16)
    .padding(16)
  }

  private ids(): string[] {
    const out: string[] = []
    const n = this.columns * this.rows
    for (let i = 0; i < n; i++) {
      out.push(`skeleton-${i.toString()}`)
    }
    return out
  }

  private template(): string {
    let t = ''
    for (let i = 0; i < this.columns; i++) {
      t += '1fr '
    }
    return t.trim()
  }
}
