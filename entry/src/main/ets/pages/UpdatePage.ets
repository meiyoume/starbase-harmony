import {
  HARMONY_CNB_RELEASES_PAGE, HARMONY_GITHUB_REPO_URL, HARMONY_GITHUB_UPDATE_API,
  checkUpdate, cnbFromGithub, pageMaxWidth, parseCnbReleasesPage,
} from 'starbase-core'
import { CinemaTopBar } from '../components/CinemaTopBar'
import { Navigator } from '../platform/Navigator'
import { HarmonyHttpTransport } from '../platform/HarmonyHttpTransport'
import { writeClipboardText } from '../platform/SystemBridge'
import { ThemeStore, appTheme } from '../store/ThemeStore'
import { appUi } from '../store/UiState'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
const CURRENT_VERSION = '1.0.0'

/**
 * 检查更新：CNB 发布页第一优先（国内免登录直连），拿不到结果再回落 GitHub releases API。
 * 下载/复制链接同样 CNB 在前、GitHub 兜底。
 */
@Entry
@ComponentV2
export struct UpdatePage {
  @Local theme: ThemeStore = appTheme()
  @Local busy: boolean = false
  @Local compared: boolean = false
  @Local statusText: string = ''
  @Local state: string = ''
  @Local remoteTag: string = ''
  @Local source: string = ''
  @Local notes: string[] = []
  @Local assetName: string = ''
  @Local assetSize: number = 0
  @Local cnbLink: string = ''
  @Local githubLink: string = ''
  @Local message: string = ''
  private readonly transport: HarmonyHttpTransport = new HarmonyHttpTransport()

  aboutToDisappear(): void {
    this.transport.destroy()
  }

  private async fetchText(url: string, headers: Record<string, string>): Promise<string> {
    try {
      const resp = await this.transport.send({ url: url, method: 'GET', headers: headers, body: '' })
      if (resp.status < 200 || resp.status > 299) {
        return ''
      }
      return resp.body
    } catch (e) {
      return ''
    }
  }

  private async check(): Promise<void> {
    if (this.busy) {
      return
    }
    this.busy = true
    this.message = ''
    this.statusText = '正在检查 CNB 发布页…'
    this.notes = []
    this.assetName = ''
    this.cnbLink = ''
    this.githubLink = ''
    this.compared = true
    try {
      const cnbHtml = await this.fetchText(HARMONY_CNB_RELEASES_PAGE, { 'User-Agent': UA })
      let githubJson: Object | null = null
      if (parseCnbReleasesPage(cnbHtml) === null) {
        this.statusText = 'CNB 暂无结果，正在尝试 GitHub…'
        const ghBody = await this.fetchText(HARMONY_GITHUB_UPDATE_API, {
          'User-Agent': UA, 'Accept': 'application/vnd.github+json',
        })
        if (ghBody.length > 0) {
          try {
            githubJson = JSON.parse(ghBody) as Object
          } catch (e) {
            githubJson = null
          }
        }
      }
      const res = checkUpdate({ currentName: CURRENT_VERSION, cnbHtml: cnbHtml, githubJson: githubJson })
      const decision = res.decision
      this.remoteTag = res.remoteTag
      this.source = res.source
      this.notes = res.notes
      if (decision.kind === 'update') {
        const asset = decision.asset
        this.assetName = asset.name
        this.assetSize = asset.size
        this.assetUrlSetup(asset.url, res.remoteTag, asset.name)
        this.state = 'update'
        this.statusText = `发现新版本 ${res.remoteTag}（来自 ${res.source === 'cnb' ? 'CNB' : 'GitHub'}）`
        this.message = ''
      } else if (decision.kind === 'no_asset') {
        this.state = 'no_asset'
        this.statusText = `远端版本 ${res.remoteTag} 没有可用安装包`
      } else {
        this.state = res.source === 'none' ? 'error' : 'up_to_date'
        this.statusText = res.source === 'none' ? '暂时无法连接更新源，请稍后再试' : `已是最新版本 ${CURRENT_VERSION}`
      }
    } catch (e) {
      this.state = 'error'
      this.statusText = `检查更新失败：${(e as Error).message}`
    }
    this.busy = false
  }

  private assetUrlSetup(rawUrl: string, tag: string, name: string): void {
    const cnb = cnbFromGithub(rawUrl)
    this.cnbLink = cnb.length > 0 ? cnb : (rawUrl.indexOf('cnb.cool') >= 0 ? rawUrl : '')
    this.githubLink = rawUrl.indexOf('github.com') >= 0
      ? rawUrl
      : `${HARMONY_GITHUB_REPO_URL}/releases/download/${tag}/${name}`
  }

  private async copy(url: string, label: string): Promise<void> {
    if (url.length === 0) {
      return
    }
    try {
      await writeClipboardText(url)
      this.message = `已复制${label}下载链接`
    } catch (e) {
      this.message = '复制失败，请稍后重试'
    }
  }

  private sizeText(bytes: number): string {
    if (bytes <= 0) {
      return ''
    }
    const mb = bytes / 1024 / 1024
    return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
  }

