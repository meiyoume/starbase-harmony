import { ThemeStore, appTheme } from '../store/ThemeStore'

/** 选集列表的一行数据（文件名与集数徽章由 core 解析后传入） */
export interface EpisodeRowItem {
  /** 稳定键（文件 fid；文件夹加前缀） */
  readonly key: string
  /** 显示名（已去掉集数与扩展名） */
  readonly name: string
  /** 集数徽章文字，如「第205集」「S04E05」；空串 = 无徽章 */
  readonly badge: string
  /** 右侧副信息（文件大小）；文件夹为「文件夹」 */
  readonly subtitle: string
  readonly isFolder: boolean
}

/**
 * 单集/文件夹行（对齐 EpisodeEntryRow）。
 * 集数胶囊固定置前、绝不收缩裁切，文件名再长也不遮挡集数。
 * 注意：行本身是卡片，卡内辅助文字用 textSecondary（深色主题下 textMuted 对比度不足）。
 * 复用由父级 Repeat 虚拟滚动默认开启的节点复用提供，这里不加装饰器。
 */
@ComponentV2
export struct EpisodeRow {
  @Param @Require item: EpisodeRowItem
  @Event onTap: () => void
  @Local theme: ThemeStore = appTheme()

  build() {
    Row() {
      if (this.item.badge.length > 0) {
        Text(this.item.badge)
          .fontSize(11.5)
          .fontWeight(700)
          .fontFeature('"tnum" on')
          .fontColor(this.theme.tokens.onAccent)
          .maxLines(1)
          .padding({ left: 8, right: 8, top: 4, bottom: 4 })
          .borderRadius(7)
          .backgroundColor(this.theme.tokens.accent)
        Blank().width(9)
      } else {
        // 无徽章：文件夹画方框，视频画小圆点
        if (this.item.isFolder) {
          Row()
            .width(14)
            .height(11)
            .borderRadius(2)
            .border({ width: 1.5, color: this.theme.tokens.accent })
        } else {
          Row()
            .width(8)
            .height(8)
            .borderRadius(4)
            .backgroundColor(this.theme.tokens.textSecondary)
        }
        Blank().width(10)
      }
      Text(this.item.name)
        .fontSize(13)
        .lineHeight(18)
        .fontColor(this.theme.tokens.textPrimary)
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
      if (this.item.subtitle.length > 0) {
        Text(this.item.subtitle)
          .fontSize(11)
          .fontFeature('"tnum" on')
          .fontColor(this.theme.tokens.textSecondary)
          .maxLines(1)
          .margin({ left: 8 })
      }
      if (this.item.isFolder) {
        Row()
          .width(6)
          .height(6)
          .margin({ left: 4 })
          .border({ width: { right: 1.5, bottom: 1.5 }, color: this.theme.tokens.textSecondary })
          .rotate({ angle: -45 })
      }
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 11, bottom: 11 })
    .borderRadius(11)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(VerticalAlign.Center)
    .onClick(() => {
      this.onTap()
    })
  }
}
