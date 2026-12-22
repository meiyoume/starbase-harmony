import { pageMaxWidth, type SyncMember } from 'starbase-core'
import { CinemaTopBar } from '../components/CinemaTopBar'
import { FieldLabel, MonoTextField } from '../components/MonoTextField'
import { Navigator } from '../platform/Navigator'
import { writeClipboardText } from '../platform/SystemBridge'
import { applySyncBufferGate } from '../store/PlayerController'
import { SettingsStore, appSettings } from '../store/SettingsStore'
import { SyncStore, appSync } from '../store/SyncStore'
import { ThemeStore, appTheme } from '../store/ThemeStore'
import { appUi } from '../store/UiState'

/**
 * 一起看管理：绑定/生成邀请口令、在线成员、缓冲互等开关、重连/断开/解绑。
 * 口令只在用户主动点击时复制到剪贴板，页面日志与文案不打印 secret。
 */
@Entry
@ComponentV2
export struct SyncManagePage {
  @Local theme: ThemeStore = appTheme()
  @Local sync: SyncStore = appSync()
  @Local settings: SettingsStore = appSettings()
  @Local nickname: string = ''
  @Local inviteInput: string = ''
  @Local serverUrl: string = ''
  @Local secret: string = ''
  @Local inviteOut: string = ''
  @Local message: string = ''
  @Local confirmUnbind: boolean = false

  aboutToAppear(): void {
    this.nickname = this.settings.nickname
  }

  private connectionLabel(): string {
    const c = this.sync.state.connection
    if (c === 'connected') {
      return '已连接'
    }
    if (c === 'connecting') {
      return '连接中…'
    }
    if (c === 'reconnecting') {
      return '重连中…'
    }
    if (c === 'auth_failed') {
      return '口令失效'
    }
    return '未连接'
  }

  private async saveNickname(raw: string): Promise<string> {
    const nick = raw.trim().length > 0 ? raw.trim() : '鸿蒙用户'
    await this.settings.setNickname(nick)
    this.nickname = nick
    return nick
  }

  private async joinRoom(): Promise<void> {
    const text = this.inviteInput.trim()
    if (text.length === 0) {
      this.message = '请先粘贴对方发来的邀请口令'
      return
    }
    const nick = await this.saveNickname(this.nickname)
    const ok = this.sync.bind(text, nick)
    if (ok) {
      this.inviteInput = ''
      this.message = '口令已识别，正在连接房间…'
    } else {
      this.message = '口令无法识别或缺少房间信息'
    }
  }

  private async createInvite(): Promise<void> {
    const server = this.serverUrl.trim()
    const sec = this.secret.trim()
    if (server.length === 0 || (server.indexOf('wss://') !== 0 && server.indexOf('ws://') !== 0)) {
      this.message = '请填写 wss:// 开头的中继地址'
      return
    }
    if (sec.length === 0) {
      this.message = '请填写中继房间口令'
      return
    }
    const nick = await this.saveNickname(this.nickname)
    const token = this.sync.createInvite(server, sec, nick)
    this.inviteOut = token
    try {
      await writeClipboardText(token)
      this.message = '已生成邀请口令并复制到剪贴板，发给电脑版/安卓版即可'
    } catch (e) {
      this.message = '邀请口令已生成，但复制失败，请手动长按复制'
    }
  }

  private async copyOut(): Promise<void> {
    if (this.inviteOut.length === 0) {
      return
    }
    try {
      await writeClipboardText(this.inviteOut)
      this.message = '已复制邀请口令'
    } catch (e) {
      this.message = '复制失败，请长按口令手动复制'
    }
  }

  private reconnect(): void {
    if (this.sync.state.connection === 'connected') {
      this.sync.resume()
      this.message = '已发送连接探活'
      return
    }
    if (this.sync.connectSaved()) {
      this.message = '正在重新连接房间…'
    } else {
      this.message = '还没有保存的绑定，请先粘贴口令绑定'
    }
  }

  private disconnect(): void {
    this.sync.disconnect()
    this.message = '已断开连接（保留绑定，下次可重连）'
  }

  private async toggleBufferGate(): Promise<void> {
    const next = !this.settings.syncBufferGate
    await this.settings.setSyncBufferGate(next)
    applySyncBufferGate(next)
  }

  private unbind(): void {
    if (!this.confirmUnbind) {
      this.confirmUnbind = true
      return
    }
    this.sync.unbind()
    this.confirmUnbind = false
    this.inviteOut = ''
    this.message = '已解绑并清除房间口令'
  }

  private members(): SyncMember[] {
    return this.sync.state.snapshot.members
  }

