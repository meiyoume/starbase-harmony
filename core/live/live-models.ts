/**
 * 直播模型（对齐安卓 live/LiveModels.kt + CctvChannels.kt + SourceUrlValidator.kt + LiveSourceKind.kt）。
 */
import { objOf, strOf } from '../quark/models'
import { type LiveLine, type RawChannel } from './live-parser'

export type { LiveLine, RawChannel }

export interface LiveChannel {
  /** 稳定 id：`group\u0000name`，收藏与上次观看不随源刷新漂移 */
  id: string
  name: string
  group: string
  lines: LiveLine[]
  logo: string
  /** 快手房间号（非空时表示这条线要现解析真实 hls） */
  ksRoomId: string
}

export interface LiveGroup {
  name: string
  channels: LiveChannel[]
}

export function liveStableId(group: string, name: string): string {
  return `${group}\u0000${name}`
}

export function liveHeadersOf(o: Record<string, unknown>): Record<string, string> {
  const m: Record<string, string> = {}
  const ua = strOf(o['ua'])
  const ref = strOf(o['referer'])
  const org = strOf(o['origin'])
  if (ua.length > 0) {
    m['User-Agent'] = ua
  }
  if (ref.length > 0) {
    m['Referer'] = ref
  }
  if (org.length > 0) {
    m['Origin'] = org
  }
  const h = objOf(o['headers'])
  if (h !== null) {
    for (const k of Object.keys(h)) {
      const v = strOf(h[k])
      if (k.length > 0 && v.length > 0) {
        m[k] = v
      }
    }
  }
  return m
}

export function liveChannelIsPlayable(ch: LiveChannel): boolean {
  return ch.lines.length > 0
}

/** 把解析出的原始频道转成正式频道（同组同名去重） */
export function toLiveChannels(raw: ReadonlyArray<RawChannel>, fallbackGroup: string = '直播'): LiveChannel[] {
  const out: LiveChannel[] = []
  const seen = new Set<string>()
  for (const r of raw) {
    const name = r.name.trim()
    if (name.length === 0) {
      continue
    }
    const group = (r.group.length > 0 ? r.group : fallbackGroup).trim()
    const id = liveStableId(group, name)
    if (seen.has(id)) {
      continue
    }
    const lines: LiveLine[] = []
    if (r.url.length > 0) {
      lines.push({ url: r.url, headers: r.headers })
    }
    for (const a of r.alts) {
      if (a.url.length > 0) {
        lines.push({ url: a.url, headers: a.headers })
      }
    }
    if (lines.length === 0) {
      continue
    }
    seen.add(id)
    out.push({ id, name, group, lines, logo: '', ksRoomId: '' })
  }
  return out
}

export interface LiveCatalog {
  groups: LiveGroup[]
  favorites: Set<string>
  hidden: Set<string>
}

/** 按分组取可见频道：收藏置顶 + 隐藏过滤；按 LiveGroup 归属过滤，不靠频道自己的 group 字段 */
export function liveVisibleIn(cat: LiveCatalog, groupName: string | null): LiveChannel[] {
  let base: LiveChannel[]
  if (groupName === null || groupName.length === 0 || groupName === '全部') {
    base = liveAllChannels(cat)
  } else if (groupName === '收藏') {
    base = liveAllChannels(cat).filter((c) => cat.favorites.has(c.id))
  } else {
    const g = cat.groups.find((x) => x.name === groupName)
    base = g === undefined ? [] : g.channels
  }
  const visible = base.filter((c) => !cat.hidden.has(c.id))
  return visible.sort((a, b) => (cat.favorites.has(a.id) ? 0 : 1) - (cat.favorites.has(b.id) ? 0 : 1))
}

export function liveAllChannels(cat: LiveCatalog): LiveChannel[] {
  const out: LiveChannel[] = []
  for (const g of cat.groups) {
    for (const c of g.channels) {
      out.push(c)
    }
  }
  return out
}

