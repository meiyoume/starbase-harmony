import { isCctvPageUrl, type LiveChannel, type LiveLine } from 'starbase-core'
import { CctvWebPlayer } from '../components/CctvWebPlayer'
import { CinemaTopBar } from '../components/CinemaTopBar'
import { EmptyView } from '../components/EmptyView'
import { ErrorView } from '../components/ErrorView'
import { LoadingView } from '../components/LoadingView'
import { appFavorites, liveFavoriteId, type FavoriteItem } from '../store/FavoritesStore'
import { LiveStore, appLive } from '../store/LiveStore'
import { playLiveChannel } from '../store/PlaybackActions'
import { appSettings } from '../store/SettingsStore'
import { ThemeStore, appTheme } from '../store/ThemeStore'
import { UiState, appUi } from '../store/UiState'

/**
 * 直播页：内置 18 套央视 + 可自定义源。
 * 手机为分组胶囊 + 列表 + 多线展开；平板左侧大窗预览（央视页走 ArkWeb 隔离播放器）、右侧频道列表。
 * 进入全屏后在播放器页上下滑即可切台（PlayerPage 内处理）。
 */
@ComponentV2
export struct LivePage {
  @Local theme: ThemeStore = appTheme()
  @Local ui: UiState = appUi()
  @Local store: LiveStore = appLive()
  @Local fav = appFavorites()
  @Local group: string = '全部'
  @Local searchText: string = ''
  @Local selectedId: string = ''
  @Local lineIndex: number = 0
  @Local expandedId: string = ''
  @Local notice: string = ''
  private started: boolean = false

  aboutToAppear(): void {
    if (this.started) {
      return
    }
    this.started = true
    if (appSettings().liveSourceUrl.trim().length > 0 && this.store.customCount === 0) {
      this.store.loadSource()
    }
    this.ensureSelected()
  }

  private isTablet(): boolean {
    return this.ui.widthVp >= 600
  }

  private ensureSelected(): void {
    if (this.selectedId.length > 0) {
      return
    }
    const list = this.store.visibleIn('全部')
    if (list.length > 0) {
      this.selectedId = list[0].id
    }
  }

  private filteredChannels(): LiveChannel[] {
    const q = this.searchText.trim().toLowerCase()
    let base: LiveChannel[]
    if (q.length > 0) {
      base = this.store.visibleIn('全部')
    } else {
      base = this.store.visibleIn(this.group)
    }
    if (q.length === 0) {
      return base
    }
    const out: LiveChannel[] = []
    for (const ch of base) {
      if (ch.name.toLowerCase().indexOf(q) >= 0 || ch.group.toLowerCase().indexOf(q) >= 0) {
        out.push(ch)
      }
    }
    return out
  }

  private selectedChannel(): LiveChannel | null {
    for (const ch of this.store.visibleIn('全部')) {
      if (ch.id === this.selectedId) {
        return ch
      }
    }
    return null
  }

  private lineOf(ch: LiveChannel): LiveLine | null {
    if (ch.lines.length === 0) {
      return null
    }
    const idx = this.lineIndex >= 0 && this.lineIndex < ch.lines.length ? this.lineIndex : 0
    return ch.lines[idx]
  }

  private previewIsCctv(): boolean {
    const ch = this.selectedChannel()
    if (ch === null) {
      return false
    }
    const line = this.lineOf(ch)
    return line !== null && isCctvPageUrl(line.url)
  }

  private previewUrl(): string {
    const ch = this.selectedChannel()
    const line = ch === null ? null : this.lineOf(ch)
    return line === null ? '' : line.url
  }

  private previewName(): string {
    const ch = this.selectedChannel()
    return ch === null ? '' : ch.name
  }

  private isFav(ch: LiveChannel): boolean {
    return this.fav.isFavorite(liveFavoriteId(ch.id))
  }

