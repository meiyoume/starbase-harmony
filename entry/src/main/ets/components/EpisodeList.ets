import { episodeGridLabel, matchesEpisodeQuery, parseEpisodeBadge } from 'starbase-core'
import { ThemeStore, appTheme } from '../store/ThemeStore'
import { EpisodeRow, type EpisodeRowItem } from './EpisodeRow'

/** 原始条目：文件名 + 稳定键；徽章在列表内部解析一次并缓存 */
export interface EpisodeEntry {
  readonly fid: string
  readonly fileName: string
  readonly sizeText: string
}

/** 解析结果缓存：键 → 行数据。文件名不变就不重复解析 */
export class EpisodeRowCache {
  private map: Map<string, EpisodeRowItem> = new Map<string, EpisodeRowItem>()

  rowOf(e: EpisodeEntry, isFolder: boolean, index: number, total: number): EpisodeRowItem {
    const cached = this.map.get(e.fid)
    if (cached !== undefined) {
      return cached
    }
    let badge = ''
    let name = e.fileName
    if (!isFolder) {
      const p = parseEpisodeBadge(e.fileName)
      badge = p.badge
      if (badge.length === 0 && total > 1) {
        badge = `第${index + 1}集`
      }
      name = p.cleanName
    }
    const row: EpisodeRowItem = {
      key: (isFolder ? 'd-' : 'e-') + e.fid,
      name: name,
      badge: badge,
      subtitle: isFolder ? '文件夹' : e.sizeText,
      isFolder: isFolder,
    }
    this.map.set(e.fid, row)
    return row
  }
}

/** 列表里的一个可见项：原始下标（供回调定位）+ 稳定键 */
export interface VisibleEpisode {
  readonly index: number
  readonly fid: string
}

/**
 * 选集列表（对齐 EpisodeDirectoryList）。
 * 长列表用 Repeat 虚拟滚动（API 12 起支持，默认开启节点复用），
 * 200 集年番也只渲染屏幕内的十几行。键取文件 fid，不含下标，倒序/筛选时不重建节点。
 * ≥6 集时提供「搜集数 / 正倒序 / 列表↔网格」；网格一行放 gridColumns 个格子。
 */
@ComponentV2
export struct EpisodeList {
  @Param @Require entries: EpisodeEntry[]
  @Param folders: EpisodeEntry[] = []
  /** 平板 6 列，手机 4 列 */
  @Param gridColumns: number = 4
  @Event onPlay: (index: number) => void
  @Event onEnterFolder: (folder: EpisodeEntry) => void
  @Local filterText: string = ''
  @Local reversed: boolean = false
  @Local gridMode: boolean = false
  @Local theme: ThemeStore = appTheme()

  private cache: EpisodeRowCache = new EpisodeRowCache()