export function liveTotalVisible(cat: LiveCatalog): number {
  return liveAllChannels(cat).filter((c) => !cat.hidden.has(c.id)).length
}

/** 可见的收藏数（隐藏的台既不在列表里，也不该计数） */
export function liveFavoriteCount(cat: LiveCatalog): number {
  return liveAllChannels(cat).filter((c) => cat.favorites.has(c.id) && !cat.hidden.has(c.id)).length
}

export function liveChannelById(cat: LiveCatalog, id: string): LiveChannel | null {
  return liveAllChannels(cat).find((c) => c.id === id) ?? null
}

/** 分组名清单：收藏（有收藏时）+ 全部 + 各实际分组 */
export function liveTabNames(cat: LiveCatalog): string[] {
  const out: string[] = []
  if (liveFavoriteCount(cat) > 0) {
    out.push('收藏')
  }
  out.push('全部')
  for (const g of cat.groups) {
    if (g.name.trim().length > 0) {
      out.push(g.name)
    }
  }
  return out
}

/** 上/下一台（在当前可见列表里循环）；delta +1 下一台 / -1 上一台 */
export function liveStep(cat: LiveCatalog, id: string, delta: number, groupName: string | null = null): LiveChannel | null {
  const list = liveVisibleIn(cat, groupName)
  if (list.length === 0) {
    return null
  }
  const idx = list.findIndex((c) => c.id === id)
  if (idx < 0) {
    return list[0]
  }
  const n = list.length
  return list[(((idx + delta) % n) + n) % n]
}

/** 把原始频道按组归拢成 LiveGroup（空组不输出） */
export function liveGroupsFrom(raw: ReadonlyArray<RawChannel>, fallbackGroup: string = '直播'): LiveGroup[] {
  const order: string[] = []
  const byGroup = new Map<string, LiveChannel[]>()
  for (const c of toLiveChannels(raw, fallbackGroup)) {
    let list = byGroup.get(c.group)
    if (list === undefined) {
      list = []
      byGroup.set(c.group, list)
      order.push(c.group)
    }
    list.push(c)
  }
  return order.map((name) => ({ name, channels: byGroup.get(name) ?? [] }))
}

/* ============================ 央视官方 ============================ */

export interface CctvChannel {
  slug: string
  name: string
  /** 2 字台标缩写（`CCTV-5+ 体育赛事` → `C5+`） */
  short: string
}

export const CCTV_GROUP = '央视官方'

/** 18 套央视直播；slug 与官网 `https://tv.cctv.com/live/<slug>/` 逐字一致，CCTV-16 走 `cctv4k` */
export const CCTV_CHANNELS: ReadonlyArray<CctvChannel> = [
  { slug: 'cctv1', name: 'CCTV-1 综合', short: 'C1' },
  { slug: 'cctv2', name: 'CCTV-2 财经', short: 'C2' },
  { slug: 'cctv3', name: 'CCTV-3 综艺', short: 'C3' },
  { slug: 'cctv4', name: 'CCTV-4 中文国际', short: 'C4' },
  { slug: 'cctv5', name: 'CCTV-5 体育', short: 'C5' },
  { slug: 'cctv5plus', name: 'CCTV-5+ 体育赛事', short: 'C5+' },
  { slug: 'cctv6', name: 'CCTV-6 电影', short: 'C6' },
  { slug: 'cctv7', name: 'CCTV-7 国防军事', short: 'C7' },
  { slug: 'cctv8', name: 'CCTV-8 电视剧', short: 'C8' },
  { slug: 'cctvjilu', name: 'CCTV-9 纪录', short: 'C9' },
  { slug: 'cctv10', name: 'CCTV-10 科教', short: 'C10' },
  { slug: 'cctv11', name: 'CCTV-11 戏曲', short: 'C11' },
  { slug: 'cctv12', name: 'CCTV-12 社会与法', short: 'C12' },
  { slug: 'cctv13', name: 'CCTV-13 新闻', short: 'C13' },
  { slug: 'cctvchild', name: 'CCTV-14 少儿', short: 'C14' },
  { slug: 'cctv15', name: 'CCTV-15 音乐', short: 'C15' },
  { slug: 'cctv17', name: 'CCTV-17 农业农村', short: 'C17' },
  { slug: 'cctv4k', name: 'CCTV-16 奥林匹克', short: 'C16' },
]

