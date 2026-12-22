import {
  QUARK_PC_CLIENT_UA, accountQuotaText, accountUsedRatio,
  type QuarkAccount, type QuarkEntry, type QuarkShareEntry,
} from 'starbase-core'
import { PrimaryCapsule, GhostCapsule } from '../components/Capsules'
import { CinemaTopBar } from '../components/CinemaTopBar'
import { EmptyView } from '../components/EmptyView'
import { ErrorView } from '../components/ErrorView'
import { LoadingView } from '../components/LoadingView'
import { FieldLabel, MonoTextField } from '../components/MonoTextField'
import { Navigator } from '../platform/Navigator'
import { episodesFromShare, playDriveEntry, playShareEntry } from '../store/PlaybackActions'
import { QuarkAuthStore, appQuarkAuth } from '../store/QuarkAuthStore'
import { QuarkDriveStore, appQuarkDrive } from '../store/QuarkDriveStore'
import { ThemeStore, appTheme } from '../store/ThemeStore'

/**
 * 夸克网盘页：网页扫码登录（手动 Cookie 兜底）→ 我的网盘浏览器 / 分享目录浏览器。
 * 支持面包屑、自然排序、仅看视频、网盘搜索、分页加载、粘贴分享链接；
 * 点视频直接进入播放页并带同目录选集。
 */
@ComponentV2
export struct DrivePage {
  @Local theme: ThemeStore = appTheme()
  @Local auth: QuarkAuthStore = appQuarkAuth()
  @Local drive: QuarkDriveStore = appQuarkDrive()
  @Local cookieText: string = ''
  @Local uaText: string = ''
  @Local busy: boolean = false
  @Local message: string = ''
  @Local showManual: boolean = false
  @Local searchOpen: boolean = false
  @Local searchDraft: string = ''
  @Local shareInput: string = ''
  @Local shareBusy: boolean = false
  private loadedOnce: boolean = false

  aboutToAppear(): void {
    if (!this.loadedOnce) {
      this.loadedOnce = true
      if (this.auth.loggedIn && this.drive.mode === 'drive' && this.drive.entries.length === 0 && !this.drive.searchMode) {
        this.drive.loadDrive(false)
      }
    }
  }