  build() {
    Column() {
      Column() {
        CinemaTopBar({ title: '一起看管理' }) {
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
            this.statusCard()
            this.joinCard()
            this.createCard()
            this.membersCard()
            this.optionsCard()
            if (this.message.length > 0) {
              Text(this.message)
                .fontSize(12)
                .lineHeight(18)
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
  statusCard() {
    Column({ space: 8 }) {
      Row() {
        this.cardTitle('连接状态')
        Blank()
        Text(this.connectionLabel())
          .fontSize(12)
          .fontWeight(500)
          .fontColor(this.sync.state.connection === 'connected' ? this.theme.tokens.accent : this.theme.tokens.textSecondary)
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      Text(this.sync.state.bound ? `已绑定 · 房间 ${this.sync.state.roomId}` : '还没有绑定任何一起看房间')
        .fontSize(11.5)
        .fontColor(this.theme.tokens.textSecondary)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      if (this.sync.state.peerNickname.length > 0) {
        Text(`在线影友：${this.sync.state.peerNickname}`)
          .fontSize(11.5)
          .fontColor(this.theme.tokens.textSecondary)
      }
      if (this.sync.state.lastError !== null) {
        Text(`最近错误：${this.sync.state.lastError}`)
          .fontSize(11.5)
          .fontColor(this.theme.tokens.error)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      Row({ space: 8 }) {
        this.actionText(this.sync.state.connection === 'connected' ? '探活' : '重连', true, () => {
          this.reconnect()
        })
        if (this.sync.state.connection !== 'disconnected') {
          this.actionText('断开', false, () => {
            this.disconnect()
          })
        }
        if (this.sync.state.bound) {
          this.actionText(this.confirmUnbind ? '确认解绑' : '解绑', false, () => {
            this.unbind()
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
  joinCard() {
    Column({ space: 8 }) {
      this.cardTitle('加入房间')
      Text('把电脑版或安卓版生成的邀请口令粘贴到这里即可一键绑定并连入。')
        .fontSize(11.5)
        .lineHeight(17)
        .fontColor(this.theme.tokens.textSecondary)
      Column({ space: 5 }) {
        FieldLabel({ text: '昵称' })
        MonoTextField({
          value: this.nickname,
          placeholder: '房间内显示的名字',
          minHeight: 46,
          onChange: (v: string) => {
            this.nickname = v
          },
          onSubmit: () => {
            this.joinRoom()
          },
        })
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      Column({ space: 5 }) {
        FieldLabel({ text: '邀请口令' })
        MonoTextField({
          value: this.inviteInput,
          placeholder: '粘贴 STARBASE-SYNC:// 口令或整段分享文案',
          minHeight: 70,
          onChange: (v: string) => {
            this.inviteInput = v
          },
          onSubmit: () => {
            this.joinRoom()
          },
        })
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      Row() {
        this.actionText('绑定并加入', true, () => {
          this.joinRoom()
        })
      }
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
  createCard() {
    Column({ space: 8 }) {
      this.cardTitle('生成邀请口令')
      Text('填写自己中继服务的 wss 地址与房间口令，生成后复制给对方。')
        .fontSize(11.5)
        .lineHeight(17)
        .fontColor(this.theme.tokens.textSecondary)
      Column({ space: 5 }) {
        FieldLabel({ text: '中继地址（wss://）' })
        MonoTextField({
          value: this.serverUrl,
          placeholder: 'wss://your-relay.example:8448/ws',
          minHeight: 46,
          onChange: (v: string) => {
            this.serverUrl = v
          },
          onSubmit: () => {
            this.createInvite()
          },
        })
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      Column({ space: 5 }) {
        FieldLabel({ text: '房间口令' })
        MonoTextField({
          value: this.secret,
          placeholder: '中继服务配置的口令',
          password: true,
          minHeight: 46,
          onChange: (v: string) => {
            this.secret = v
          },
          onSubmit: () => {
            this.createInvite()
          },
        })
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      Row({ space: 8 }) {
        this.actionText('生成并复制', true, () => {
          this.createInvite()
        })
        if (this.inviteOut.length > 0) {
          this.actionText('再次复制', false, () => {
            this.copyOut()
          })
        }
      }
      if (this.inviteOut.length > 0) {
        Text(this.inviteOut)
          .fontSize(11)
          .lineHeight(16)
          .fontColor(this.theme.tokens.textSecondary)
          .maxLines(5)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
          .padding(10)
          .borderRadius(9)
          .backgroundColor(this.theme.tokens.surfaceElevated)
          .border({ width: 0.5, color: this.theme.tokens.border })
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
  membersCard() {
    Column({ space: 8 }) {
      this.cardTitle(`在线成员（${this.members().length}）`)
      if (this.members().length === 0) {
        Text(this.sync.state.connection === 'connected' ? '房间里暂时只有你' : '连接后显示房间成员')
          .fontSize(11.5)
          .fontColor(this.theme.tokens.textSecondary)
      } else {
        ForEach(this.members(), (m: SyncMember) => {
          Row({ space: 8 }) {
            Text(m.nickname.length > 0 ? m.nickname : '影友')
              .fontSize(12.5)
              .fontColor(this.theme.tokens.textPrimary)
              .layoutWeight(1)
            Text(m.presence === 'watching' ? '观影中' : '待机')
              .fontSize(11)
              .fontColor(m.presence === 'watching' ? this.theme.tokens.accent : this.theme.tokens.textSecondary)
            if (m.buffering) {
              Text('缓冲中')
                .fontSize(11)
                .fontColor(this.theme.tokens.textSecondary)
            }
          }
          .width('100%')
          .padding({ top: 4, bottom: 4 })
          .alignItems(VerticalAlign.Center)
        }, (m: SyncMember): string => m.clientId)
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
  optionsCard() {
    Column({ space: 8 }) {
      this.cardTitle('同步选项')
      Row({ space: 8 }) {
        Column({ space: 2 }) {
          Text('缓冲互等')
            .fontSize(12.5)
            .fontColor(this.theme.tokens.textPrimary)
          Text('对方缓冲时自动暂停等你，恢复后一起继续')
            .fontSize(11)
            .fontColor(this.theme.tokens.textSecondary)
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)
        Text(this.settings.syncBufferGate ? '已开启' : '已关闭')
          .fontSize(12)
          .fontWeight(600)
          .fontColor(this.settings.syncBufferGate ? this.theme.tokens.accent : this.theme.tokens.textSecondary)
          .padding({ left: 12, right: 12, top: 8, bottom: 8 })
          .borderRadius(16)
          .backgroundColor(this.settings.syncBufferGate ? this.theme.tokens.accentSoft : this.theme.tokens.surfaceElevated)
          .onClick(() => {
            this.toggleBufferGate()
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
}
