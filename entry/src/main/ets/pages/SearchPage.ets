import {
  PAN_HOT_KEYWORDS, decodeSyncInvite, parseQuarkShare,
  type PanResource, type QuarkShareRef,
} from 'starbase-core'
import { CinemaTopBar } from '../components/CinemaTopBar'
import { EmptyView } from '../components/EmptyView'
import { ErrorView } from '../components/ErrorView'
import { LoadingView } from '../components/LoadingView'
import { Navigator } from '../platform/Navigator'
import type { EpisodeOption } from '../platform/PlayRoute'
import { writeClipboardText } from '../platform/SystemBridge'
import { FavoritesStore, appFavorites, vodFavoriteId, type FavoriteItem } from '../store/FavoritesStore'
import { appHistory } from '../store/HistoryStore'
import { PanStore, appPan } from '../store/PanStore'
import { loadShareVideos, playShareEntry, saveShareToDrive } from '../store/PlaybackActions'
import { appSettings } from '../store/SettingsStore'
import { appSync } from '../store/SyncStore'
import { ThemeStore, appTheme } from '../store/ThemeStore'
import { appUi } from '../store/UiState'

/**
 * 搜盘页：热词 + 搜索框 + 流式聚合结果。
 * 结果卡支持直接转存播放、多集选集、收藏、存网盘、复制；
 * 输入框也能直接粘贴夸克分享链接或 STARBASE-SYNC:// 一起看口令。
 */
@Entry
@ComponentV2
export struct SearchPage {
  @Local theme: ThemeStore = appTheme()
  @Local store: PanStore = appPan()
  @Local fav: FavoritesStore = appFavorites()
  @Local keyword: string = ''
  @Local hint: string = ''
  @Local busyUrl: string = ''
  @Local triedIds: string[] = []
  @Local episodes: EpisodeOption[] = []
  @Local sharePwdId: string = ''
  @Local sharePasscode: string = ''
  @Local shareTitle: string = ''

  private requireQuery(): string {
    return this.keyword.trim()
  }

  private doSearch(): void {
    const q = this.requireQuery()
    if (q.length === 0) {
      this.hint = '请输入关键词，或粘贴夸克分享链接 / 一起看口令'
      return
    }
    if (decodeSyncInvite(q) !== null) {
      this.bindInvite(q)
      return
    }
    const ref = parseQuarkShare(q)
    if (ref !== null) {
      this.openPastedShare(ref)
      return
    }
    this.hint = ''
    this.episodes = []
    this.store.search(q)
  }

  private pickKeyword(k: string): void {
    this.keyword = k
    this.hint = ''
    this.episodes = []
    this.store.search(k)
  }

  private retry(): void {
    const q = this.store.query.trim().length > 0 ? this.store.query.trim() : this.requireQuery()
    if (q.length > 0) {
      this.store.search(q, true)
    }
  }

  private async bindInvite(raw: string): Promise<void> {
    const current = appSettings().nickname.trim()
    const nick = current.length > 0 ? current : '鸿蒙用户'
    if (current.length === 0) {
      await appSettings().setNickname(nick)
    }
    const ok = appSync().bind(raw, nick)
    this.hint = ok ? '已识别一起看邀请，正在连接房间…' : '邀请口令无法识别或缺少房间信息'
  }

  private refOfResource(r: PanResource): QuarkShareRef | null {
    const raw = r.password.length > 0 ? `${r.url} 提取码 ${r.password}` : r.url
    const parsed = parseQuarkShare(raw)
    return parsed !== null ? parsed : parseQuarkShare(r.url)
  }