export function cctvLiveUrl(slug: string): string {
  return `https://tv.cctv.com/live/${slug}/`
}

export function cctvNameOf(slug: string): string {
  return CCTV_CHANNELS.find((c) => c.slug === slug)?.name ?? slug
}

function cctvNorm(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s\-_.]/g, '').replace(/(频道|高清|超清)$/, '')
}

/** 台名 → slug（`CCTV-1 综合` / `CCTV1` / `cctv-1` 都认） */
export function cctvSlugOf(name: string): string {
  const want = cctvNorm(name)
  if (want.length === 0) {
    return ''
  }
  return CCTV_CHANNELS.find((c) => cctvNorm(c.name) === want || cctvNorm(c.slug) === want)?.slug ?? ''
}

/** 这条地址是不是"央视官方网页直播"（需要走 WebView）。host 必须精确等于或子域属于 cctv.com */
export function isCctvPageUrl(url: string): boolean {
  const u = url.trim()
  if (u.length === 0 || (u.indexOf('http://') !== 0 && u.indexOf('https://') !== 0)) {
    return false
  }
  const afterScheme = u.substring(u.indexOf('://') + 3)
  const host = afterScheme.split('/')[0].split('?')[0].split('#')[0].toLowerCase()
  if (host !== 'cctv.com' && !host.endsWith('.cctv.com')) {
    return false
  }
  return u.indexOf('/live/') >= 0
}

/** 从央视直播页地址里抽 slug；不是央视直播页返回空串 */
export function cctvSlugFromPageUrl(url: string): string {
  if (!isCctvPageUrl(url)) {
    return ''
  }
  const m = /\/live\/([A-Za-z0-9]+)\/?/.exec(url)
  return m === null || m[1] === undefined ? '' : m[1]
}

/* ============================ 源地址白名单 ============================ */

export type SourceUrlResult =
  | { readonly ok: true; readonly normalized: string }
  | { readonly ok: false; readonly reason: string }

/**
 * 校验并规范化用户手输的源地址：只放行 http/https，必须有主机名，拒绝内嵌空白。
 * 这是一道白名单闸门 —— `file://` 会退化成读本地文件，`javascript:` / `data:` 会被当脚本执行。
 */
export function validateSourceUrl(raw: string): SourceUrlResult {
  const s = raw.trim()
  if (s.length === 0) {
    return { ok: false, reason: '地址不能为空' }
  }
  if (/\s/.test(s)) {
    return { ok: false, reason: '地址里不能有空格或换行' }
  }
  const idx = s.indexOf('://')
  if (idx <= 0) {
    return { ok: false, reason: '缺少 http:// 或 https://' }
  }
  const scheme = s.substring(0, idx).toLowerCase()
  if (scheme !== 'http' && scheme !== 'https') {
    return { ok: false, reason: `只支持 http/https，不支持 ${scheme}://` }
  }
  const rest = s.substring(idx + 3)
  if (rest.trim().length === 0) {
    return { ok: false, reason: '地址缺少主机名' }
  }
  const hostEnd = [rest.indexOf('/'), rest.indexOf('?'), rest.indexOf('#')].filter((i) => i >= 0).reduce((a, b) => Math.min(a, b), rest.length)
  const host = rest.substring(0, hostEnd)
  if (host.length === 0 || host[0] === '/' || host[0] === ':') {
    return { ok: false, reason: '地址缺少主机名' }
  }
  return { ok: true, normalized: `${scheme}://${rest}` }
}

export function isValidSourceUrl(raw: string): boolean {
  return validateSourceUrl(raw).ok
}
