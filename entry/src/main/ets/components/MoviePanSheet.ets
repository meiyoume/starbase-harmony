import {
  normalizeKeyword, parseQuarkShare,
  type PanResource, type QuarkShareEntry, type QuarkShareRef,
} from 'starbase-core'
import { AdaptiveSheet } from './AdaptiveSheet'
import { EmptyView } from './EmptyView'
import { ErrorView } from './ErrorView'
import { LoadingView } from './LoadingView'
import { writeClipboardText } from '../platform/SystemBridge'
import type { EpisodeOption } from '../platform/PlayRoute'
import { FavoritesStore, appFavorites, vodFavoriteId, type FavoriteItem } from '../store/FavoritesStore'
import { appHistory } from '../store/HistoryStore'
import { appPan, type PanStore } from '../store/PanStore'
import { episodesFromShare, loadShareVideos, playShareEntry, saveShareToDrive } from '../store/PlaybackActions'
import { appQuarkAuth } from '../store/QuarkAuthStore'
import { ThemeStore, appTheme } from '../store/ThemeStore'

const QUALITY_TABS: string[] = ['全部', '4K', '1080P', '蓝光', '原盘', '720P']

/**
 * 首页点海报后的选源弹层：自动流式搜盘 → 质量筛选 → 单集转存直播 / 多集选集。
 * 手机走底部抽屉，平板走居中对话框（由 AdaptiveSheet 按窗口宽度切换）。
 */
@ComponentV2
export struct MoviePanSheet {
  @Param @Require title: string
  @Param poster: string = ''
  @Event onClose: () => void
  @Local theme: ThemeStore = appTheme()
  @Local pan: PanStore = appPan()
  @Local fav: FavoritesStore = appFavorites()
  @Local quality: string = '全部'
  @Local message: string = ''
  @Local busyUrl: string = ''
  @Local triedIds: string[] = []
  @Local episodes: EpisodeOption[] = []
  @Local sharePwdId: string = ''
  @Local sharePasscode: string = ''
  private started: boolean = false

  aboutToAppear(): void {
    if (this.started) {
      return
    }
    this.started = true
    this.pan.search(this.title)
  }

  private refOf(r: PanResource): QuarkShareRef | null {
    const raw = r.password.length > 0 ? `${r.url} 提取码 ${r.password}` : r.url
    const parsed = parseQuarkShare(raw)
    return parsed !== null ? parsed : parseQuarkShare(r.url)
  }

  private visibleItems(): PanResource[] {
    const out: PanResource[] = []
    const res = this.pan.result
    if (res === null || res.query !== normalizeKeyword(this.title)) {
      return out
    }
    for (const r of res.items) {
      if (this.quality === '全部' || r.badges.indexOf(this.quality) >= 0) {
        out.push(r)
      }
    }
    return out
  }

  private summaryText(): string {
    const r = this.pan.result
    if (r === null || r.query !== normalizeKeyword(this.title)) {
      return this.pan.loading ? '正在聚合公开源搜索…' : ''
    }
    const base = `${r.items.length} 条夸克资源`
    if (r.searchingCount > 0) {
      return `${base} · 还有 ${r.searchingCount} 个源搜索中`
    }
    return `${base} · ${r.cached ? '来自缓存' : '搜索完成'}`
  }

  private isTried(r: PanResource): boolean {
    return this.triedIds.indexOf(r.shareId) >= 0
  }

  private isWatched(r: PanResource): boolean {
    return appHistory().findByKey(`quark:share:${r.shareId}`) !== null
  }

  private favItemOf(r: PanResource, ref: QuarkShareRef): FavoriteItem {
    const sub = r.badges.length > 0 ? `${r.source} · ${r.badges.join(' ')}` : r.source
    const item: FavoriteItem = {
      id: vodFavoriteId(ref.pwdId), kind: 'vod', title: r.title.length > 0 ? r.title : this.title,
      subtitle: sub, poster: this.poster, url: r.url, password: r.password, extra: r.source,
      refId: ref.pwdId, savedAt: Date.now(),
    }
    return item
  }

  private favIdOf(r: PanResource): string {
    const ref = this.refOf(r)
    return vodFavoriteId(ref !== null ? ref.pwdId : r.shareId)
  }

  private async toggleFavorite(r: PanResource): Promise<void> {
    const ref = this.refOf(r)
    if (ref === null) {
      this.message = '这条结果没有可识别的夸克分享链接'
      return
    }
    const id = vodFavoriteId(ref.pwdId)
    if (this.fav.isFavorite(id)) {
      await this.fav.remove(id)
      this.message = '已取消收藏'
    } else {
      await this.fav.toggle(this.favItemOf(r, ref))
      this.message = '已收藏到「我的收藏」'
    }
  }

