import { formatClock, pageMaxWidth } from 'starbase-core'
import { CinemaTopBar } from '../components/CinemaTopBar'
import { Navigator } from '../platform/Navigator'
import { clearIntervalHandle, setIntervalHandle } from '../platform/PlatformTimer'
import { QuarkAuthStore, appQuarkAuth } from '../store/QuarkAuthStore'
import { ThemeStore, appTheme } from '../store/ThemeStore'
import { appUi } from '../store/UiState'

/**
 * 夸克账号与防封安全面板：展示 15 分钟风控冷却倒计时、二次确认手动解除、清内存缓存。
 * 定时器离开页面即清理；冷却截止时间已由 GuardStore 落盘，冷启动仍生效。
 */
@Entry
@ComponentV2
export struct QuarkSecurityPage {
  @Local theme: ThemeStore = appTheme()
  @Local auth: QuarkAuthStore = appQuarkAuth()
  @Local cooling: boolean = false
  @Local remainingMs: number = 0
  @Local cooldownText: string = ''
  @Local lastReason: string = ''
  @Local confirmRelease: boolean = false
  @Local message: string = ''
  private timer: number = -1

  aboutToAppear(): void {
    this.refresh()
    this.timer = setIntervalHandle(() => {
      this.refresh()
    }, 1000)
  }

  aboutToDisappear(): void {
    if (this.timer !== -1) {
      clearIntervalHandle(this.timer)
      this.timer = -1
    }
  }

  private refresh(): void {
    this.cooling = this.auth.isCoolingDown()
    this.remainingMs = this.auth.remainingCooldownMs()
    this.cooldownText = this.auth.cooldownText()
    this.lastReason = this.auth.lastBlockReason()
  }

  private async openLogin(): Promise<void> {
    await Navigator.push(this.getUIContext(), 'pages/QuarkLoginPage', {})
  }

  private releaseCooldown(): void {
    if (!this.confirmRelease) {
      this.confirmRelease = true
      return
    }
    this.auth.clearCooldownManually()
    this.confirmRelease = false
    this.message = '已手动解除风控冷却，请谨慎继续请求'
    this.refresh()
  }

  private clearCaches(): void {
    this.auth.clearGuardCaches()
    this.message = '已清理目录/直链内存缓存（不影响登录态）'
  }

  build() {
    Column() {
      Column() {
        CinemaTopBar({ title: '夸克账号与安全' }) {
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
            this.accountCard()
            this.cooldownCard()
            this.guardCard()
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
  cardTitle(title: string) {
    Text(title)
      .fontSize(14)
      .fontWeight(600)
      .fontColor(this.theme.tokens.textPrimary)
  }

  @Builder
  actionText(label: string, primary: boolean, action: () => void) {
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
  accountCard() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        this.cardTitle('账号状态')
        Blank()
        Text(this.auth.loggedIn ? '已登录' : '未登录')
          .fontSize(12)
          .fontWeight(500)
          .fontColor(this.auth.loggedIn ? this.theme.tokens.accent : this.theme.tokens.textSecondary)
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      if (this.auth.loggedIn) {
        Text(this.auth.nickname.length > 0 ? this.auth.nickname : '夸克账号')
          .fontSize(13)
          .fontColor(this.theme.tokens.textPrimary)
        if (this.auth.ownerTag().length > 0) {
          Text(`同账号识别标签：${this.auth.ownerTag()}`)
            .fontSize(11)
            .fontColor(this.theme.tokens.textSecondary)
        }
        Text('凭据保存在系统加密存储；Cookie 轮换会自动回写。')
          .fontSize(11)
          .lineHeight(16)
          .fontColor(this.theme.tokens.textSecondary)
        Row({ space: 8 }) {
          this.actionText('网页重新登录', false, () => {
            this.openLogin()
          })
        }
      } else {
        Text('还没有登录夸克网盘，登录后可管理防封冷却与缓存。')
          .fontSize(11.5)
          .fontColor(this.theme.tokens.textSecondary)
        Row({ space: 8 }) {
          this.actionText('网页扫码登录', true, () => {
            this.openLogin()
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
  cooldownCard() {
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        this.cardTitle('风控冷却')
        Blank()
        Text(this.cooling ? '冷却中' : '正常')
          .fontSize(12)
          .fontWeight(600)
          .fontColor(this.cooling ? this.theme.tokens.error : this.theme.tokens.accent)
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      if (this.cooling) {
        Text(`剩余 ${formatClock(this.remainingMs)}`)
          .fontSize(20)
          .fontWeight(700)
          .fontFeature('"tnum" on')
          .fontColor(this.theme.tokens.textPrimary)
        if (this.cooldownText.length > 0) {
          Text(this.cooldownText)
            .fontSize(11.5)
            .fontColor(this.theme.tokens.textSecondary)
        }
        if (this.lastReason.length > 0) {
          Text(`触发原因：${this.lastReason}`)
            .fontSize(11.5)
            .fontColor(this.theme.tokens.textSecondary)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        Text('冷却期间不会自动重试请求，等待结束最安全；确需解除请再次确认。')
          .fontSize(11)
          .lineHeight(16)
          .fontColor(this.theme.tokens.textSecondary)
        Row({ space: 8 }) {
          this.actionText(this.confirmRelease ? '确认解除冷却' : '手动解除冷却', true, () => {
            this.releaseCooldown()
          })
          if (this.confirmRelease) {
            this.actionText('取消', false, () => {
              this.confirmRelease = false
            })
          }
        }
      } else {
        Text('当前没有风控冷却。冷却截止时间会落盘，冷启动后仍然生效。')
          .fontSize(11.5)
          .lineHeight(17)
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

  @Builder
  guardCard() {
    Column({ space: 8 }) {
      this.cardTitle('请求防封守卫')
      Text('所有夸克接口串行、限速并在风控时熔断 15 分钟。清理内存缓存不会退出登录。')
        .fontSize(11.5)
        .lineHeight(17)
        .fontColor(this.theme.tokens.textSecondary)
      Row({ space: 8 }) {
        this.actionText('清理内存缓存', false, () => {
          this.clearCaches()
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