  private async openPastedShare(ref: QuarkShareRef): Promise<void> {
    if (this.busyUrl.length > 0) {
      return
    }
    this.busyUrl = 'paste'
    this.hint = '正在解析分享目录…'
    const pass = ref.passcode ?? ''
    const title = ref.title !== null && ref.title.length > 0 ? ref.title : '夸克分享'
    try {
      const res = await loadShareVideos(ref.pwdId, pass)
      if (res.episodes.length === 0) {
        this.hint = '这条分享里没有可播放的视频'
      } else if (res.episodes.length === 1) {
        this.hint = '正在转存到「星幕临时影院」并起播…'
        const err = await playShareEntry(this.getUIContext(), ref.pwdId, pass, title, res.episodes, 0, '')
        this.hint = err
      } else {
        this.sharePwdId = ref.pwdId
        this.sharePasscode = pass
        this.shareTitle = title
        this.episodes = res.episodes
        this.hint = ''
      }
    } catch (e) {
      this.hint = (e as Error).message
    }
    this.busyUrl = ''
  }

  private openResourceTitle(r: PanResource): string {
    return r.title.length > 0 ? r.title : (this.store.query.length > 0 ? this.store.query : '夸克分享')
  }

  private async openResource(r: PanResource): Promise<void> {
    if (this.busyUrl.length > 0) {
      return
    }
    if (this.triedIds.indexOf(r.shareId) < 0) {
      this.triedIds = this.triedIds.concat([r.shareId])
    }
    const ref = this.refOfResource(r)
    if (ref === null) {
      this.hint = '这条结果没有可识别的夸克分享链接，可复制后手动打开'
      return
    }
    this.busyUrl = r.url
    this.hint = '正在解析分享目录…'
    const pass = ref.passcode ?? ''
    const title = this.openResourceTitle(r)
    try {
      const res = await loadShareVideos(ref.pwdId, pass)
      if (res.episodes.length === 0) {
        this.hint = '这条分享里没有可播放的视频'
      } else if (res.episodes.length === 1) {
        this.hint = '正在转存到「星幕临时影院」并起播…'
        const err = await playShareEntry(this.getUIContext(), ref.pwdId, pass, title, res.episodes, 0, '')
        this.hint = err
      } else {
        this.sharePwdId = ref.pwdId
        this.sharePasscode = pass
        this.shareTitle = title
        this.episodes = res.episodes
        this.hint = ''
      }
    } catch (e) {
      this.hint = (e as Error).message
    }
    this.busyUrl = ''
  }

  private async playEpisode(index: number): Promise<void> {
    if (this.busyUrl.length > 0 || index < 0 || index >= this.episodes.length) {
      return
    }
    this.busyUrl = 'episode'
    this.hint = '正在转存到「星幕临时影院」并起播…'
    const err = await playShareEntry(
      this.getUIContext(), this.sharePwdId, this.sharePasscode, this.shareTitle, this.episodes, index, '',
    )
    this.busyUrl = ''
    if (err.length > 0) {
      this.hint = err
      return
    }
    this.episodes = []
    this.sharePwdId = ''
    this.sharePasscode = ''
    this.shareTitle = ''
    this.hint = ''
  }

  private backToResults(): void {
    this.episodes = []
    this.sharePwdId = ''
    this.sharePasscode = ''
    this.shareTitle = ''
    this.hint = ''
  }

  private favIdOf(r: PanResource): string {
    const ref = this.refOfResource(r)
    return vodFavoriteId(ref !== null ? ref.pwdId : r.shareId)
  }

  private async toggleFavorite(r: PanResource): Promise<void> {
    const ref = this.refOfResource(r)
    if (ref === null) {
      this.hint = '这条结果没有可识别的夸克分享链接'
      return
    }
    const id = vodFavoriteId(ref.pwdId)
    if (this.fav.isFavorite(id)) {
      await this.fav.remove(id)
      this.hint = '已取消收藏'
      return
    }
    const sub = r.badges.length > 0 ? `${r.source} · ${r.badges.join(' ')}` : r.source
    const item: FavoriteItem = {
      id: id, kind: 'vod', title: this.openResourceTitle(r), subtitle: sub, poster: '',
      url: r.url, password: r.password, extra: r.source, refId: ref.pwdId, savedAt: Date.now(),
    }
    await this.fav.toggle(item)
    this.hint = '已收藏到「我的收藏」'
  }

