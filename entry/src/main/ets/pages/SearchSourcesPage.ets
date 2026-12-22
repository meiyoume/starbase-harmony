import { pageMaxWidth, type PanProtocol, type PanSourceConfig } from 'starbase-core'
import { CinemaTopBar } from '../components/CinemaTopBar'
import { Navigator } from '../platform/Navigator'
import { PanStore, appPan } from '../store/PanStore'
import { ThemeStore, appTheme } from '../store/ThemeStore'
import { appUi } from '../store/UiState'

const METHODS: string[] = ['GET', 'POST']
const PROTOCOLS: string[] = ['json', 'sse', 'sse_hash', 'html', 'yunso']

/**
 * 原生搜索源管理：内置公开源开关/测速，自定义源增删，一键恢复默认。
 */
@Entry
@ComponentV2
export struct SearchSourcesPage {
  @Local theme: ThemeStore = appTheme()
  @Local pan: PanStore = appPan()
  @Local message: string = ''
  @Local probeMsg: string = ''
  @Local busyId: string = ''
  @Local draftName: string = ''
  @Local draftEndpoint: string = ''
  @Local draftMethod: string = 'GET'
  @Local draftProtocol: string = 'json'

  private async probe(s: PanSourceConfig): Promise<void> {
    if (this.busyId.length > 0) {
      return
    }
    this.busyId = s.id
    this.probeMsg = ''
    const msg = await this.pan.probeSource(s.id)
    this.probeIdSet(s)
    this.probeMsg = `${s.name}：${msg}`
    this.busyId = ''
  }

  private probeIdSet(s: PanSourceConfig): void {
    this.message = `已测速 ${s.name}`
  }

  private addCustom(): void {
    const err = this.pan.addCustomSource(
      this.draftName, this.draftEndpoint, this.draftMethod, this.draftProtocol as PanProtocol,
    )
    if (err.length > 0) {
      this.message = err
      return
    }
    this.draftName = ''
    this.draftEndpoint = ''
    this.message = '已添加自定义搜索源'
  }

  private resetDefaults(): void {
    this.pan.resetSources()
    this.probeMsg = ''
    this.message = '已恢复默认搜索源配置'
  }

  private toggle(s: PanSourceConfig): void {
    this.pan.setSourceEnabled(s.id, !s.enabled)
    this.message = `${s.name} 已${s.enabled ? '停用' : '启用'}`
  }

  private remove(s: PanSourceConfig): void {
    this.pan.removeCustomSource(s.id)
    this.message = `已删除 ${s.name}`
  }

