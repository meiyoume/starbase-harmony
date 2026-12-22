import {
  DOUBAN_CATEGORIES, decodeSyncInvite, formatClock, formatEpisodeLabel, remainingLabel,
  type DoubanCategory, type DoubanItem, type SyncMedia,
} from 'starbase-core'
import { CinemaTopBar, SearchTriggerPill } from '../components/CinemaTopBar'
import { ContinueCard, type ContinueItem } from '../components/ContinueCard'
import { EmptyView } from '../components/EmptyView'
import { ErrorView } from '../components/ErrorView'
import { MoviePanSheet } from '../components/MoviePanSheet'
import { PosterCard, type PosterItem } from '../components/PosterCard'
import { PosterGridSkeleton } from '../components/Skeleton'
import { Navigator } from '../platform/Navigator'
import { readClipboardText } from '../platform/SystemBridge'
import { ThemeStore, appTheme } from '../store/ThemeStore'
import { DiscoverStore, appDiscover, type DiscoverSection } from '../store/DiscoverStore'
import { appHistory, type HistoryRow } from '../store/HistoryStore'
import { openMediaFromSync, resumeHistoryRow } from '../store/PlaybackActions'
import { appSettings } from '../store/SettingsStore'
import { SyncStore, appSync } from '../store/SyncStore'
import { UiState, appUi } from '../store/UiState'

/** 豆瓣条目 → 海报卡数据（年份 · 地区作副信息，评分作角标） */
export function posterOf(item: DoubanItem): PosterItem {
  const meta: string[] = []
  if (item.year.length > 0) {
    meta.push(item.year)
  }
  if (item.region.length > 0) {
    meta.push(item.region)
  }
  const p: PosterItem = {
    id: item.id,
    title: item.title,
    subtitle: meta.join(' · '),
    poster: item.poster,
    badge: item.score > 0 ? item.score.toFixed(1) : '',
  }
  return p
}

/**
 * 首页 = 搜片中心：一起看快捷状态栏 + 继续观看横排 + 豆瓣分类海报墙。
 * 点海报打开自适应选源弹层 MoviePanSheet，自动流式搜盘并选源起播。
 */
@ComponentV2
export struct HomePage {
  @Local theme: ThemeStore = appTheme()
  @Local ui: UiState = appUi()
  @Local store: DiscoverStore = appDiscover()
  @Local activeId: string = DOUBAN_CATEGORIES[0].id
  @Local sheetShow: boolean = false
  @Local sheetTitle: string = ''
  @Local sheetPoster: string = ''
  @Local notice: string = ''
  @Local sync: SyncStore = appSync()
  private started: boolean = false

  aboutToAppear(): void {
    if (this.started) {
      return
    }
    this.started = true
    this.loadActive(false)
  }

  private async loadActive(force: boolean): Promise<void> {
    await this.store.load(this.activeId, force)
  }

  private async switchCategory(id: string): Promise<void> {
    this.activeId = id
    await this.store.load(id, false)
  }

  private async openSearch(): Promise<void> {
    const params: Record<string, Object> = {}
    await Navigator.push(this.getUIContext(), 'pages/SearchPage', params)
  }

  private async openSyncManage(): Promise<void> {
    const params: Record<string, Object> = {}
    await Navigator.push(this.getUIContext(), 'pages/SyncManagePage', params)
  }

  /** 一键加入：剪贴板里有合法邀请口令就直接绑定，否则进管理页手动粘贴 */
  private async quickJoin(): Promise<void> {
    const raw = await readClipboardText()
    const text = raw.trim()
    if (decodeSyncInvite(text) !== null) {
      const current = appSettings().nickname.trim()
      const nick = current.length > 0 ? current : '鸿蒙用户'
      if (current.length === 0) {
        await appSettings().setNickname(nick)
      }
      const ok = this.sync.bind(text, nick)
      this.notice = ok ? '已识别剪贴板邀请，正在连接房间…' : '剪贴板口令无效'
      return
    }
    this.openSyncManage()
  }

  private openMovie(item: DoubanItem): void {
    this.sheetTitle = item.title
    this.sheetPoster = item.poster
    this.sheetShow = true
  }

  private async followPeer(): Promise<void> {
    const pw = this.sync.state.peerWatching
    const media: SyncMedia | null = pw === null ? null : pw.media
    if (media === null) {
      this.notice = '对方尚未同步具体片源'
      return
    }
    const msg = await openMediaFromSync(this.getUIContext(), media)
    if (msg.length > 0) {
      this.notice = msg
    }
  }

  private async resumeRow(row: HistoryRow): Promise<void> {
    const msg = await resumeHistoryRow(this.getUIContext(), row)
    if (msg.length > 0) {
      this.notice = msg
    }
  }

  private async removeRow(key: string): Promise<void> {
    await appHistory().remove(key)
  }