  /** 过滤 + 排序后的可见项；只在筛选条件变化时重算 */
  @Computed
  get visible(): VisibleEpisode[] {
    const out: VisibleEpisode[] = []
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i]
      if (matchesEpisodeQuery(e.fileName, i, this.filterText)) {
        out.push({ index: i, fid: e.fid })
      }
    }
    if (this.reversed) {
      out.reverse()
    }
    return out
  }

  /** 网格模式按行分块：每行的键取该行第一集的 fid */
  @Computed
  get gridRows(): VisibleEpisode[][] {
    const rows: VisibleEpisode[][] = []
    for (let i = 0; i < this.visible.length; i += this.gridColumns) {
      rows.push(this.visible.slice(i, i + this.gridColumns))
    }
    return rows
  }

  @Computed
  get folderItems(): VisibleEpisode[] {
    const out: VisibleEpisode[] = []
    for (let i = 0; i < this.folders.length; i++) {
      out.push({ index: i, fid: this.folders[i].fid })
    }
    return out
  }

  @Computed
  get showToolbar(): boolean {
    return this.entries.length >= 6
  }

  build() {
    Column() {
      if (this.showToolbar) {
        this.filterBar()
      }
      List({ space: 8 }) {
        Repeat<VisibleEpisode>(this.folderItems)
          .each((ri: RepeatItem<VisibleEpisode>) => {
            ListItem() {
              EpisodeRow({
                item: this.cache.rowOf(this.folders[ri.item.index], true, 0, this.folders.length),
                onTap: () => {
                  this.onEnterFolder(this.folders[ri.item.index])
                },
              })
            }
          })
          .key((item: VisibleEpisode): string => 'f-' + item.fid)
          .virtualScroll({ totalCount: this.folderItems.length })
        if (this.entries.length > 0 && this.visible.length === 0) {
          ListItem() {
            Text(`没有找到匹配「${this.filterText}」的集数`)
              .fontSize(12)
              .fontColor(this.theme.tokens.textSecondary)
              .width('100%')
              .textAlign(TextAlign.Center)
              .padding(14)
              .borderRadius(10)
              .backgroundColor(this.theme.tokens.surface)
              .border({ width: 0.5, color: this.theme.tokens.border })
          }
        }
        if (this.gridMode) {
          Repeat<VisibleEpisode[]>(this.gridRows)
            .each((ri: RepeatItem<VisibleEpisode[]>) => {
              ListItem() {
                Row({ space: 8 }) {
                  ForEach(ri.item, (cell: VisibleEpisode) => {
                    this.gridCell(cell.index)
                  }, (cell: VisibleEpisode): string => 'c-' + cell.fid)
                }
                .width('100%')
              }
            })
            .key((row: VisibleEpisode[]): string => 'r-' + row[0].fid)
            .virtualScroll({ totalCount: this.gridRows.length })
        } else {
          Repeat<VisibleEpisode>(this.visible)
            .each((ri: RepeatItem<VisibleEpisode>) => {
              ListItem() {
                EpisodeRow({
                  item: this.cache.rowOf(this.entries[ri.item.index], false, ri.item.index, this.entries.length),
                  onTap: () => {
                    this.onPlay(ri.item.index)
                  },
                })
              }
            })
            .key((item: VisibleEpisode): string => 'e-' + item.fid)
            .virtualScroll({ totalCount: this.visible.length })
        }
      }
      .width('100%')
      .layoutWeight(1)
      .scrollBar(BarState.Off)
      .padding({ left: 14, right: 14, top: 4, bottom: 4 })
    }
    .width('100%')
  }

  @Builder
  filterBar() {
    Row({ space: 7 }) {
      TextInput({ text: this.filterText, placeholder: '搜集数，如 205…' })
        .height(34)
        .layoutWeight(1)
        .fontSize(12)
        .fontColor(this.theme.tokens.textPrimary)
        .placeholderFont({ size: 11.5 })
        .placeholderColor(this.theme.tokens.textSecondary)
        .backgroundColor(this.theme.tokens.surface)
        .border({ width: 0.5, color: this.theme.tokens.border })
        .borderRadius(9)
        .padding({ left: 9, right: 9 })
        .onChange((v: string) => {
          this.filterText = v
        })
      this.toggleChip(this.reversed ? '倒序' : '正序', () => {
        this.reversed = !this.reversed
      })
      this.toggleChip(this.gridMode ? '列表' : '网格', () => {
        this.gridMode = !this.gridMode
      })
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 4, bottom: 4 })
  }

  @Builder
  toggleChip(label: string, action: () => void) {
    Text(label)
      .fontSize(11.5)
      .fontWeight(500)
      .fontColor(this.theme.tokens.textPrimary)
      .padding({ left: 10, right: 10, top: 7, bottom: 7 })
      .borderRadius(8)
      .backgroundColor(this.theme.tokens.surface)
      .border({ width: 0.5, color: this.theme.tokens.borderStrong })
      .onClick(() => {
        action()
      })
  }

  @Builder
  gridCell(index: number) {
    Text(episodeGridLabel(this.entries[index].fileName, index))
      .fontSize(13)
      .fontWeight(600)
      .fontFeature('"tnum" on')
      .fontColor(this.theme.tokens.textPrimary)
      .maxLines(1)
      .textOverflow({ overflow: TextOverflow.Ellipsis })
      .height(44)
      .layoutWeight(1)
      .textAlign(TextAlign.Center)
      .borderRadius(10)
      .backgroundColor(this.theme.tokens.surface)
      .border({ width: 0.5, color: this.theme.tokens.borderStrong })
      .onClick(() => {
        this.onPlay(index)
      })
  }
}