  build() {
    Column() {
      Column() {
        CinemaTopBar({ title: '搜索源管理' }) {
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
            this.sourcesCard()
            if (this.probeMsg.length > 0) {
              Text(this.probeMsg)
                .fontSize(11.5)
                .fontColor(this.theme.tokens.textSecondary)
            }
            if (this.message.length > 0) {
              Text(this.message)
                .fontSize(11.5)
                .fontColor(this.theme.tokens.textSecondary)
            }
            this.addCard()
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
  chip(label: string, active: boolean, action: () => void) {
    Text(label)
      .fontSize(11.5)
      .fontWeight(active ? 600 : 500)
      .fontColor(active ? this.theme.tokens.onAccent : this.theme.tokens.textPrimary)
      .padding({ left: 11, right: 11, top: 7, bottom: 7 })
      .borderRadius(15)
      .backgroundColor(active ? this.theme.tokens.accent : this.theme.tokens.surfaceElevated)
      .border({ width: active ? 0 : 0.5, color: this.theme.tokens.borderStrong })
      .onClick(() => {
        action()
      })
  }

  @Builder
  title(text: string) {
    Text(text)
      .fontSize(14)
      .fontWeight(600)
      .fontColor(this.theme.tokens.textPrimary)
  }

  @Builder
  sourcesCard() {
    Column({ space: 10 }) {
      Row() {
        this.title(`搜索源（${this.pan.configs.length}）`)
        Blank()
        Text('恢复默认')
          .fontSize(11.5)
          .fontColor(this.theme.tokens.textSecondary)
          .padding({ left: 8, right: 8, top: 5, bottom: 5 })
          .onClick(() => {
            this.resetDefaults()
          })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      ForEach(this.pan.configs, (s: PanSourceConfig) => {
        Column({ space: 7 }) {
          Row({ space: 8 }) {
            Column({ space: 2 }) {
              Row({ space: 6 }) {
                Text(s.name)
                  .fontSize(13)
                  .fontWeight(500)
                  .fontColor(this.theme.tokens.textPrimary)
                Text(s.builtin ? '内置' : '自定义')
                  .fontSize(10)
                  .fontColor(this.theme.tokens.textSecondary)
                  .padding({ left: 5, right: 5, top: 1, bottom: 1 })
                  .borderRadius(5)
                  .backgroundColor(this.theme.tokens.surfaceElevated)
              }
              Text(`${s.method} · ${s.protocol} · ${s.endpoint}`)
                .fontSize(10.5)
                .fontColor(this.theme.tokens.textSecondary)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start)
            Text(this.busyId === s.id ? '测速中' : '测速')
              .fontSize(11.5)
              .fontColor(this.theme.tokens.textSecondary)
              .padding({ left: 9, right: 9, top: 6, bottom: 6 })
              .borderRadius(8)
              .backgroundColor(this.theme.tokens.surfaceElevated)
              .onClick(() => {
                this.probe(s)
              })
          }
          .width('100%')
          .alignItems(VerticalAlign.Center)
          Row({ space: 7 }) {
            this.chip(s.enabled ? '已启用' : '已停用', s.enabled, () => {
              this.toggle(s)
            })
            if (!s.builtin) {
              this.chip('删除', false, () => {
                this.remove(s)
              })
            }
          }
        }
        .width('100%')
        .padding(11)
        .borderRadius(11)
        .backgroundColor(this.theme.tokens.surface)
        .border({ width: 0.5, color: this.theme.tokens.border })
        .alignItems(HorizontalAlign.Start)
      }, (s: PanSourceConfig): string => s.id)
    }
    .width('100%')
    .padding(14)
    .borderRadius(13)
    .backgroundColor(this.theme.tokens.surface)
    .border({ width: 0.5, color: this.theme.tokens.border })
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  addCard() {
    Column({ space: 8 }) {
      this.title('添加自定义源')
      TextInput({ text: this.draftName, placeholder: '源名称' })
        .height(40)
        .width('100%')
        .fontSize(12)
        .fontColor(this.theme.tokens.textPrimary)
        .placeholderFont({ size: 11.5 })
        .placeholderColor(this.theme.tokens.textSecondary)
        .backgroundColor(this.theme.tokens.surfaceElevated)
        .border({ width: 0.5, color: this.theme.tokens.border })
        .borderRadius(9)
        .padding({ left: 10, right: 10 })
        .onChange((v: string) => {
          this.draftName = v
        })
      TextInput({ text: this.draftEndpoint, placeholder: '接口地址（http/https）' })
        .height(40)
        .width('100%')
        .fontSize(12)
        .fontColor(this.theme.tokens.textPrimary)
        .placeholderFont({ size: 11.5 })
        .placeholderColor(this.theme.tokens.textSecondary)
        .backgroundColor(this.theme.tokens.surfaceElevated)
        .border({ width: 0.5, color: this.theme.tokens.border })
        .borderRadius(9)
        .padding({ left: 10, right: 10 })
        .onChange((v: string) => {
          this.draftEndpoint = v
        })
      Text('请求方式')
        .fontSize(11)
        .fontColor(this.theme.tokens.textSecondary)
      List({ space: 6 }) {
        ForEach(METHODS, (m: string) => {
          ListItem() {
            this.chip(m, this.draftMethod === m, () => {
              this.draftMethod = m
            })
          }
        }, (m: string): string => m)
      }
      .listDirection(Axis.Horizontal)
      .scrollBar(BarState.Off)
      .height(32)
      .width('100%')
      Text('响应协议')
        .fontSize(11)
        .fontColor(this.theme.tokens.textSecondary)
      List({ space: 6 }) {
        ForEach(PROTOCOLS, (p: string) => {
          ListItem() {
            this.chip(p, this.draftProtocol === p, () => {
              this.draftProtocol = p
            })
          }
        }, (p: string): string => p)
      }
      .listDirection(Axis.Horizontal)
      .scrollBar(BarState.Off)
      .height(32)
      .width('100%')
      Row() {
        this.chip('添加源', true, () => {
          this.addCustom()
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