  private sourceLabel(): string {
    if (this.source === 'cnb') {
      return 'CNB（国内直连首选）'
    }
    if (this.source === 'github') {
      return 'GitHub（兜底）'
    }
    return ''
  }

  build() {
    Column() {
      Column() {
        CinemaTopBar({ title: '检查更新' }) {
          Text('返回')
            .fontSize(12)
            .fontColor(this.theme.tokens.textSecondary)
            .padding({ left: 10, right: 10, top: 8, bottom: 8 })
            .onClick(() => {
              Navigator.back(this.getUIContext())
            })
        }
        Scroll() {
          Column({ space: 12 }) {
            this.versionCard()
            if (this.statusText.length > 0) {
              Text(this.statusText)
                .fontSize(12.5)
                .lineHeight(18)
                .fontColor(this.theme.tokens.textSecondary)
            }
            if (this.message.length > 0) {
              Text(this.message)
                .fontSize(11.5)
                .fontColor(this.theme.tokens.accent)
            }
            if (this.state === 'update') {
              this.assetCard()
              if (this.notes.length > 0) {
                this.notesCard()
              }
            }
            if (this.compared) {
              this.sourceCard()
            }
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
      .constraintSize({ maxWidth: pageMaxWidth('narrow') })
    }
    .width('100%')
    .height('100%')
    .padding({ top: appUi().statusBarHeightVp, bottom: appUi().navBarHeightVp })
    .backgroundColor(this.theme.tokens.bg)
    .alignItems(HorizontalAlign.Center)
  }

  @Builder
  title(text: string) {
    Text(text)
      .fontSize(14)
      .fontWeight(600)
      .fontColor(this.theme.tokens.textPrimary)
  }

  @Builder
  actionChip(label: string, primary: boolean, action: () => void) {
    Text(label)
      .fontSize(12.5)
      .fontWeight(primary ? 600 : 500)
      .fontColor(primary ? this.theme.tokens.onAccent : this.theme.tokens.textPrimary)
      .padding({ left: 15, right: 15, top: 9, bottom: 9 })
      .borderRadius(18)
      .backgroundColor(primary ? this.theme.tokens.accent : this.theme.tokens.surfaceElevated)
      .border({ width: primary ? 0 : 0.5, color: this.theme.tokens.borderStrong })
      .onClick(() => {
        action()
      })
  }

  @Builder
  versionCard() {
    Column({ space: 8 }) {
      this.title('星幕影院 · 鸿蒙版')
      Text(`当前版本 ${CURRENT_VERSION}`)
        .fontSize(12.5)
        .fontColor(this.theme.tokens.textSecondary)
      Text('优先检查 CNB 国内发布页，拿不到结果再回落 GitHub。安装包下载链接同样 CNB 在前。')
        .fontSize(11.5)
        .lineHeight(17)
        .fontColor(this.theme.tokens.textSecondary)
      Row() {
        this.actionChip(this.busy ? '检查中…' : '检查更新', true, () => {
          this.check()
        })
      }
    }
    .width('100%')
    .padding(14)
    .borderRadius(13)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  assetCard() {
    Column({ space: 8 }) {
      this.title('新版本安装包')
      Text(this.assetName.length > 0 ? this.assetName : '未命名安装包')
        .fontSize(12.5)
        .fontColor(this.theme.tokens.textPrimary)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      if (this.assetSize > 0) {
        Text(this.sizeText(this.assetSize))
          .fontSize(11.5)
          .fontFeature('"tnum" on')
          .fontColor(this.theme.tokens.textSecondary)
      }
      Text(this.cnbLink.length > 0 ? '下载首选：CNB 国内直连（免登录）' : 'CNB 链接暂不可用，使用 GitHub 兜底')
        .fontSize(11.5)
        .fontColor(this.theme.tokens.textSecondary)
      Row({ space: 8 }) {
        if (this.cnbLink.length > 0) {
          this.actionChip('复制 CNB 下载链接', true, () => {
            this.copy(this.cnbLink, ' CNB ')
          })
        }
        if (this.githubLink.length > 0) {
          this.actionChip('复制 GitHub 兜底', false, () => {
            this.copy(this.githubLink, ' GitHub ')
          })
        }
      }
    }
    .width('100%')
    .padding(14)
    .borderRadius(13)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  notesCard() {
    Column({ space: 6 }) {
      this.title('更新要点')
      ForEach(this.notes, (n: string) => {
        Text(`· ${n}`)
          .fontSize(12)
          .lineHeight(18)
          .fontColor(this.theme.tokens.textSecondary)
      }, (n: string): string => n)
    }
    .width('100%')
    .padding(14)
    .borderRadius(13)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  sourceCard() {
    Column({ space: 6 }) {
      this.title('检测结果')
      Text(this.remoteTag.length > 0 ? `远端版本：${this.remoteTag}` : '远端版本：未获取')
        .fontSize(12)
        .fontColor(this.theme.tokens.textSecondary)
      if (this.sourceLabel().length > 0) {
        Text(`命中源：${this.sourceLabel()}`)
          .fontSize(12)
          .fontColor(this.theme.tokens.textSecondary)
      }
    }
    .width('100%')
    .padding(14)
    .borderRadius(13)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(HorizontalAlign.Start)
  }
}