  private async saveToDrive(r: PanResource): Promise<void> {
    if (this.busyUrl.length > 0) {
      return
    }
    const ref = this.refOfResource(r)
    if (ref === null) {
      this.hint = '这条结果没有可识别的夸克分享链接'
      return
    }
    this.busyUrl = r.url
    this.hint = '正在转存到「星幕收藏夹」…'
    const pass = ref.passcode ?? ''
    try {
      const res = await loadShareVideos(ref.pwdId, pass)
      this.hint = await saveShareToDrive(ref.pwdId, pass, res.entries)
    } catch (e) {
      this.hint = (e as Error).message
    }
    this.busyUrl = ''
  }

  private async copyLink(r: PanResource): Promise<void> {
    const link = r.password.length > 0 ? `${r.url} 提取码 ${r.password}` : r.url
    try {
      await writeClipboardText(link)
      this.hint = '已复制链接与提取码'
    } catch (e) {
      this.hint = '复制失败，请长按链接手动复制'
    }
  }

  private isTried(r: PanResource): boolean {
    return this.triedIds.indexOf(r.shareId) >= 0
  }

  private isWatched(r: PanResource): boolean {
    return appHistory().findByKey(`quark:share:${r.shareId}`) !== null
  }

  private summaryText(): string {
    const r = this.store.result
    if (r === null) {
      return ''
    }
    const still = r.searchingCount
    const base = `${r.items.length} 条结果`
    if (still > 0) {
      return `${base} · 还有 ${still} 个源搜索中`
    }
    return `${base} · ${r.cached ? '来自缓存' : '搜索完成'}`
  }

  build() {
    Column() {
      CinemaTopBar({ title: this.episodes.length > 0 ? '选择集数' : '搜盘' }) {
        Text('返回')
          .fontSize(12)
          .fontColor(this.theme.tokens.textSecondary)
          .padding({ left: 10, right: 10, top: 8, bottom: 8 })
          .onClick(() => {
            if (this.episodes.length > 0) {
              this.backToResults()
            } else {
              Navigator.back(this.getUIContext())
            }
          })
      }
      if (this.episodes.length > 0) {
        this.episodePicker()
      } else {
        this.searchBar()
        this.hotBar()
        if (this.hint.length > 0) {
          Text(this.hint)
            .fontSize(11.5)
            .fontColor(this.theme.tokens.textSecondary)
            .width('100%')
            .padding({ left: 16, right: 16, bottom: 4 })
        }
        if (this.store.loading && this.store.items().length === 0) {
          LoadingView({ boxHeight: 180 })
        } else if (this.store.error.length > 0) {
          Column() {
            ErrorView({ message: this.store.error, onRetry: () => {
              this.retry()
            } })
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 8 })
        } else if (this.store.result === null) {
          EmptyView({ message: '输入片名开始搜盘', hint: '也可直接粘贴夸克分享链接或一起看口令' })
        } else if (this.store.items().length === 0) {
          if (this.store.loading) {
            LoadingView({ boxHeight: 140 })
          } else {
            EmptyView({ message: '没有找到相关资源', hint: '换个关键词，或点上面的热词试试' })
          }
        } else {
          this.resultHeader()
          this.resultList()
        }
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.theme.tokens.bg)
    .padding({ top: appUi().statusBarHeightVp, bottom: appUi().navBarHeightVp })
  }

