import { formatClock, pageMaxWidth } from 'starbase-core'
import { CinemaTopBar } from '../components/CinemaTopBar'
import { EmptyView } from '../components/EmptyView'
import { Navigator } from '../platform/Navigator'
import { HistoryStore, appHistory, type HistoryRow } from '../store/HistoryStore'
import { resumeHistoryRow } from '../store/PlaybackActions'
import { ThemeStore, appTheme } from '../store/ThemeStore'
import { appUi } from '../store/UiState'

/**
 * 观看记录页：点击任意一条恢复上下文并续播（同一部剧合并为一行，保留原始文件名与集数）。
 * 列表用 Repeat 虚拟滚动，最多 200 行也只渲染屏内条目。
 */
@Entry
@ComponentV2
export struct HistoryPage {
  @Local theme: ThemeStore = appTheme()
  @Local store: HistoryStore = appHistory()
  @Local notice: string = ''

  private rowSubtitle(r: HistoryRow): string {
    const parts: string[] = []
    if (r.episodeName.length > 0) {
      parts.push(r.episodeName)
    }
    if (r.durationMs > 0) {
      parts.push(`${formatClock(r.positionMs)} / ${formatClock(r.durationMs)}`)
    } else if (r.positionMs > 0) {
      parts.push(formatClock(r.positionMs))
    }
    return parts.join(' · ')
  }

  private progressPct(r: HistoryRow): number {
    if (r.durationMs <= 0) {
      return 0
    }
    return Math.min(100, Math.max(0, Math.round((r.positionMs / r.durationMs) * 100)))
  }

  private async resumeRow(r: HistoryRow): Promise<void> {
    this.notice = ''
    const msg = await resumeHistoryRow(this.getUIContext(), r)
    if (msg.length > 0) {
      this.notice = msg
    }
  }

  private async removeRow(key: string): Promise<void> {
    await this.store.remove(key)
  }

  private async clearRows(): Promise<void> {
    await this.store.clearAll()
  }

  build() {
    Column() {
      Column() {
        CinemaTopBar({ title: '观看记录' }) {
          Row({ space: 4 }) {
            if (this.store.rows.length > 0) {
              Text('清空')
                .fontSize(12)
                .fontColor(this.theme.tokens.error)
                .padding({ left: 10, right: 10, top: 8, bottom: 8 })
                .onClick(() => {
                  this.clearRows()
                })
            }
            Text('返回')
              .fontSize(12)
              .fontColor(this.theme.tokens.textSecondary)
              .padding({ left: 10, right: 10, top: 8, bottom: 8 })
              .onClick(() => {
                Navigator.back(this.getUIContext())
              })
          }
        }
        if (this.notice.length > 0) {
          Text(this.notice)
            .fontSize(12)
            .fontColor(this.theme.tokens.textSecondary)
            .width('100%')
            .padding({ left: 16, right: 16, bottom: 4 })
            .onClick(() => {
              this.notice = ''
            })
        }
        if (this.store.rows.length === 0) {
          EmptyView({ message: '还没有观看记录', hint: '播放过的影片会出现在这里' })
        } else {
          List({ space: 8 }) {
            Repeat<HistoryRow>(this.store.rows)
              .each((ri: RepeatItem<HistoryRow>) => {
                ListItem() {
                  this.rowCard(ri.item)
                }
              })
              .key((r: HistoryRow): string => r.key)
              .virtualScroll({ totalCount: this.store.rows.length })
          }
          .width('100%')
          .layoutWeight(1)
          .scrollBar(BarState.Off)
          .padding({ left: 16, right: 16, top: 4, bottom: 16 })
        }
      }
      .width('100%')
      .height('100%')
      .constraintSize({ maxWidth: pageMaxWidth('wide') })
    }
    .width('100%')
    .height('100%')
    .padding({ top: appUi().statusBarHeightVp, bottom: appUi().navBarHeightVp })
    .backgroundColor(this.theme.tokens.bg)
    .alignItems(HorizontalAlign.Center)
  }

  @Builder
  rowCard(r: HistoryRow) {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Column({ space: 3 }) {
          Text(r.title.length > 0 ? r.title : '未命名记录')
            .fontSize(13.5)
            .fontWeight(500)
            .fontColor(this.theme.tokens.textPrimary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          if (this.rowSubtitle(r).length > 0) {
            Text(this.rowSubtitle(r))
              .fontSize(11)
              .fontFeature('"tnum" on')
              .fontColor(this.theme.tokens.textSecondary)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)
        .onClick(() => {
          this.resumeRow(r)
        })
        Text(r.positionMs > 0 && (r.durationMs <= 0 || r.positionMs / r.durationMs < 0.95) ? '续播' : '播放')
          .fontSize(11.5)
          .fontWeight(500)
          .fontColor(this.theme.tokens.accent)
          .padding({ left: 10, right: 10, top: 7, bottom: 7 })
          .borderRadius(8)
          .backgroundColor(this.theme.tokens.accentSoft)
          .onClick(() => {
            this.resumeRow(r)
          })
        Text('删除')
          .fontSize(11.5)
          .fontColor(this.theme.tokens.textSecondary)
          .padding({ left: 8, right: 8, top: 7, bottom: 7 })
          .borderRadius(8)
          .backgroundColor(this.theme.tokens.surfaceElevated)
          .onClick(() => {
            this.removeRow(r.key)
          })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      if (this.progressPct(r) > 0) {
        Row() {
          Row()
            .height(3)
            .width(`${this.progressPct(r)}%`)
            .borderRadius(1.5)
            .backgroundColor(this.theme.tokens.accent)
        }
        .width('100%')
        .height(3)
        .borderRadius(1.5)
        .backgroundColor(this.theme.tokens.accentSoft)
      }
    }
    .width('100%')
    .padding(13)
    .borderRadius(12)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(HorizontalAlign.Start)
  }
}