  private async toggleFav(ch: LiveChannel): Promise<void> {
    const id = liveFavoriteId(ch.id)
    if (this.fav.isFavorite(id)) {
      await this.fav.remove(id)
      this.notice = `已取消收藏 ${ch.name}`
      return
    }
    const line = ch.lines.length > 0 ? ch.lines[0] : null
    const item: FavoriteItem = {
      id: id, kind: 'live', title: ch.name, subtitle: ch.group, poster: ch.logo,
      url: line === null ? '' : line.url, password: '', extra: ch.group, refId: ch.id, savedAt: Date.now(),
    }
    await this.fav.toggle(item)
    this.notice = `已收藏 ${ch.name}`
  }

  private async playLine(ch: LiveChannel, lineIndex: number): Promise<void> {
    this.notice = ''
    const msg = await playLiveChannel(this.getUIContext(), ch, lineIndex)
    if (msg.length > 0) {
      this.notice = msg
    }
  }

  private selectChannel(ch: LiveChannel): void {
    this.selectedId = ch.id
    this.lineIndex = 0
    if (!this.isTablet()) {
      this.playLine(ch, 0)
    }
  }

  private cyclePreviewLine(ch: LiveChannel): void {
    if (ch.lines.length <= 1) {
      return
    }
    this.lineIndex = (this.lineIndex + 1) % ch.lines.length
  }

  private toggleExpanded(ch: LiveChannel): void {
    this.expandedId = this.expandedId === ch.id ? '' : ch.id
  }