  private async copyLink(r: PanResource): Promise<void> {
    const link = r.password.length > 0 ? `${r.url} 提取码 ${r.password}` : r.url
    try {
      await writeClipboardText(link)
      this.message = '已复制链接与提取码'
    } catch (e) {
      this.message = '复制失败，请长按链接手动复制'
    }
  }

  private async saveToDrive(r: PanResource): Promise<void> {
    if (this.busyUrl.length > 0) {
      return
    }
    const ref = this.refOf(r)
    if (ref === null) {
      this.message = '这条结果没有可识别的夸克分享链接'
      return
    }
    this.busyUrl = r.url
    this.message = '正在转存到「星幕收藏夹」…'
    try {
      const pass = ref.passcode ?? ''
      const res = await loadShareVideos(ref.pwdId, pass)
      this.message = await saveShareToDrive(ref.pwdId, pass, res.entries)
    } catch (e) {
      this.message = (e as Error).message
    }
    this.busyUrl = ''
  }

  private async openResource(r: PanResource): Promise<void> {
    if (this.busyUrl.length > 0) {
      return
    }
    if (this.triedIds.indexOf(r.shareId) < 0) {
      this.triedIds = this.triedIds.concat([r.shareId])
    }
    const ref = this.refOf(r)
    if (ref === null) {
      this.message = '这条结果没有可识别的夸克分享链接，可复制后手动打开'
      return
    }
    this.busyUrl = r.url
    this.message = '正在解析分享目录…'
    try {
      const client = appQuarkAuth().getClient()
      const pass = ref.passcode ?? ''
      const passArg: string | null = pass.length > 0 ? pass : null
      let entries = await client.listShare(ref.pwdId, passArg, '0', 1)
      let depth = 0
      // 分享根目录可能只包了一层目录：最多自动下钻两层找视频
      while (episodesFromShare(entries).length === 0 && depth < 2) {
        let only: QuarkShareEntry | null = null
        let folders = 0
        for (const e of entries) {
          if (e.isDir) {
            folders++
            only = e
          }
        }
        if (folders !== 1 || only === null) {
          break
        }
        depth++
        entries = await client.listShare(ref.pwdId, passArg, only.fid, 1)
      }
      const eps = episodesFromShare(entries)
      if (eps.length === 0) {
        this.message = '这条分享里没有可播放的视频'
        this.busyUrl = ''
        return
      }
      if (eps.length === 1) {
        this.message = '正在转存到「星幕临时影院」并起播…'
        const err = await playShareEntry(this.getUIContext(), ref.pwdId, pass, this.title, eps, 0, this.poster)
        this.busyUrl = ''
        if (err.length > 0) {
          this.message = err
        } else {
          this.onClose()
        }
        return
      }
      this.sharePwdId = ref.pwdId
      this.sharePasscode = pass
      this.episodes = eps
      this.busyUrl = ''
      this.message = ''
    } catch (e) {
      this.busyUrl = ''
      this.message = (e as Error).message
    }
  }

  private async playEpisode(index: number): Promise<void> {
    if (this.busyUrl.length > 0 || index < 0 || index >= this.episodes.length) {
      return
    }
    this.busyUrl = 'episode'
    this.message = '正在转存到「星幕临时影院」并起播…'
    const err = await playShareEntry(
      this.getUIContext(), this.sharePwdId, this.sharePasscode, this.title, this.episodes, index, this.poster,
    )
    this.busyUrl = ''
    if (err.length > 0) {
      this.message = err
    } else {
      this.onClose()
    }
  }

  private backToResults(): void {
    this.episodes = []
    this.sharePwdId = ''
    this.sharePasscode = ''
    this.message = ''
  }

  private retry(): void {
    this.message = ''
    this.pan.search(this.title, true)
  }

  build() {
    AdaptiveSheet({
      show: true,
      title: this.episodes.length > 0 ? '选择集数' : `选源播放 · ${this.title}`,
      onClose: () => {
        this.onClose()
      },
    }) {
      if (this.episodes.length > 0) {
        this.episodePicker()
      } else {
        this.resultBody()
      }
    }
  }

  @Builder
  resultBody() {
    Column({ space: 8 }) {
      if (this.qualityBarVisible()) {
        this.qualityBar()
      }
      if (this.message.length > 0) {
        Text(this.message)
          .fontSize(12)
          .fontColor(this.theme.tokens.textSecondary)
          .width('100%')
          .padding({ left: 16, right: 16 })
      }
      if (this.pan.loading && this.visibleItems().length === 0) {
        LoadingView({ boxHeight: 160 })
      } else if (this.pan.error.length > 0) {
        ErrorView({ message: this.pan.error, onRetry: () => {
          this.retry()
        } })
      } else if (this.visibleItems().length === 0) {
        EmptyView({ message: '暂时没有可用夸克资源', hint: '可换关键词或稍后重试' })
      } else {
        List({ space: 8 }) {
          Repeat<PanResource>(this.visibleItems())
            .each((ri: RepeatItem<PanResource>) => {
              ListItem() {
                this.resourceCard(ri.item)
              }
            })
            .key((r: PanResource): string => r.url + '|' + r.source)
            .virtualScroll({ totalCount: this.visibleItems().length })
        }
        .width('100%')
        .layoutWeight(1)
        .scrollBar(BarState.Off)
        .padding({ left: 14, right: 14, bottom: 16 })
      }
    }
    .width('100%')
    .height('100%')
  }

