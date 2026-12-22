import { accountQuotaText, accountUsedRatio, type QuarkAccount } from 'starbase-core'
import { CinemaTopBar } from '../components/CinemaTopBar'
import { Navigator } from '../platform/Navigator'
import { CacheStore, appCache } from '../store/CacheStore'
import { FavoritesStore, appFavorites } from '../store/FavoritesStore'
import { HistoryStore, appHistory } from '../store/HistoryStore'
import { QuarkAuthStore, appQuarkAuth } from '../store/QuarkAuthStore'
import { SettingsStore, appSettings } from '../store/SettingsStore'
import { ThemeStore, appTheme } from '../store/ThemeStore'

interface MineEntry {
  readonly page: string
  readonly title: string
  readonly subtitle: string
}

const ENTRIES: readonly MineEntry[] = [
  { page: 'pages/HistoryPage', title: '观看记录', subtitle: '同一部剧合并续播，保留原始集名' },
  { page: 'pages/FavoritesPage', title: '我的收藏', subtitle: '影视资源与电视频道' },
  { page: 'pages/SyncManagePage', title: '一起看管理', subtitle: '绑定口令 / 在线成员 / 缓冲互等' },
  { page: 'pages/QuarkSecurityPage', title: '夸克账号与防封安全', subtitle: '冷却倒计时 / 二次确认解除 / 缓存' },
  { page: 'pages/CachePage', title: '缓存控制台', subtitle: '三类缓存统计 / 上限 / 分类清理' },
  { page: 'pages/SearchSourcesPage', title: '搜索源管理', subtitle: '内置源开关测速 / 自定义 / 恢复默认' },
  { page: 'pages/PlaybackPrefsPage', title: '播放偏好', subtitle: '倍速 / 画面 / 片头片尾 / 夸克轨道' },
  { page: 'pages/UpdatePage', title: '检查更新', subtitle: 'CNB 国内优先，GitHub 兜底' },
]

/**
 * 我的页概览：夸克账号配额卡、记录/收藏/缓存三列统计、外观三态切换、
 * 以及八个二级功能入口。详细设置全部在独立二级页完成。
 */
@ComponentV2
export struct MinePage {
  @Local theme: ThemeStore = appTheme()
  @Local settings: SettingsStore = appSettings()
  @Local auth: QuarkAuthStore = appQuarkAuth()
  @Local history: HistoryStore = appHistory()
  @Local fav: FavoritesStore = appFavorites()
  @Local cache: CacheStore = appCache()
  @Local pressedPage: string = ''

  aboutToAppear(): void {
    this.cache.refresh()
  }

  private account(): QuarkAccount {
    const a: QuarkAccount = {
      nickName: this.auth.nickname,
      vipLabel: this.auth.vipLabel,
      totalBytes: this.auth.totalBytes,
      usedBytes: this.auth.usedBytes,
    }
    return a
  }

  private selectTheme(mode: string): void {
    this.settings.setThemeMode(mode)
    this.theme.setMode(mode)
  }

  private async openPage(page: string): Promise<void> {
    if (page.length === 0) {
      return
    }
    await Navigator.push(this.getUIContext(), page, {})
  }

  private async openLogin(): Promise<void> {
    await Navigator.push(this.getUIContext(), 'pages/QuarkLoginPage', {})
  }

  private cacheTotal(): number {
    return this.cache.imageCount + this.cache.tempCount
  }