  @Monitor('auth.loggedIn')
  onLoginChanged(_monitor: IMonitor): void {
    if (this.auth.loggedIn) {
      this.drive.loadDrive(false)
    } else {
      this.drive.resetDrive()
    }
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

  private quotaText(): string {
    return accountQuotaText(this.account())
  }

  private async openLoginPage(): Promise<void> {
    await Navigator.push(this.getUIContext(), 'pages/QuarkLoginPage', {})
  }

  private async openSecurityPage(): Promise<void> {
    await Navigator.push(this.getUIContext(), 'pages/QuarkSecurityPage', {})
  }

  private async submitLogin(): Promise<void> {
    if (this.busy) {
      return
    }
    const cookie = this.cookieText.trim()
    if (cookie.length === 0) {
      this.message = '请先粘贴夸克网页版 Cookie'
      return
    }
    this.busy = true
    this.message = ''
    const ua = this.uaText.trim().length > 0 ? this.uaText.trim() : QUARK_PC_CLIENT_UA
    const ok = await this.auth.login(cookie, ua)
    this.busy = false
    if (ok) {
      this.cookieText = ''
      this.uaText = ''
      this.showManual = false
      this.message = ''
      await this.drive.loadDrive(false)
    } else {
      this.message = '登录未成功：Cookie 可能已失效，或账号接口暂时不可用'
    }
  }

  private async refresh(): Promise<void> {
    if (this.busy) {
      return
    }
    this.busy = true
    this.message = ''
    const ok = await this.auth.refreshAccount()
    this.busy = false
    if (!ok) {
      this.message = '刷新失败，请重新登录'
    } else if (this.drive.mode === 'drive') {
      await this.drive.loadDrive(true)
    }
  }

  private async logout(): Promise<void> {
    this.busy = true
    this.message = ''
    await this.auth.logout()
    this.drive.resetDrive()
    this.busy = false
  }

  private async submitShare(): Promise<void> {
    const raw = this.shareInput.trim()
    if (raw.length === 0) {
      this.message = '请粘贴夸克分享链接或整段分享文案'
      return
    }
    if (this.shareBusy) {
      return
    }
    this.shareBusy = true
    this.message = ''
    const err = await this.drive.openShare(raw)
    this.shareBusy = false
    if (err.length > 0) {
      this.message = err
    } else {
      this.shareInput = ''
    }
  }

  private submitSearch(): void {
    const q = this.searchDraft.trim()
    this.drive.search(q)
  }

  private clearSearch(): void {
    this.searchDraft = ''
    this.drive.search('')
  }

  private currentTitle(fallback: string): string {
    const crumbs = this.drive.crumbs
    if (crumbs.length > 1) {
      return crumbs[crumbs.length - 1].name
    }
    return fallback
  }

  private async playDriveItem(e: QuarkEntry): Promise<void> {
    if (e.isDir) {
      await this.drive.openFolder(e)
      return
    }
    const episodes = this.drive.driveVideos()
    let index = 0
    for (let i = 0; i < episodes.length; i++) {
      if (episodes[i].fid === e.fid) {
        index = i
        break
      }
    }
    const crumbs = this.drive.crumbs
    const pdir = crumbs.length > 0 ? crumbs[crumbs.length - 1].fid : '0'
    const title = this.currentTitle(e.fileName)
    const err = await playDriveEntry(this.getUIContext(), e, episodes, title, pdir, '')
    if (err.length > 0) {
      this.message = err
    }
  }

  private async playShareItem(e: QuarkShareEntry): Promise<void> {
    if (e.isDir) {
      await this.drive.openShareFolder(e)
      return
    }
    const eps = episodesFromShare(this.drive.shareEntries)
    let index = -1
    for (let i = 0; i < eps.length; i++) {
      if (eps[i].fid === e.fid) {
        index = i
        break
      }
    }
    if (index < 0) {
      this.message = '这条分享里没有可播放的视频'
      return
    }
    const title = this.drive.shareTitle.length > 0 ? this.drive.shareTitle : '夸克分享'
    const err = await playShareEntry(
      this.getUIContext(), this.drive.sharePwdId, this.drive.sharePasscode, title, eps, index, '',
    )
    if (err.length > 0) {
      this.message = err
    }
  }

  build() {
    Column() {
      CinemaTopBar({ title: this.drive.mode === 'share' && this.auth.loggedIn ? '分享目录' : '网盘' }) {
        if (this.auth.loggedIn) {
          Row({ space: 2 }) {
            if (this.drive.mode === 'share') {
              Text('返回网盘')
                .fontSize(12)
                .fontColor(this.theme.tokens.textSecondary)
                .padding({ left: 8, right: 8, top: 8, bottom: 8 })
                .onClick(() => {
                  this.drive.exitShare()
                })
            } else {
              Text(this.searchOpen ? '收起' : '搜索')
                .fontSize(12)
                .fontColor(this.theme.tokens.textSecondary)
                .padding({ left: 8, right: 8, top: 8, bottom: 8 })
                .onClick(() => {
                  this.searchOpen = !this.searchOpen
                })
              Text(this.busy ? '…' : '刷新')
                .fontSize(12)
                .fontColor(this.theme.tokens.textSecondary)
                .padding({ left: 8, right: 8, top: 8, bottom: 8 })
                .onClick(() => {
                  this.refresh()
                })
            }
          }
        }
      }
      if (!this.auth.loggedIn) {
        this.loginPanel()
      } else {
        this.accountBar()
        this.shareEntryBar()
        if (this.drive.mode === 'share') {
          this.shareBrowser()
        } else {
          this.driveBrowser()
        }
      }
    }
    .width('100%')
    .height('100%')
  }

  @Builder
  loginPanel() {
    Column({ space: 12 }) {
      Text('登录夸克网盘')
        .fontSize(16)
        .fontWeight(600)
        .fontColor(this.theme.tokens.textPrimary)
      Text('用网页扫码登录最稳，登录后自动保存会话；也可以在电脑浏览器登录后手动粘贴 Cookie。凭据保存在系统加密存储中。')
        .fontSize(12)
        .lineHeight(18)
        .fontColor(this.theme.tokens.textSecondary)
      Row({ space: 10 }) {
        PrimaryCapsule({ label: '网页扫码登录', onTap: () => {
          this.openLoginPage()
        } })
        GhostCapsule({ label: this.showManual ? '收起手动登录' : '手动粘贴 Cookie', onTap: () => {
          this.showManual = !this.showManual
        } })
      }
      if (this.message.length > 0) {
        Text(this.message)
          .fontSize(12)
          .fontColor(this.theme.tokens.error)
      }
      if (this.showManual) {
        Column({ space: 10 }) {
          Column({ space: 6 }) {
            FieldLabel({ text: 'Cookie' })
            MonoTextField({
              value: this.cookieText,
              placeholder: '粘贴完整 Cookie 串（含 __puus=…）',
              minHeight: 96,
              onChange: (v: string) => {
                this.cookieText = v
              },
              onSubmit: () => {
                this.submitLogin()
              },
            })
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          Column({ space: 6 }) {
            FieldLabel({ text: 'User-Agent（可选，留空使用桌面端 UA）' })
            MonoTextField({
              value: this.uaText,
              placeholder: QUARK_PC_CLIENT_UA,
              minHeight: 56,
              onChange: (v: string) => {
                this.uaText = v
              },
              onSubmit: () => {
                this.submitLogin()
              },
            })
          }
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          Row() {
            PrimaryCapsule({
              label: this.busy ? '登录中…' : '登录',
              actionEnabled: !this.busy,
              onTap: () => {
                this.submitLogin()
              },
            })
          }
          .width('100%')
          .justifyContent(FlexAlign.Start)
        }
        .width('100%')
        .padding(14)
        .borderRadius(12)
        .backgroundColor(this.theme.tokens.surfaceElevated)
        .border({ width: 0.5, color: this.theme.tokens.border })
        .alignItems(HorizontalAlign.Start)
      }
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 24 })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  accountBar() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Text(this.auth.nickname.length > 0 ? this.auth.nickname : '夸克账号')
          .fontSize(15)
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
            this.openSecurityPage()
          })
        Text('退出')
          .fontSize(11.5)
          .fontColor(this.theme.tokens.textSecondary)
          .padding({ left: 8, right: 8, top: 4, bottom: 4 })
          .onClick(() => {
            this.logout()
          })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      Row({ space: 8 }) {
        Row() {
          Row()
            .height(4)
            .width(`${Math.round(accountUsedRatio(this.account()) * 100)}%`)
            .borderRadius(2)
            .backgroundColor(this.theme.tokens.accent)
        }
        .layoutWeight(1)
        .height(4)
        .borderRadius(2)
        .backgroundColor(this.theme.tokens.accentSoft)
        Text(this.quotaText())
          .fontSize(10.5)
          .fontFeature('"tnum" on')
          .fontColor(this.theme.tokens.textSecondary)
          .maxLines(1)
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 2, bottom: 8 })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  shareEntryBar() {
    Column({ space: 6 }) {
      Row({ space: 8 }) {
        TextInput({ text: this.shareInput, placeholder: '粘贴分享链接 pan.quark.cn/s/… 或整段文案' })
          .height(36)
          .layoutWeight(1)
          .fontSize(12)
          .fontColor(this.theme.tokens.textPrimary)
          .placeholderFont({ size: 11.5 })
          .placeholderColor(this.theme.tokens.textSecondary)
          .backgroundColor(this.theme.tokens.surface)
          .border({ width: 0.5, color: this.theme.tokens.border })
          .borderRadius(9)
          .padding({ left: 10, right: 10 })
          .onChange((v: string) => {
            this.shareInput = v
          })
          .onSubmit(() => {
            this.submitShare()
          })
        Text(this.shareBusy ? '解析中…' : '打开')
          .fontSize(12)
          .fontWeight(600)
          .fontColor(this.theme.tokens.onAccent)
          .padding({ left: 13, right: 13, top: 8, bottom: 8 })
          .borderRadius(9)
          .backgroundColor(this.theme.tokens.accent)
          .onClick(() => {
            this.submitShare()
          })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      if (this.message.length > 0) {
        Text(this.message)
          .fontSize(11.5)
          .fontColor(this.theme.tokens.error)
          .width('100%')
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .onClick(() => {
            this.message = ''
          })
      }
    }
    .width('100%')
    .padding({ left: 16, right: 16, bottom: 8 })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  crumbBar(labels: string[], onTapCrumb: (index: number) => void) {
    List({ space: 6 }) {
      ForEach(labels, (label: string, index: number) => {
        ListItem() {
          Text(index === labels.length - 1 ? label : `${label} /`)
            .fontSize(11.5)
            .fontWeight(index === labels.length - 1 ? 600 : 400)
            .fontColor(index === labels.length - 1 ? this.theme.tokens.textPrimary : this.theme.tokens.textSecondary)
            .padding({ left: 8, right: 8, top: 5, bottom: 5 })
            .borderRadius(7)
            .backgroundColor(index === labels.length - 1 ? this.theme.tokens.surface : this.theme.tokens.bg)
            .onClick(() => {
              onTapCrumb(index)
            })
        }
      }, (label: string, index: number): string => `${index}-${label}`)
    }
    .listDirection(Axis.Horizontal)
    .scrollBar(BarState.Off)
    .height(36)
    .width('100%')
    .padding({ left: 16, right: 16 })
  }

  private driveCrumbLabels(): string[] {
    const out: string[] = []
    for (const c of this.drive.crumbs) {
      out.push(c.name)
    }
    return out
  }

  private shareCrumbLabels(): string[] {
    const out: string[] = []
    for (const c of this.drive.shareCrumbs) {
      out.push(c.name)
    }
    return out
  }

  @Builder
  driveBrowser() {
    Column() {
      this.crumbBar(this.driveCrumbLabels(), (index: number): void => {
        this.drive.goCrumb(index)
      })
      if (this.searchOpen || this.drive.searchMode) {
        Row({ space: 8 }) {
          TextInput({ text: this.searchDraft, placeholder: '在我的网盘里搜索片名 / 文件名' })
            .height(34)
            .layoutWeight(1)
            .fontSize(12)
            .fontColor(this.theme.tokens.textPrimary)
            .placeholderFont({ size: 11.5 })
            .placeholderColor(this.theme.tokens.textSecondary)
            .backgroundColor(this.theme.tokens.surface)
            .border({ width: 0.5, color: this.theme.tokens.border })
            .borderRadius(9)
            .padding({ left: 10, right: 10 })
            .onChange((v: string) => {
              this.searchDraft = v
            })
            .onSubmit(() => {
              this.submitSearch()
            })
          Text('搜')
            .fontSize(12)
            .fontWeight(600)
            .fontColor(this.theme.tokens.accent)
            .padding({ left: 12, right: 12, top: 7, bottom: 7 })
            .borderRadius(8)
            .backgroundColor(this.theme.tokens.accentSoft)
            .onClick(() => {
              this.submitSearch()
            })
          if (this.drive.searchMode) {
            Text('清除')
              .fontSize(11.5)
              .fontColor(this.theme.tokens.textSecondary)
              .padding({ left: 8, right: 8, top: 7, bottom: 7 })
              .onClick(() => {
                this.clearSearch()
              })
          }
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 2, bottom: 4 })
        .alignItems(VerticalAlign.Center)
      }
      Row({ space: 8 }) {
        Text(this.drive.onlyVideos ? '仅看视频 ✓' : '仅看视频')
          .fontSize(11.5)
          .fontColor(this.theme.tokens.textSecondary)
          .padding({ left: 9, right: 9, top: 5, bottom: 5 })
          .borderRadius(7)
          .backgroundColor(this.theme.tokens.surface)
          .border({ width: 0.5, color: this.theme.tokens.border })
          .onClick(() => {
            this.drive.onlyVideos = !this.drive.onlyVideos
          })
        Text(this.drive.sortAsc ? '名称正序' : '名称倒序')
          .fontSize(11.5)
          .fontColor(this.theme.tokens.textSecondary)
          .padding({ left: 9, right: 9, top: 5, bottom: 5 })
          .borderRadius(7)
          .backgroundColor(this.theme.tokens.surface)
          .border({ width: 0.5, color: this.theme.tokens.border })
          .onClick(() => {
            this.drive.sortAsc = !this.drive.sortAsc
          })
        Blank()
        if (this.drive.searchMode) {
          Text(`搜索「${this.drive.query}」`)
            .fontSize(11)
            .fontColor(this.theme.tokens.textSecondary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 2, bottom: 4 })
      .alignItems(VerticalAlign.Center)
      if (this.drive.loading && this.drive.entries.length === 0) {
        LoadingView()
      } else if (this.drive.error.length > 0) {
        ErrorView({ message: this.drive.error, onRetry: () => {
          if (this.drive.searchMode) {
            this.drive.search(this.drive.query)
          } else {
            this.drive.loadDrive(true)
          }
        } })
      } else if (this.drive.visibleDriveEntries().length === 0) {
        EmptyView({
          message: this.drive.searchMode ? '没有找到匹配的文件' : '这个目录是空的',
          hint: this.drive.onlyVideos ? '可尝试关闭「仅看视频」查看全部文件' : '',
        })
      } else {
        List({ space: 6 }) {
          Repeat<QuarkEntry>(this.drive.visibleDriveEntries())
            .each((ri: RepeatItem<QuarkEntry>) => {
              ListItem() {
                this.driveRow(ri.item)
              }
            })
            .key((e: QuarkEntry): string => e.fid)
            .virtualScroll({ totalCount: this.drive.visibleDriveEntries().length })
        }
        .width('100%')
        .layoutWeight(1)
        .scrollBar(BarState.Off)
        .padding({ left: 16, right: 16, bottom: 16 })
        .onReachEnd(() => {
          if (this.drive.hasMore && !this.drive.searchMode) {
            this.drive.loadMoreDrive()
          }
        })
      }
    }
    .width('100%')
    .layoutWeight(1)
  }

  @Builder
  driveRow(e: QuarkEntry) {
    Row({ space: 10 }) {
      if (e.isDir) {
        Row()
          .width(20)
          .height(15)
          .borderRadius(3)
          .border({ width: 1.5, color: this.theme.tokens.accent })
      } else {
        Row()
          .width(0)
          .height(0)
          .border({ width: { left: 8, top: 5, bottom: 5 }, color: this.theme.tokens.textSecondary })
      }
      Column({ space: 2 }) {
        Text(e.fileName)
          .fontSize(13)
          .fontWeight(500)
          .fontColor(this.theme.tokens.textPrimary)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        if (e.tags.length > 0 || e.size > 0) {
          Text(e.tags.length > 0 ? e.tags.join(' · ') : `${Math.round(e.size / 1024 / 1024)} MB`)
            .fontSize(10.5)
            .fontColor(this.theme.tokens.textSecondary)
            .maxLines(1)
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      if (e.isDir) {
        Row()
          .width(6)
          .height(6)
          .border({ width: { right: 1.5, bottom: 1.5 }, color: this.theme.tokens.textSecondary })
          .rotate({ angle: -45 })
      }
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 10, bottom: 10 })
    .borderRadius(10)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(VerticalAlign.Center)
    .onClick(() => {
      this.playDriveItem(e)
    })
  }

  @Builder
  shareBrowser() {
    Column() {
      this.crumbBar(this.shareCrumbLabels(), (index: number): void => {
        this.drive.goShareCrumb(index)
      })
      if (this.shareBusy || (this.drive.loading && this.drive.shareEntries.length === 0)) {
        LoadingView()
      } else if (this.drive.error.length > 0) {
        Column({ space: 10 }) {
          ErrorView({ message: this.drive.error, onRetry: () => {
            if (this.drive.sharePwdId.length > 0) {
              this.drive.openShare(this.drive.sharePwdId)
            } else {
              this.drive.exitShare()
            }
          } })
          Text('返回我的网盘')
            .fontSize(12)
            .fontColor(this.theme.tokens.textSecondary)
            .padding({ left: 12, right: 12, top: 8, bottom: 8 })
            .onClick(() => {
              this.drive.exitShare()
            })
        }
        .width('100%')
        .padding({ left: 16, right: 16 })
        .alignItems(HorizontalAlign.Start)
      } else if (this.drive.visibleShareEntries().length === 0) {
        EmptyView({
          message: this.drive.onlyVideos ? '这个目录没有视频' : '这个目录是空的',
          hint: this.drive.shareCrumbs.length > 1 ? '返回上一级看看' : '',
        })
      } else {
        List({ space: 6 }) {
          Repeat<QuarkShareEntry>(this.drive.visibleShareEntries())
            .each((ri: RepeatItem<QuarkShareEntry>) => {
              ListItem() {
                this.shareRow(ri.item)
              }
            })
            .key((e: QuarkShareEntry): string => e.fid)
            .virtualScroll({ totalCount: this.drive.visibleShareEntries().length })
        }
        .width('100%')
        .layoutWeight(1)
        .scrollBar(BarState.Off)
        .padding({ left: 16, right: 16, bottom: 16 })
        .onReachEnd(() => {
          if (this.drive.shareHasMore) {
            this.drive.loadMoreShare()
          }
        })
      }
    }
    .width('100%')
    .layoutWeight(1)
  }

  @Builder
  shareRow(e: QuarkShareEntry) {
    Row({ space: 10 }) {
      if (e.isDir) {
        Row()
          .width(20)
          .height(15)
          .borderRadius(3)
          .border({ width: 1.5, color: this.theme.tokens.accent })
      } else {
        Row()
          .width(0)
          .height(0)
          .border({ width: { left: 8, top: 5, bottom: 5 }, color: this.theme.tokens.textSecondary })
      }
      Column({ space: 2 }) {
        Text(e.fileName)
          .fontSize(13)
          .fontWeight(500)
          .fontColor(this.theme.tokens.textPrimary)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        if (e.tags.length > 0 || e.size > 0) {
          Text(e.tags.length > 0 ? e.tags.join(' · ') : `${Math.round(e.size / 1024 / 1024)} MB`)
            .fontSize(10.5)
            .fontColor(this.theme.tokens.textSecondary)
            .maxLines(1)
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      if (e.isDir) {
        Row()
          .width(6)
          .height(6)
          .border({ width: { right: 1.5, bottom: 1.5 }, color: this.theme.tokens.textSecondary })
          .rotate({ angle: -45 })
      }
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 10, bottom: 10 })
    .borderRadius(10)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(VerticalAlign.Center)
    .onClick(() => {
      this.playShareItem(e)
    })
  }
}