  private continueRows(): HistoryRow[] {
    const out: HistoryRow[] = []
    for (const r of appHistory().rows) {
      if (r.positionMs <= 0) {
        continue
      }
      if (r.durationMs > 0 && r.positionMs / r.durationMs >= 0.95) {
        continue
      }
      out.push(r)
      if (out.length >= 12) {
        break
      }
    }
    return out
  }

  private continueItemOf(r: HistoryRow): ContinueItem {
    const parts: string[] = []
    if (r.episodeName.length > 0) {
      parts.push(formatEpisodeLabel(r.episodeName, 0))
    }
    parts.push(r.durationMs > 0 ? remainingLabel(r.positionMs, r.durationMs) : formatClock(r.positionMs))
    const progress = r.durationMs > 0 ? Math.min(1, Math.max(0, r.positionMs / r.durationMs)) : 0
    const item: ContinueItem = {
      id: r.key, title: r.title, subtitle: parts.join(' · '), progress: progress, stillUrl: r.poster,
    }
    return item
  }

  private syncStatusText(): string {
    const s = this.sync.state
    if (!s.bound) {
      return '未绑定 · 粘贴口令即可和电脑/安卓同步'
    }
    if (s.connection === 'connected') {
      const count = s.snapshot.members.length
      const peer = s.peerNickname.length > 0 ? s.peerNickname : '对方'
      if (count > 1) {
        return `已连接 · ${peer} 在线（${count} 人）`
      }
      return '已连接 · 等待对方加入房间'
    }
    if (s.connection === 'connecting') {
      return '正在连接房间…'
    }
    if (s.connection === 'reconnecting') {
      return '连接中断，正在重连…'
    }
    if (s.connection === 'auth_failed') {
      return '口令失效，请重新绑定'
    }
    return '已绑定 · 点击进入管理并连接'
  }

  private peerWatchingTitle(): string {
    const pw = this.sync.state.peerWatching
    if (pw === null) {
      return ''
    }
    if (pw.title.length > 0) {
      return pw.title
    }
    return pw.media !== null && pw.media.kind === 'live_channel' ? pw.media.channelName : ''
  }

