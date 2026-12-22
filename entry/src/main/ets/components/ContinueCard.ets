import { Typography } from 'starbase-core'
import { posterCache } from '../platform/PosterCache'
import { ThemeStore, appTheme } from '../store/ThemeStore'

/** 续播卡数据 */
export interface ContinueItem {
  readonly id: string
  readonly title: string
  /** 副信息："第 12 集 · 剩 23 分钟" */
  readonly subtitle: string
  /** 播放进度 0..1 */
  readonly progress: number
  /** 剧照地址；空串 = 只显示海报渐变底 */
  readonly stillUrl: string
}

/**
 * 16:9 续播宽卡（对齐 ContinueWatchingCard.kt）。
 * 底部压暗渐变是必须的：剧照颜色不可控，直接压白字会读不清。
 */
@ComponentV2
export struct ContinueCard {
  @Param @Require item: ContinueItem
  @Param widthVp: number = 240
  @Event onTap: () => void
  @Event onLongPress: () => void
  @Param allowDelete: boolean = false
  @Event onDelete: () => void
  @Local theme: ThemeStore = appTheme()
  @Local stillUri: string = ''

  aboutToAppear(): void {
    this.refreshStill()
  }

  @Monitor('item.stillUrl')
  onStillChange(_monitor: IMonitor): void {
    this.refreshStill()
  }

  private async refreshStill(): Promise<void> {
    const url = this.item.stillUrl
    if (url.length === 0) {
      this.stillUri = ''
      return
    }
    const hit = posterCache().cached(url)
    if (hit.length > 0) {
      this.stillUri = hit
      return
    }
    this.stillUri = ''
    const loaded = await posterCache().load(url)
    if (this.item.stillUrl === url && loaded.length > 0) {
      this.stillUri = loaded
    }
  }

  build() {
    Stack({ alignContent: Alignment.BottomStart }) {
      if (this.stillUri.length > 0) {
        Image(this.stillUri)
          .width('100%')
          .height('100%')
          .objectFit(ImageFit.Cover)
      }
      // 底部压暗：只覆盖下半截
      Column()
        .width('100%')
        .height('100%')
        .linearGradient({
          angle: 180,
          colors: [[this.theme.tokens.scrimTop, 0.42], [this.theme.tokens.scrimBottom, 1]],
        })
      .hitTestBehavior(HitTestMode.Transparent)
      Column({ space: 2 }) {
        Text(this.item.title)
          .fontSize(Typography.cardTitle.size)
          .fontWeight(Typography.cardTitle.weight)
          .fontColor(this.theme.tokens.textPrimary)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Text(this.item.subtitle)
          .fontSize(Typography.badge.size)
          .fontWeight(Typography.badge.weight)
          .fontColor(this.theme.tokens.textPrimary)
          .opacity(0.78)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .alignItems(HorizontalAlign.Start)
      .padding({ left: 11, right: 44, bottom: 14 })
      // 3vp 进度条，贴卡片最底部
      Row() {
        Row()
          .height(3)
          .width(`${Math.round(Math.min(1, Math.max(0, this.item.progress)) * 100)}%`)
          .backgroundColor(this.theme.tokens.accent)
      }
      .width('100%')
      .height(3)
      .backgroundColor(this.theme.tokens.scrimBottom)
      .opacity(0.55)
      .alignItems(VerticalAlign.Top)
      if (this.allowDelete) {
        Text('删除')
          .fontSize(10.5)
          .fontColor(this.theme.tokens.textPrimary)
          .padding({ left: 8, right: 8, top: 4, bottom: 4 })
          .borderRadius(7)
          .backgroundColor(this.theme.tokens.scrimBottom)
          .position({ x: this.widthVp - 6, y: 6 })
          .markAnchor({ x: '100%', y: 0 })
          .onClick(() => {
            this.onDelete()
          })
      }
    }
    .width(this.widthVp)
    .aspectRatio(1.6)
    .borderRadius(10)
    .border({ width: 1, color: this.theme.tokens.border })
    .clip(true)
    .linearGradient({
      angle: 135,
      colors: [[this.theme.tokens.posterGradientStart, 0], [this.theme.tokens.posterGradientEnd, 1]],
    })
    .onClick(() => {
      this.onTap()
    })
    .gesture(LongPressGesture().onAction(() => {
      this.onLongPress()
    }))
  }
}
