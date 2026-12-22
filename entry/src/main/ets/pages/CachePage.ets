import { pageMaxWidth } from 'starbase-core'
import { CinemaTopBar } from '../components/CinemaTopBar'
import { Navigator } from '../platform/Navigator'
import { CacheStore, appCache } from '../store/CacheStore'
import { appQuarkDrive } from '../store/QuarkDriveStore'
import { ThemeStore, appTheme } from '../store/ThemeStore'
import { appUi } from '../store/UiState'

const LIMIT_CHOICES: number[] = [256, 512, 1024, 2048]

/**
 * 缓存控制台：海报缓存 / 临时转存文件 / 观看记录三类统计，上限与看完即焚开关，分类清理。
 */
@Entry
@ComponentV2
export struct CachePage {
  @Local theme: ThemeStore = appTheme()
  @Local cache: CacheStore = appCache()
  @Local message: string = ''
  @Local busy: boolean = false

  aboutToAppear(): void {
    this.cache.refresh()
  }

  private async setLimit(mb: number): Promise<void> {
    await this.cache.setLimitMb(mb)
    this.message = `缓存上限已设为 ${this.cache.limitMb} MB`
  }

  private async toggleDeleteOnFinish(): Promise<void> {
    await this.cache.setDeleteOnFinish(!this.cache.deleteOnFinish)
    this.message = this.cache.deleteOnFinish ? '已开启看完自动清理临时转存' : '已关闭看完自动清理'
  }

  private async clearKind(kind: string): Promise<void> {
    if (this.busy) {
      return
    }
    this.busy = true
    const msg = await this.cache.clearByKind(kind)
    this.cache.refresh()
    this.busy = false
    this.message = msg
  }

  build() {
    Column() {
      Column() {
        CinemaTopBar({ title: '缓存控制台' }) {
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
            this.statsRow()
            this.limitCard()
            this.deleteCard()
            this.cleanupCard()
            if (this.message.length > 0) {
              Text(this.message)
                .fontSize(12)
                .fontColor(this.theme.tokens.textSecondary)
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
  statCell(label: string, value: string, sub: string) {
    Column({ space: 3 }) {
      Text(value)
        .fontSize(20)
        .fontWeight(700)
        .fontFeature('"tnum" on')
        .fontColor(this.theme.tokens.textPrimary)
      Text(label)
        .fontSize(12)
        .fontWeight(500)
        .fontColor(this.theme.tokens.textPrimary)
      Text(sub)
        .fontSize(10.5)
        .fontColor(this.theme.tokens.textSecondary)
    }
    .layoutWeight(1)
    .padding(12)
    .borderRadius(12)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  statsRow() {
    Row({ space: 8 }) {
      this.statCell('海报缓存', `${this.cache.imageCount}`, '张')
      this.statCell('临时转存', `${this.cache.tempCount}`, '个文件')
      this.statCell('观看记录', `${this.cache.historyCount}`, '条')
    }
    .width('100%')
  }

  @Builder
  sectionTitle(text: string) {
    Text(text)
      .fontSize(14)
      .fontWeight(600)
      .fontColor(this.theme.tokens.textPrimary)
  }

  @Builder
  chip(label: string, active: boolean, action: () => void) {
    Text(label)
      .fontSize(12)
      .fontWeight(active ? 600 : 400)
      .fontColor(active ? this.theme.tokens.onAccent : this.theme.tokens.textSecondary)
      .padding({ left: 12, right: 12, top: 8, bottom: 8 })
      .borderRadius(16)
      .backgroundColor(active ? this.theme.tokens.accent : this.theme.tokens.surfaceElevated)
      .border({ width: 0.5, color: this.theme.tokens.border })
      .onClick(() => {
        action()
      })
  }

  @Builder
  limitCard() {
    Column({ space: 8 }) {
      this.sectionTitle('缓存上限')
      Text('用于控制海报与临时缓存的预算上限（MB）')
        .fontSize(11.5)
        .fontColor(this.theme.tokens.textSecondary)
      List({ space: 7 }) {
        ForEach(LIMIT_CHOICES, (mb: number) => {
          ListItem() {
            this.chip(`${mb} MB`, this.cache.limitMb === mb, () => {
              this.setLimit(mb)
            })
          }
        }, (mb: number): string => mb.toString())
      }
      .listDirection(Axis.Horizontal)
      .scrollBar(BarState.Off)
      .height(36)
      .width('100%')
    }
    .width('100%')
    .padding(14)
    .borderRadius(13)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  deleteCard() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Column({ space: 2 }) {
          this.sectionTitle('看完自动清理临时转存')
          Text('播放进度 ≥95% 退出时删除 /星幕临时影院 白名单文件，未看完保留')
            .fontSize(11)
            .lineHeight(16)
            .fontColor(this.theme.tokens.textSecondary)
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)
        Text(this.cache.deleteOnFinish ? '已开启' : '已关闭')
          .fontSize(12)
          .fontWeight(600)
          .fontColor(this.cache.deleteOnFinish ? this.theme.tokens.accent : this.theme.tokens.textSecondary)
          .padding({ left: 12, right: 12, top: 8, bottom: 8 })
          .borderRadius(16)
          .backgroundColor(this.cache.deleteOnFinish ? this.theme.tokens.accentSoft : this.theme.tokens.surfaceElevated)
          .onClick(() => {
            this.toggleDeleteOnFinish()
          })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
    }
    .width('100%')
    .padding(14)
    .borderRadius(13)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  cleanupCard() {
    Column({ space: 8 }) {
      this.sectionTitle('分类清理')
      Text(`白名单临时转存文件 ${appQuarkDrive().tempFids.length} 个`)
        .fontSize(11.5)
        .fontColor(this.theme.tokens.textSecondary)
      Row({ space: 8 }) {
        this.chip(this.busy ? '清理中…' : '清海报', false, () => {
          this.clearKind('images')
        })
        this.chip('清临时转存', false, () => {
          this.clearKind('temp')
        })
        this.chip('清观看记录', false, () => {
          this.clearKind('history')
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
}