  @Computed
  get active(): DiscoverSection {
    const s = this.store.sectionOf(this.activeId)
    if (s !== null) {
      return s
    }
    const fallback: DiscoverSection = {
      id: this.activeId, label: '', items: [], stale: false, failed: false, hasMore: false, loadingMore: false, error: '',
    }
    return fallback
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Column() {
        CinemaTopBar({ title: '影院' }) {
          SearchTriggerPill({ onTap: () => {
            this.openSearch()
          } })
        }
        this.syncBar()
        if (this.notice.length > 0) {
          Text(this.notice)
            .fontSize(11.5)
            .fontColor(this.theme.tokens.textSecondary)
            .width('100%')
            .padding({ left: this.ui.layout().hPad, right: this.ui.layout().hPad, bottom: 4 })
            .onClick(() => {
              this.notice = ''
            })
        }
        this.categoryBar()
        if (this.continueRows().length > 0) {
          this.continueSection()
        }
        if (this.store.initialLoading) {
          PosterGridSkeleton({ columns: this.ui.layout().gridColumns, rows: 4, contentWidthVp: this.ui.widthVp })
        } else if (this.active.error.length > 0) {
          ErrorView({ message: this.active.error, onRetry: () => {
            this.loadActive(true)
          } })
        } else if (this.active.items.length === 0) {
          EmptyView({ message: '暂时没有内容', hint: this.active.failed ? '豆瓣暂时限制了访问，稍后再试' : '' })
        } else {
          this.grid(this.active)
        }
      }
      .width('100%')
      .height('100%')
      if (this.sheetShow) {
        MoviePanSheet({
          title: this.sheetTitle,
          poster: this.sheetPoster,
          onClose: () => {
            this.sheetShow = false
          },
        })
      }
    }
    .width('100%')
    .height('100%')
  }

  @Builder
  syncBar() {
    Column({ space: 7 }) {
      Row({ space: 10 }) {
        Column({ space: 2 }) {
          Text('一起看')
            .fontSize(13)
            .fontWeight(600)
            .fontColor(this.theme.tokens.textPrimary)
          Text(this.syncStatusText())
            .fontSize(11)
            .fontColor(this.theme.tokens.textSecondary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        if (!this.sync.state.bound) {
          Text('一键加入')
            .fontSize(11.5)
            .fontWeight(600)
            .fontColor(this.theme.tokens.onAccent)
            .padding({ left: 12, right: 12, top: 7, bottom: 7 })
            .borderRadius(16)
            .backgroundColor(this.theme.tokens.accent)
            .onClick(() => {
              this.quickJoin()
            })
        } else {
          Text('管理')
            .fontSize(11.5)
            .fontColor(this.theme.tokens.textSecondary)
            .padding({ left: 12, right: 12, top: 7, bottom: 7 })
            .borderRadius(16)
            .backgroundColor(this.theme.tokens.surfaceElevated)
            .border({ width: 0.5, color: this.theme.tokens.border })
            .onClick(() => {
              this.openSyncManage()
            })
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      if (this.peerWatchingTitle().length > 0) {
        Row({ space: 8 }) {
          Text(`对方正在看《${this.peerWatchingTitle()}》`)
            .fontSize(11.5)
            .fontColor(this.theme.tokens.textSecondary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
          Text('跟随观看')
            .fontSize(11.5)
            .fontWeight(600)
            .fontColor(this.theme.tokens.accent)
            .padding({ left: 10, right: 10, top: 6, bottom: 6 })
            .borderRadius(8)
            .backgroundColor(this.theme.tokens.accentSoft)
            .onClick(() => {
              this.followPeer()
            })
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
      }
    }
    .width('100%')
    .padding({ left: this.ui.layout().hPad, right: this.ui.layout().hPad, top: 4, bottom: 6 })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  continueSection() {
    Column({ space: 6 }) {
      Row() {
        Text('继续观看')
          .fontSize(14)
          .fontWeight(600)
          .fontColor(this.theme.tokens.textPrimary)
        Blank()
        Text('全部记录')
          .fontSize(11.5)
          .fontColor(this.theme.tokens.textSecondary)
          .padding({ left: 8, right: 8, top: 4, bottom: 4 })
          .onClick(() => {
            Navigator.push(this.getUIContext(), 'pages/HistoryPage', {})
          })
      }
      .width('100%')
      List({ space: 10 }) {
        Repeat<HistoryRow>(this.continueRows())
          .each((ri: RepeatItem<HistoryRow>) => {
            ListItem() {
              ContinueCard({
                item: this.continueItemOf(ri.item),
                widthVp: 220,
                allowDelete: true,
                onTap: () => {
                  this.resumeRow(ri.item)
                },
                onLongPress: () => {},
                onDelete: () => {
                  this.removeRow(ri.item.key)
                },
              })
            }
          })
          .key((r: HistoryRow): string => r.key)
          .virtualScroll({ totalCount: this.continueRows().length })
      }
      .listDirection(Axis.Horizontal)
      .scrollBar(BarState.Off)
      .height(150)
      .width('100%')
    }
    .width('100%')
    .padding({ left: this.ui.layout().hPad, right: this.ui.layout().hPad, bottom: 4 })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  categoryBar() {
    List({ space: 7 }) {
      Repeat<DoubanCategory>(DOUBAN_CATEGORIES.slice())
        .each((ri: RepeatItem<DoubanCategory>) => {
          ListItem() {
            Text(ri.item.label)
              .fontSize(13)
              .fontWeight(this.activeId === ri.item.id ? 600 : 400)
              .fontColor(this.activeId === ri.item.id ? this.theme.tokens.onAccent : this.theme.tokens.textSecondary)
              .padding({ left: 14, right: 14, top: 8, bottom: 8 })
              .borderRadius(19)
              .backgroundColor(this.activeId === ri.item.id ? this.theme.tokens.accent : this.theme.tokens.surface)
              .border({ width: 0.5, color: this.theme.tokens.border })
              .onClick(() => {
                this.switchCategory(ri.item.id)
              })
          }
        })
        .key((c: DoubanCategory): string => c.id)
        .virtualScroll({ totalCount: DOUBAN_CATEGORIES.length })
    }
    .listDirection(Axis.Horizontal)
    .scrollBar(BarState.Off)
    .height(44)
    .width('100%')
    .padding({ left: this.ui.layout().hPad, right: this.ui.layout().hPad, top: 4, bottom: 4 })
  }

  /** 海报网格：List 按列数排成多列，Repeat 虚拟滚动只渲染屏幕内的卡片 */
  @Builder
  grid(section: DiscoverSection) {
    List({ space: 10 }) {
      Repeat<DoubanItem>(section.items)
        .each((ri: RepeatItem<DoubanItem>) => {
          ListItem() {
            PosterCard({ item: posterOf(ri.item), onTap: () => {
              this.openMovie(ri.item)
            } })
          }
        })
        .key((item: DoubanItem): string => item.id)
        .virtualScroll({ totalCount: section.items.length })
    }
    .lanes(this.ui.layout().gridColumns)
    .alignListItem(ListItemAlign.Start)
    .scrollBar(BarState.Off)
    .layoutWeight(1)
    .width('100%')
    .padding({ left: this.ui.layout().hPad, right: this.ui.layout().hPad, top: 8, bottom: 16 })
    .onReachEnd(() => {
      this.store.loadMore(section.id)
    })
  }
}