  build() {
    Column() {
      CinemaTopBar({ title: '我的' }) {
        Row() {}
      }
      Scroll() {
        Column({ space: 12 }) {
          this.accountCard()
          this.statsRow()
          this.themeCard()
          this.entriesCard()
          this.aboutCard()
          Blank().height(20)
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 4 })
        .alignItems(HorizontalAlign.Start)
      }
      .width('100%')
      .layoutWeight(1)
      .scrollBar(BarState.Off)
    }
    .width('100%')
    .height('100%')
  }

  @Builder
  sectionTitle(text: string) {
    Text(text)
      .fontSize(14)
      .fontWeight(600)
      .fontColor(this.theme.tokens.textPrimary)
  }

  @Builder
  accountCard() {
    Column({ space: 10 }) {
      if (this.auth.loggedIn) {
        Row({ space: 8 }) {
          Text(this.auth.nickname.length > 0 ? this.auth.nickname : '夸克账号')
            .fontSize(16)
            .fontWeight(600)
            .fontColor(this.theme.tokens.textPrimary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          if (this.auth.vipLabel.length > 0) {
            Text(this.auth.vipLabel)
              .fontSize(10.5)
              .fontWeight(500)
              .fontColor(this.theme.tokens.accent)
              .padding({ left: 7, right: 7, top: 2, bottom: 2 })
              .borderRadius(6)
              .backgroundColor(this.theme.tokens.accentSoft)
          }
          Blank()
          Text('安全')
            .fontSize(11.5)
            .fontColor(this.theme.tokens.textSecondary)
            .padding({ left: 8, right: 8, top: 4, bottom: 4 })
            .onClick(() => {
              this.openPage('pages/QuarkSecurityPage')
            })
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
        Row({ space: 8 }) {
          Row() {
            Row()
              .height(5)
              .width(`${Math.round(accountUsedRatio(this.account()) * 100)}%`)
              .borderRadius(2.5)
              .backgroundColor(this.theme.tokens.accent)
          }
          .layoutWeight(1)
          .height(5)
          .borderRadius(2.5)
          .backgroundColor(this.theme.tokens.accentSoft)
          Text(accountQuotaText(this.account()))
            .fontSize(11)
            .fontFeature('"tnum" on')
            .fontColor(this.theme.tokens.textSecondary)
            .maxLines(1)
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
      } else {
        Row({ space: 8 }) {
          Column({ space: 2 }) {
            Text('登录夸克网盘')
              .fontSize(15)
              .fontWeight(600)
              .fontColor(this.theme.tokens.textPrimary)
            Text('网页扫码登录后可使用网盘浏览、在线播放与收藏转存')
              .fontSize(11.5)
              .lineHeight(16)
              .fontColor(this.theme.tokens.textSecondary)
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start)
          Text('去登录')
            .fontSize(12)
            .fontWeight(600)
            .fontColor(this.theme.tokens.onAccent)
            .padding({ left: 13, right: 13, top: 8, bottom: 8 })
            .borderRadius(16)
            .backgroundColor(this.theme.tokens.accent)
            .onClick(() => {
              this.openLogin()
            })
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
      }
    }
    .width('100%')
    .padding(14)
    .borderRadius(14)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  statCell(label: string, value: number, page: string) {
    Column({ space: 3 }) {
      Text(`${value}`)
        .fontSize(22)
        .fontWeight(700)
        .fontFeature('"tnum" on')
        .fontColor(this.theme.tokens.textPrimary)
      Text(label)
        .fontSize(12)
        .fontWeight(500)
        .fontColor(this.theme.tokens.textSecondary)
    }
    .layoutWeight(1)
    .padding({ left: 12, right: 12, top: 12, bottom: 12 })
    .borderRadius(12)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(HorizontalAlign.Start)
    .onClick(() => {
      this.openPage(page)
    })
  }

  @Builder
  statsRow() {
    Row({ space: 8 }) {
      this.statCell('观看记录', this.history.rows.length, 'pages/HistoryPage')
      this.statCell('我的收藏', this.fav.items.length, 'pages/FavoritesPage')
      this.statCell('缓存', this.cacheTotal(), 'pages/CachePage')
    }
    .width('100%')
  }

  @Builder
  themeChip(mode: string, label: string) {
    Text(label)
      .fontSize(12.5)
      .fontWeight(this.settings.themeMode === mode ? 600 : 400)
      .fontColor(this.settings.themeMode === mode ? this.theme.tokens.bg : this.theme.tokens.textSecondary)
      .textAlign(TextAlign.Center)
      .layoutWeight(1)
      .padding({ top: 9, bottom: 9 })
      .borderRadius(10)
      .backgroundColor(this.settings.themeMode === mode ? this.theme.tokens.textPrimary : this.theme.tokens.surface)
      .border({ width: 0.5, color: this.theme.tokens.border })
      .onClick(() => {
        this.selectTheme(mode)
      })
  }

  @Builder
  themeCard() {
    Column({ space: 10 }) {
      this.sectionTitle('外观')
      Row({ space: 7 }) {
        this.themeChip('system', '跟随系统')
        this.themeChip('light', '浅色')
        this.themeChip('dark', '深色')
      }
      .width('100%')
    }
    .width('100%')
    .padding(14)
    .borderRadius(14)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  entriesCard() {
    Column() {
      ForEach(ENTRIES, (e: MineEntry, index: number) => {
        Row({ space: 10 }) {
          Column({ space: 2 }) {
            Text(e.title)
              .fontSize(13.5)
              .fontWeight(500)
              .fontColor(this.theme.tokens.textPrimary)
            Text(e.subtitle)
              .fontSize(11)
              .fontColor(this.theme.tokens.textSecondary)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start)
          Row()
            .width(6)
            .height(6)
            .border({ width: { right: 1.5, bottom: 1.5 }, color: this.theme.tokens.textSecondary })
            .rotate({ angle: -45 })
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 12, bottom: 12 })
        .alignItems(VerticalAlign.Center)
        .border({ width: { bottom: index === ENTRIES.length - 1 ? 0 : 0.5 }, color: this.theme.tokens.border })
        .onClick(() => {
          this.openPage(e.page)
        })
      }, (e: MineEntry): string => e.page)
    }
    .width('100%')
    .borderRadius(14)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .clip(true)
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  aboutCard() {
    Column({ space: 4 }) {
      this.sectionTitle('关于')
      Text('星幕影院 · 鸿蒙版')
        .fontSize(12)
        .fontColor(this.theme.tokens.textSecondary)
      Text('纯黑极简双主题 · 豆瓣发现 · 直播聚合 · 夸克网盘与搜盘 · 一起看同步')
        .fontSize(12)
        .lineHeight(18)
        .fontColor(this.theme.tokens.textSecondary)
    }
    .width('100%')
    .padding(14)
    .borderRadius(14)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(HorizontalAlign.Start)
  }
}