  build() {
    Column() {
      CinemaTopBar({ title: '直播' }) {
        Row({ space: 4 }) {
          if (this.notice.length > 0) {
            Text('提示')
              .fontSize(11.5)
              .fontColor(this.theme.tokens.accent)
              .padding({ left: 8, right: 8, top: 6, bottom: 6 })
              .onClick(() => {
                this.notice = ''
              })
          }
          Text(this.store.loading ? '加载中…' : '刷新')
            .fontSize(12)
            .fontColor(this.theme.tokens.textSecondary)
            .padding({ left: 10, right: 10, top: 8, bottom: 8 })
            .onClick(() => {
              this.store.loadSource()
              this.ensureSelected()
            })
        }
      }
      this.searchBar()
      if (this.notice.length > 0) {
        Text(this.notice)
          .fontSize(11.5)
          .fontColor(this.theme.tokens.textSecondary)
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 4 })
          .onClick(() => {
            this.notice = ''
          })
      }
      if (this.isTablet()) {
        Row() {
          Column() {
            this.previewPane()
          }
          .layoutWeight(1)
          .height('100%')
          .padding({ left: 16, right: 8, bottom: 16 })
          Column() {
            this.groupBar()
            this.channelList(true)
          }
          .width(320)
          .height('100%')
          .padding({ right: 12 })
        }
        .width('100%')
        .layoutWeight(1)
      } else {
        this.groupBar()
        this.channelList(false)
      }
    }
    .width('100%')
    .height('100%')
  }

  @Builder
  searchBar() {
    Row({ space: 8 }) {
      TextInput({ text: this.searchText, placeholder: '搜索频道 / 分组' })
        .height(36)
        .layoutWeight(1)
        .fontSize(12.5)
        .fontColor(this.theme.tokens.textPrimary)
        .placeholderFont({ size: 12, color: this.theme.tokens.textSecondary })
        .backgroundColor(this.theme.tokens.surface)
        .border({ width: 0.5, color: this.theme.tokens.border })
        .borderRadius(10)
        .padding({ left: 10, right: 10 })
        .onChange((v: string) => {
          this.searchText = v
        })
      if (this.searchText.length > 0) {
        Text('清除')
          .fontSize(12)
          .fontColor(this.theme.tokens.textSecondary)
          .padding({ left: 8, right: 8, top: 7, bottom: 7 })
          .onClick(() => {
            this.searchText = ''
          })
      }
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 2, bottom: 6 })
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  groupBar() {
    List({ space: 7 }) {
      Repeat<string>(this.store.tabs())
        .each((ri: RepeatItem<string>) => {
          ListItem() {
            Text(ri.item)
              .fontSize(12.5)
              .fontWeight(this.group === ri.item ? 600 : 400)
              .fontColor(this.group === ri.item ? this.theme.tokens.onAccent : this.theme.tokens.textSecondary)
              .padding({ left: 13, right: 13, top: 7, bottom: 7 })
              .borderRadius(18)
              .backgroundColor(this.group === ri.item ? this.theme.tokens.accent : this.theme.tokens.surface)
              .border({ width: 0.5, color: this.theme.tokens.border })
              .onClick(() => {
                this.group = ri.item
                this.expandedId = ''
              })
          }
        })
        .key((g: string): string => g)
        .virtualScroll({ totalCount: this.store.tabs().length })
    }
    .listDirection(Axis.Horizontal)
    .scrollBar(BarState.Off)
    .height(44)
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 4 })
  }

  @Builder
  previewPane() {
    Stack({ alignContent: Alignment.Bottom }) {
      if (this.selectedChannel() !== null) {
        if (this.previewIsCctv()) {
          CctvWebPlayer({
            url: this.previewUrl(),
            channelName: this.previewName(),
          })
        } else {
          Column({ space: 12 }) {
            Text(this.previewName())
              .fontSize(22)
              .fontWeight(700)
              .fontColor(this.theme.tokens.textPrimary)
            Text('自定义直播线路将在全屏播放器中打开')
              .fontSize(12)
              .fontColor(this.theme.tokens.textSecondary)
            Text('进入全屏播放')
              .fontSize(13)
              .fontWeight(600)
              .fontColor(this.theme.tokens.onAccent)
              .padding({ left: 18, right: 18, top: 9, bottom: 9 })
              .borderRadius(19)
              .backgroundColor(this.theme.tokens.accent)
              .onClick(() => {
                const ch = this.selectedChannel()
                if (ch !== null) {
                  this.playLine(ch, this.lineIndex)
                }
              })
          }
          .width('100%')
          .height('100%')
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center)
        }
      } else {
        EmptyView({ message: '选择右侧频道开始预览', hint: '' })
      }
      if (this.selectedChannel() !== null) {
        this.previewOverlay(this.selectedChannel() as LiveChannel)
      }
    }
    .width('100%')
    .height('100%')
    .borderRadius(14)
    .clip(true)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
  }

  @Builder
  previewOverlay(ch: LiveChannel) {
    Row({ space: 8 }) {
      Column({ space: 1 }) {
        Text(ch.name)
          .fontSize(13)
          .fontWeight(600)
          .fontColor(this.theme.tokens.textPrimary)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Text(ch.group)
          .fontSize(10.5)
          .fontColor(this.theme.tokens.textSecondary)
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      if (ch.lines.length > 1) {
        Text(`线路 ${Math.min(this.lineIndex + 1, ch.lines.length)}/${ch.lines.length}`)
          .fontSize(11)
          .fontColor(this.theme.tokens.textPrimary)
          .padding({ left: 9, right: 9, top: 6, bottom: 6 })
          .borderRadius(8)
          .backgroundColor(this.theme.tokens.scrimBottom)
          .onClick(() => {
            this.cyclePreviewLine(ch)
          })
      }
      Text('全屏播放')
        .fontSize(11.5)
        .fontWeight(600)
        .fontColor(this.theme.tokens.onAccent)
        .padding({ left: 11, right: 11, top: 7, bottom: 7 })
        .borderRadius(15)
        .backgroundColor(this.theme.tokens.accent)
        .onClick(() => {
          this.playLine(ch, this.lineIndex)
        })
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 10, bottom: 12 })
    .backgroundColor(this.theme.tokens.scrimBottom)
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  channelList(tablet: boolean) {
    if (this.store.loading && this.store.customCount === 0 && this.store.tabs().length <= 2 && this.searchText.length === 0) {
      LoadingView()
    } else if (this.store.error.length > 0) {
      Column() {
        ErrorView({ message: this.store.error, onRetry: () => {
          this.store.loadSource()
        } })
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 8 })
    } else if (this.filteredChannels().length === 0) {
      EmptyView({
        message: this.searchText.length > 0 ? '没有匹配的频道' : '这个分组没有频道',
        hint: this.searchText.length > 0 ? '换个台名或分组关键词' : '换一个分组看看',
      })
    } else {
      List({ space: 6 }) {
        Repeat<LiveChannel>(this.filteredChannels())
          .each((ri: RepeatItem<LiveChannel>) => {
            ListItem() {
              this.channelItem(ri.item, tablet)
            }
          })
          .key((ch: LiveChannel): string => ch.id)
          .virtualScroll({ totalCount: this.filteredChannels().length })
      }
      .scrollBar(BarState.Off)
      .layoutWeight(1)
      .width('100%')
      .padding({ left: tablet ? 0 : 16, right: tablet ? 0 : 16, bottom: 16 })
      .onReachEnd(() => {
        this.ensureSelected()
      })
    }
  }

  @Builder
  channelItem(ch: LiveChannel, tablet: boolean) {
    Column({ space: 6 }) {
      Row({ space: 8 }) {
        Column({ space: 2 }) {
          Text(ch.name)
            .fontSize(13.5)
            .fontWeight(500)
            .fontColor(this.selectedId === ch.id ? this.theme.tokens.accent : this.theme.tokens.textPrimary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Row({ space: 7 }) {
            Text(ch.group)
              .fontSize(10.5)
              .fontColor(this.theme.tokens.textSecondary)
              .maxLines(1)
            if (ch.lines.length > 1) {
              Text(`多线 ${ch.lines.length}`)
                .fontSize(10.5)
                .fontColor(this.theme.tokens.textSecondary)
                .maxLines(1)
            }
          }
        }
        .alignItems(HorizontalAlign.Start)
        .layoutWeight(1)
        .onClick(() => {
          this.selectChannel(ch)
        })
        if (ch.lines.length > 1) {
          Text(this.expandedId === ch.id ? '收起' : '线路')
            .fontSize(10.5)
            .fontColor(this.theme.tokens.textSecondary)
            .padding({ left: 8, right: 8, top: 12, bottom: 12 })
            .onClick(() => {
              this.toggleExpanded(ch)
            })
        }
        Text(this.isFav(ch) ? '★' : '☆')
          .fontSize(16)
          .fontColor(this.isFav(ch) ? this.theme.tokens.accent : this.theme.tokens.textSecondary)
          .padding({ left: 8, right: 8, top: 8, bottom: 8 })
          .onClick(() => {
            this.toggleFav(ch)
          })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      if (this.expandedId === ch.id && ch.lines.length > 1) {
        Row({ space: 6 }) {
          ForEach(ch.lines, (line: LiveLine, idx: number) => {
            Text(`线路 ${idx + 1}`)
              .fontSize(11)
              .fontColor(idx === 0 ? this.theme.tokens.accent : this.theme.tokens.textSecondary)
              .padding({ left: 9, right: 9, top: 5, bottom: 5 })
              .borderRadius(7)
              .backgroundColor(this.theme.tokens.surfaceElevated)
              .border({ width: 0.5, color: this.theme.tokens.border })
              .onClick(() => {
                this.selectedId = ch.id
                this.lineIndex = idx
                this.playLine(ch, idx)
              })
          }, (line: LiveLine, idx: number): string => `${idx}-${line.url}`)
        }
        .width('100%')
        .padding({ left: 0, right: 0, bottom: 2 })
      }
    }
    .width('100%')
    .height(this.expandedId === ch.id && ch.lines.length > 1 ? 88 : 54)
    .padding({ left: 12, right: 8, top: 4, bottom: 4 })
    .borderRadius(10)
    .backgroundColor(this.selectedId === ch.id ? this.theme.tokens.accentSoft : this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(HorizontalAlign.Start)
  }
}
