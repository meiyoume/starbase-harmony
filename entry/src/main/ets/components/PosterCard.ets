import { POSTER_ASPECT, POSTER_BORDER, POSTER_RADIUS, POSTER_TEXT_BLOCK_HEIGHT, Typography } from 'starbase-core'
import { posterCache } from '../platform/PosterCache'
import { ThemeStore, appTheme } from '../store/ThemeStore'

/** 海报卡片的数据输入：豆瓣 / 搜盘 / 历史 / 网盘共用同一个卡片 */
export interface PosterItem {
  readonly id: string
  readonly title: string
  /** 副信息（年份 · 地区 / 更新到第几集）；空串时第二行仍占位，保证行高恒定 */
  readonly subtitle: string
  /** 封面地址；空串 = 显示片名首字 */
  readonly poster: string
  /** 右上角唯一允许的角标文字（如「4K」「多线」），空串不画 */
  readonly badge: string
}

/**
 * 海报卡片：2:3 封面、圆角 10、0.5vp 描边、固定 42vp 文字区（对齐 PosterCard.kt）。
 * 按压缩放 0.97 / 160ms；颜色全部取自主题语义色板。
 */
@ComponentV2
export struct PosterCard {
  @Param @Require item: PosterItem
  @Param compact: boolean = false
  @Event onTap: () => void
  @Local pressed: boolean = false
  @Local theme: ThemeStore = appTheme()
  /** 带 Referer 下载并落盘后的 file:// 路径；空串时显示片名首字 */
  @Local posterUri: string = ''

  aboutToAppear(): void {
    this.refreshPoster()
  }

  @Monitor('item.poster')
  onPosterUrlChange(_monitor: IMonitor): void {
    this.refreshPoster()
  }

  private async refreshPoster(): Promise<void> {
    const url = this.item.poster
    if (url.length === 0) {
      this.posterUri = ''
      return
    }
    const hit = posterCache().cached(url)
    if (hit.length > 0) {
      this.posterUri = hit
      return
    }
    this.posterUri = ''
    const loaded = await posterCache().load(url)
    if (this.item.poster === url && loaded.length > 0) {
      this.posterUri = loaded
    }
  }

  build() {
    Column() {
      Stack({ alignContent: Alignment.TopEnd }) {
        this.cover()
        if (this.item.badge.length > 0) {
          Text(this.item.badge)
            .fontSize(Typography.badge.size)
            .fontWeight(Typography.badge.weight)
            .fontFeature('"tnum" on')
            .fontColor(this.theme.tokens.textPrimary)
            .backgroundColor(this.theme.tokens.scrimBottom)
            .borderRadius(5)
            .padding({ left: 5, right: 5, top: 2, bottom: 2 })
            .margin(6)
            .maxLines(1)
        }
      }
      .width('100%')
      .aspectRatio(POSTER_ASPECT)
      .borderRadius(POSTER_RADIUS)
      .border({ width: POSTER_BORDER, color: this.theme.tokens.border })
      .clip(true)
      .linearGradient({
        angle: 135,
        colors: [[this.theme.tokens.posterGradientStart, 0], [this.theme.tokens.posterGradientEnd, 1]],
      })

      Column() {
        Text(this.item.title)
          .fontSize(12)
          .lineHeight(16)
          .fontColor(this.theme.tokens.textPrimary)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Blank()
          .height(2)
        Text(this.item.subtitle)
          .fontSize(11)
          .lineHeight(14)
          .fontColor(this.theme.tokens.textSecondary)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .width('100%')
      .height(POSTER_TEXT_BLOCK_HEIGHT)
      .padding({ top: 7 })
      .alignItems(HorizontalAlign.Start)
    }
    .width(this.compact ? '100%' : 'auto')
    .scale({ x: this.pressed ? 0.97 : 1, y: this.pressed ? 0.97 : 1 })
    .animation({ duration: 160, curve: Curve.EaseOut })
    .onClick(() => {
      this.onTap()
    })
    .onTouch((e: TouchEvent) => {
      this.pressed = e.type === TouchType.Down
    })
  }

  @Builder
  cover() {
    if (this.posterUri.length > 0) {
      Image(this.posterUri)
        .width('100%')
        .height('100%')
        .objectFit(ImageFit.Cover)
        .alt($r('app.media.app_icon'))
    } else {
      Text(this.item.title.length > 0 ? this.item.title.substring(0, 1) : '·')
        .fontSize(Typography.heroTitle.size)
        .fontWeight(Typography.heroTitle.weight)
        .fontColor(this.theme.tokens.textMuted)
    }
  }
}