  private qualityBarVisible(): boolean {
    return this.pan.items().length > 0
  }

  @Builder
  qualityBar() {
    Column({ space: 4 }) {
      Text(this.summaryText())
        .fontSize(11.5)
        .fontColor(this.theme.tokens.textSecondary)
        .width('100%')
        .padding({ left: 16, right: 16, top: 2 })
      List({ space: 7 }) {
        ForEach(QUALITY_TABS, (q: string) => {
          ListItem() {
            Text(q)
              .fontSize(12)
              .fontWeight(this.quality === q ? 600 : 400)
              .fontColor(this.quality === q ? this.theme.tokens.onAccent : this.theme.tokens.textSecondary)
              .padding({ left: 12, right: 12, top: 6, bottom: 6 })
              .borderRadius(16)
              .backgroundColor(this.quality === q ? this.theme.tokens.accent : this.theme.tokens.surfaceElevated)
              .border({ width: 0.5, color: this.theme.tokens.border })
              .onClick(() => {
                this.quality = q
              })
          }
        }, (q: string): string => q)
      }
      .listDirection(Axis.Horizontal)
      .scrollBar(BarState.Off)
      .height(38)
      .width('100%')
      .padding({ left: 14, right: 14 })
    }
    .width('100%')
  }

  @Builder
  actionChip(label: string, active: boolean, action: () => void) {
    Text(label)
      .fontSize(11.5)
      .fontWeight(active ? 600 : 500)
      .fontColor(active ? this.theme.tokens.accent : this.theme.tokens.textSecondary)
      .padding({ left: 10, right: 10, top: 6, bottom: 6 })
      .borderRadius(8)
      .backgroundColor(this.theme.tokens.surfaceElevated)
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
            .fontSize(13)
            .fontWeight(500)
            .lineHeight(18)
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
        Row({ space: 6 }) {
          if (r.badges.length > 0) {
            Text(r.badges.join(' · '))
              .fontSize(10.5)
              .fontColor(this.theme.tokens.accent)
              .maxLines(1)
          }
          Text(r.source)
            .fontSize(10.5)
            .fontColor(this.theme.tokens.textSecondary)
            .maxLines(1)
          if (r.password.length > 0) {
            Text(`提取码 ${r.password}`)
              .fontSize(10.5)
              .fontColor(this.theme.tokens.textSecondary)
              .maxLines(1)
          }
          if (r.publishedAt.length > 0) {
            Text(r.publishedAt)
              .fontSize(10.5)
              .fontColor(this.theme.tokens.textSecondary)
              .maxLines(1)
              .layoutWeight(1)
              .textAlign(TextAlign.End)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }
        .width('100%')
      }
      .width('100%')
      .onClick(() => {
        this.openResource(r)
      })
      Row({ space: 8 }) {
        this.actionChip(this.fav.isFavorite(this.favIdOf(r)) ? '已收藏' : '收藏', false, () => {
          this.toggleFavorite(r)
        })
        this.actionChip(this.busyUrl === r.url ? '处理中…' : '存网盘', false, () => {
          this.saveToDrive(r)
        })
        this.actionChip('复制', false, () => {
          this.copyLink(r)
        })
        Blank()
        Text(this.busyUrl === r.url ? '解析中…' : '播放 / 选集')
          .fontSize(11.5)
          .fontWeight(600)
          .fontColor(this.theme.tokens.accent)
          .padding({ left: 10, right: 10, top: 6, bottom: 6 })
          .borderRadius(8)
          .backgroundColor(this.theme.tokens.accentSoft)
          .onClick(() => {
            this.openResource(r)
          })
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
        Text(`共 ${this.episodes.length} 集`)
          .fontSize(11.5)
          .fontColor(this.theme.tokens.textSecondary)
      }
      .width('100%')
      .padding({ left: 14, right: 14 })
      if (this.message.length > 0) {
        Text(this.message)
          .fontSize(12)
          .fontColor(this.theme.tokens.textSecondary)
          .padding({ left: 14, right: 14 })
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
      .padding({ left: 14, right: 14, bottom: 16 })
    }
    .width('100%')
    .height('100%')
  }
}