  @Builder
  searchBar() {
    Row({ space: 8 }) {
      TextInput({ text: this.keyword, placeholder: '片名 / 夸克分享链接 / 一起看口令' })
        .height(38)
        .layoutWeight(1)
        .fontSize(13)
        .fontColor(this.theme.tokens.textPrimary)
        .placeholderFont({ size: 12 })
        .placeholderColor(this.theme.tokens.textSecondary)
        .backgroundColor(this.theme.tokens.surface)
        .border({ width: 0.5, color: this.theme.tokens.border })
        .borderRadius(10)
        .padding({ left: 11, right: 11 })
        .onChange((v: string) => {
          this.keyword = v
        })
        .onSubmit(() => {
          this.doSearch()
        })
      Text('搜索')
        .fontSize(13)
        .fontWeight(600)
        .fontColor(this.theme.tokens.onAccent)
        .padding({ left: 16, right: 16, top: 10, bottom: 10 })
        .borderRadius(19)
        .backgroundColor(this.theme.tokens.accent)
        .onClick(() => {
          this.doSearch()
        })
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 8 })
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  hotBar() {
    List({ space: 7 }) {
      Repeat<string>(PAN_HOT_KEYWORDS.slice())
        .each((ri: RepeatItem<string>) => {
          ListItem() {
            Text(ri.item)
              .fontSize(12)
              .fontColor(this.theme.tokens.textSecondary)
              .padding({ left: 12, right: 12, top: 7, bottom: 7 })
              .borderRadius(17)
              .backgroundColor(this.theme.tokens.surface)
              .border({ width: 0.5, color: this.theme.tokens.border })
              .onClick(() => {
                this.pickKeyword(ri.item)
              })
          }
        })
        .key((k: string): string => k)
        .virtualScroll({ totalCount: PAN_HOT_KEYWORDS.length })
    }
    .listDirection(Axis.Horizontal)
    .scrollBar(BarState.Off)
    .height(42)
    .width('100%')
    .padding({ left: 16, right: 16, top: 3, bottom: 3 })
  }

  @Builder
  resultHeader() {
    Text(this.summaryText())
      .fontSize(11.5)
      .fontFeature('"tnum" on')
      .fontColor(this.theme.tokens.textSecondary)
      .width('100%')
      .padding({ left: 16, right: 16, top: 4, bottom: 4 })
  }

  @Builder
  resultList() {
    List({ space: 8 }) {
      Repeat<PanResource>(this.store.items())
        .each((ri: RepeatItem<PanResource>) => {
          ListItem() {
            this.resourceCard(ri.item)
          }
        })
        .key((r: PanResource): string => r.url + '|' + r.source)
        .virtualScroll({ totalCount: this.store.items().length })
    }
    .width('100%')
    .layoutWeight(1)
    .scrollBar(BarState.Off)
    .padding({ left: 16, right: 16, top: 2, bottom: 16 })
  }

  @Builder
  chip(label: string, accent: boolean, action: () => void) {
    Text(label)
      .fontSize(11.5)
      .fontWeight(accent ? 600 : 500)
      .fontColor(accent ? this.theme.tokens.accent : this.theme.tokens.textSecondary)
      .padding({ left: 10, right: 10, top: 6, bottom: 6 })
      .borderRadius(8)
      .backgroundColor(accent ? this.theme.tokens.accentSoft : this.theme.tokens.surfaceElevated)
      .border({ width: 0.5, color: this.theme.tokens.border })
      .onClick(() => {
        action()
      })
  }

