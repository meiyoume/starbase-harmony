import { liveChannelById, pageMaxWidth, parseQuarkShare } from 'starbase-core'
import { CinemaTopBar } from '../components/CinemaTopBar'
import { EmptyView } from '../components/EmptyView'
import { Navigator } from '../platform/Navigator'
import { FavoritesStore, appFavorites, type FavoriteItem, type FavoriteKind } from '../store/FavoritesStore'
import { appHistory } from '../store/HistoryStore'
import { appLive } from '../store/LiveStore'
import { loadShareVideos, playLiveChannel, playShareEntry, resumeHistoryRow } from '../store/PlaybackActions'
import { ThemeStore, appTheme } from '../store/ThemeStore'
import { appUi } from '../store/UiState'

/**
 * 我的收藏：影视 / 电视频道 黑白反色两段切换。
 * 点条目直接恢复播放（有历史先续播，否则转到 /星幕临时影院 播第一集），可单条移除。
 */
@Entry
@ComponentV2
export struct FavoritesPage {
  @Local theme: ThemeStore = appTheme()
  @Local fav: FavoritesStore = appFavorites()
  @Local kind: FavoriteKind = 'vod'
  @Local busyId: string = ''
  @Local notice: string = ''

  private rows(): FavoriteItem[] {
    return this.fav.itemsOf(this.kind)
  }

  private segments(): FavoriteKind[] {
    return ['vod', 'live']
  }

  private segmentLabel(k: FavoriteKind): string {
    return k === 'vod' ? `影视 ${this.fav.itemsOf('vod').length}` : `电视频道 ${this.fav.itemsOf('live').length}`
  }

  private async remove(item: FavoriteItem): Promise<void> {
    await this.fav.remove(item.id)
    this.notice = `已移除「${item.title}」`
  }

  private async open(item: FavoriteItem): Promise<void> {
    this.notice = ''
    if (this.busyId.length > 0) {
      return
    }
    if (item.kind === 'live') {
      const ch = liveChannelById(appLive().catalog, item.refId)
      if (ch === null) {
        this.notice = '找不到这个频道，可能已从当前源下线'
        return
      }
      const err = await playLiveChannel(this.getUIContext(), ch, 0)
      if (err.length > 0) {
        this.notice = err
      }
      return
    }
    const ref = parseQuarkShare(item.password.length > 0 ? `${item.url} 提取码 ${item.password}` : item.url)
    if (ref === null) {
      this.notice = '这条收藏缺少可用的夸克分享链接'
      return
    }
    const history = appHistory().findByKey(`quark:share:${ref.pwdId}`)
    if (history !== null) {
      const msg = await resumeHistoryRow(this.getUIContext(), history)
      if (msg.length > 0) {
        this.notice = msg
      }
      return
    }
    this.busyId = item.id
    this.notice = '正在解析分享目录…'
    try {
      const pass = ref.passcode ?? ''
      const res = await loadShareVideos(ref.pwdId, pass)
      if (res.episodes.length === 0) {
        this.notice = '这条分享里没有可播放的视频'
      } else {
        const err = await playShareEntry(this.getUIContext(), ref.pwdId, pass, item.title, res.episodes, 0, item.poster)
        this.notice = err
      }
    } catch (e) {
      this.notice = (e as Error).message
    }
    this.busyId = ''
  }

  build() {
    Column() {
      Column() {
        CinemaTopBar({ title: '我的收藏' }) {
          Text('返回')
            .fontSize(12)
            .fontColor(this.theme.tokens.textSecondary)
            .padding({ left: 10, right: 10, top: 8, bottom: 8 })
            .onClick(() => {
              Navigator.back(this.getUIContext())
            })
        }
        Row({ space: 8 }) {
          ForEach(this.segments(), (k: FavoriteKind) => {
            Text(this.segmentLabel(k))
              .fontSize(13)
              .fontWeight(this.kind === k ? 600 : 500)
              .fontColor(this.kind === k ? this.theme.tokens.bg : this.theme.tokens.textSecondary)
              .textAlign(TextAlign.Center)
              .layoutWeight(1)
              .padding({ top: 10, bottom: 10 })
              .borderRadius(11)
              .backgroundColor(this.kind === k ? this.theme.tokens.textPrimary : this.theme.tokens.surface)
              .border({ width: 0.5, color: this.theme.tokens.border })
              .onClick(() => {
                this.kind = k
                this.notice = ''
              })
          }, (k: FavoriteKind): string => k)
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 4, bottom: 8 })
        if (this.notice.length > 0) {
          Text(this.notice)
            .fontSize(11.5)
            .fontColor(this.theme.tokens.textSecondary)
            .width('100%')
            .padding({ left: 16, right: 16, bottom: 4 })
        }
        if (this.rows().length === 0) {
          EmptyView({
            message: this.kind === 'vod' ? '还没有收藏影视资源' : '还没有收藏电视频道',
            hint: this.kind === 'vod' ? '在搜盘结果或选源弹层点收藏' : '在直播页点 ☆ 收藏频道',
          })
        } else {
          List({ space: 8 }) {
            Repeat<FavoriteItem>(this.rows())
              .each((ri: RepeatItem<FavoriteItem>) => {
                ListItem() {
                  this.itemCard(ri.item)
                }
              })
              .key((it: FavoriteItem): string => it.id)
              .virtualScroll({ totalCount: this.rows().length })
          }
          .width('100%')
          .layoutWeight(1)
          .scrollBar(BarState.Off)
          .padding({ left: 16, right: 16, top: 2, bottom: 16 })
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
  itemCard(item: FavoriteItem) {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Column({ space: 3 }) {
          Text(item.title.length > 0 ? item.title : '未命名收藏')
            .fontSize(13.5)
            .fontWeight(500)
            .fontColor(this.theme.tokens.textPrimary)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(this.subtitleOf(item))
            .fontSize(11)
            .fontColor(this.theme.tokens.textSecondary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)
        .onClick(() => {
          this.open(item)
        })
        Text(item.kind === 'live' ? '播放' : (this.busyId === item.id ? '解析中…' : '播放'))
          .fontSize(11.5)
          .fontWeight(600)
          .fontColor(this.theme.tokens.accent)
          .padding({ left: 10, right: 10, top: 7, bottom: 7 })
          .borderRadius(8)
          .backgroundColor(this.theme.tokens.accentSoft)
          .onClick(() => {
            this.open(item)
          })
        Text('移除')
          .fontSize(11.5)
          .fontColor(this.theme.tokens.textSecondary)
          .padding({ left: 8, right: 8, top: 7, bottom: 7 })
          .borderRadius(8)
          .backgroundColor(this.theme.tokens.surfaceElevated)
          .onClick(() => {
            this.remove(item)
          })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .padding(13)
    .borderRadius(12)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(HorizontalAlign.Start)
  }

  private subtitleOf(item: FavoriteItem): string {
    const parts: string[] = []
    if (item.subtitle.length > 0) {
      parts.push(item.subtitle)
    }
    if (item.password.length > 0) {
      parts.push(`提取码 ${item.password}`)
    }
    if (item.url.length > 0) {
      parts.push(item.kind === 'live' ? '直播频道' : '夸克分享')
    }
    return parts.join(' · ')
  }
}