  @Builder
  resourceCard(r: PanResource) {
    Column({ space: 8 }) {
      Column({ space: 5 }) {
        Row({ space: 6 }) {
          Text(r.title.length > 0 ? r.title : '未命名资源')
            .fontSize(13.5)
            .fontWeight(500)
            .lineHeight(19)
            .fontColor(this.theme.tokens.textPrimary)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
          if (this.isWatched(r)) {
            Text('已看')
              .fontSize(10.5)
              .fontColor(this.theme.tokens.textSecondary)
          } else if (this.isTried(r)) {
            Text('已试')
              .fontSize(10.5)
              .fontColor(this.theme.tokens.textSecondary)
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Top)
        if (r.badges.length > 0) {
          Text(r.badges.join(' · '))
            .fontSize(11)
            .fontFeature('"tnum" on')
            .fontColor(this.theme.tokens.textSecondary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        Row({ space: 8 }) {
          Text(r.source)
            .fontSize(11)
            .fontColor(this.theme.tokens.textSecondary)
            .maxLines(1)
          if (r.password.length > 0) {
            Text(`提取码 ${r.password}`)
              .fontSize(11)
              .fontColor(this.theme.tokens.textSecondary)
              .maxLines(1)
          }
          if (r.publishedAt.length > 0) {
            Text(r.publishedAt)
              .fontSize(11)
              .fontFeature('"tnum" on')
              .fontColor(this.theme.tokens.textSecondary)
              .maxLines(1)
              .layoutWeight(1)
              .textAlign(TextAlign.End)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
      }
      .width('100%')
      .padding(12)
      .borderRadius(12)
      .backgroundColor(this.theme.tokens.surface)
      .border({ width: 0.5, color: this.theme.tokens.border })
      .alignItems(HorizontalAlign.Start)
      .onClick(() => {
        this.openResource(r)
      })
      Row({ space: 8 }) {
        this.chip(this.fav.isFavorite(this.favIdOf(r)) ? '已收藏' : '收藏', false, () => {
          this.toggleFavorite(r)
        })
        this.chip(this.busyUrl === r.url ? '处理中…' : '存网盘', false, () => {
          this.saveToDrive(r)
        })
        this.chip('复制', false, () => {
          this.copyLink(r)
        })
        Blank()
        this.chip(this.busyUrl === r.url ? '解析中…' : '播放 / 选集', true, () => {
          this.openResource(r)
        })
      }
      .width('100%')
      .padding({ left: 2, right: 2 })
      .alignItems(VerticalAlign.Center)
    }
    .width('100%')
  }

  @Builder
  episodePicker() {
    Column({ space: 8 }) {
      Row({ space: 10 }) {
        Text('返回选源')
          .fontSize(12)
          .fontColor(this.theme.tokens.textSecondary)
          .padding({ left: 10, right: 10, top: 6, bottom: 6 })
          .borderRadius(8)
          .backgroundColor(this.theme.tokens.surfaceElevated)
          .onClick(() => {
            this.backToResults()
          })
        Text(this.shareTitle)
          .fontSize(12)
          .fontColor(this.theme.tokens.textSecondary)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        Text(`${this.episodes.length} 集`)
          .fontSize(11.5)
          .fontColor(this.theme.tokens.textSecondary)
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 4 })
      if (this.hint.length > 0) {
        Text(this.hint)
          .fontSize(12)
          .fontColor(this.theme.tokens.textSecondary)
          .width('100%')
          .padding({ left: 16, right: 16 })
      }
      List({ space: 6 }) {
        Repeat<EpisodeOption>(this.episodes)
          .each((ri: RepeatItem<EpisodeOption>) => {
            ListItem() {
              Row({ space: 8 }) {
                Text(`${ri.index + 1}`)
                  .fontSize(11.5)
                  .fontFeature('"tnum" on')
                  .fontColor(this.theme.tokens.textSecondary)
                  .width(28)
                Text(ri.item.fileName)
                  .fontSize(13)
                  .fontColor(this.theme.tokens.textPrimary)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1)
              }
              .width('100%')
              .padding({ left: 12, right: 12, top: 11, bottom: 11 })
              .borderRadius(10)
              .backgroundColor(this.theme.tokens.surface)
              .border({ width: 0.5, color: this.theme.tokens.border })
              .onClick(() => {
                this.playEpisode(ri.index)
              })
            }
          })
          .key((ep: EpisodeOption): string => ep.fid)
          .virtualScroll({ totalCount: this.episodes.length })
      }
      .width('100%')
      .layoutWeight(1)
      .scrollBar(BarState.Off)
      .padding({ left: 16, right: 16, bottom: 16 })
    }
    .width('100%')
    .layoutWeight(1)
  }
}
