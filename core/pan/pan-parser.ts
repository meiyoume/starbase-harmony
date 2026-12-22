/**
 * 搜盘结果模型与共用纯函数（对齐安卓 PanSearchParser.kt）。
 * 字段全部来自接口原文，不含任何 UI 文案。
 */
import { objOf, strOf } from '../quark/models'

export interface PanResource {
  /** 夸克分享 ID */
  shareId: string
  /** 规范链接：`https://pan.quark.cn/s/<id>`（不含提取码查询串） */
  url: string
  /** 提取码，空串 = 没给 */
  password: string
  /** 清洗后的标题 */
  title: string
  /** 规格徽章 */
  badges: string[]
  /** 来源显示名 */
  source: string
  /** 源给的发布时间（原文，可能为空） */
  publishedAt: string
}

export interface PanSourceStat {
  id: string
  name: string
  ok: boolean
  count: number
  error: string
  ms: number
  /** true = 这次没发请求，因为它正在冷却 */
  cooled: boolean
}

export interface PanSearchResult {
  query: string
  items: PanResource[]
  sources: PanSourceStat[]
  cached: boolean
  /** 还有几个源正在路上；0 = 这一帧就是最终结果 */
  searchingCount: number
}

export function isFinalFrame(r: PanSearchResult): boolean {
  return r.searchingCount <= 0
}

export type PanProtocol = 'json' | 'sse' | 'sse_hash' | 'html' | 'yunso'

export interface PanSourceConfig {
  id: string
  name: string
  endpoint: string
  enabled: boolean
  builtin: boolean
  protocol: PanProtocol
  /** `POST`（JSON body）或 `GET`（查询串）；非 GET 一律按 POST 处理 */
  method: string
}

export function methodUpperOf(src: PanSourceConfig): 'GET' | 'POST' {
  return src.method.trim().toUpperCase() === 'GET' ? 'GET' : 'POST'
}

/** 分享链接里的 ID；主机名忽略大小写，分享 ID 保留原始大小写 */
const QUARK_ID_RE = /(?:pan|drive)\.quark\.cn\/s\/([A-Za-z0-9]{4,})/i

/** 从任意文本里抠出夸克分享 ID；空串 = 不是夸克链接 */
export function quarkShareId(url: string): string {
  const m = QUARK_ID_RE.exec(url)
  return m === null || m[1] === undefined ? '' : m[1]
}

/** 规格徽章的识别顺序（先命中先显示）；同一维度只留第一个命中 */
const BADGE_RULES: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: '原盘', re: /原盘|BDMV|ISO(?![0-9])/i },
  { label: '4K', re: /4K|2160[Pp]|UHD/i },
  { label: '蓝光', re: /蓝光|Blu-?ray|BDRip|REMUX/i },
  { label: '1080P', re: /1080[Pp]/ },
  { label: '720P', re: /720[Pp]/ },
  { label: '杜比视界', re: /杜比视界|Dolby\s*Vision|DV(?![A-Za-z])/i },
  { label: 'HDR', re: /HDR(?:10)?(?![A-Za-z])/i },
  { label: '合集', re: /合集|全集|全\s*\d+\s*季|季全|打包/ },
  { label: '国语中字', re: /国语中字|国配|中字|简中|简体|字幕/ },
]
const RES_GROUP = new Set(['4K', '1080P', '720P'])

export function detectBadges(text: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const rule of BADGE_RULES) {
    if (!rule.re.test(text)) {
      continue
    }
    const group = RES_GROUP.has(rule.label) ? 'res' : rule.label
    if (seen.has(group)) {
      continue
    }
    seen.add(group)
    out.push(rule.label)
  }
  return out
}

const NON_VIDEO_MARK = /(?:azw3|epub|mobi|pdf|djvu|kindle|电子书|全套书|有声书|有声剧|听书|广播剧|评书|漫画全集|小说全本|txt全集|网课|教程全套|\bmp3\b|\bflac\b|\bwav\b|\bdsd\b|\bape\b|无损音乐|原声带|原声大碟|\bost\b|剧本|台词本|课件|讲义)/i
const VIDEO_MARK = /(?:4k|2160p?|1080p?|720p?|蓝光|原盘|remux|bdrip|web-?dl|h\.?265|x265|中字|国语|电影|剧集)/i

/** 这条结果是不是明显不是影视的资源（电子书 / 有声书 / 音乐 / 剧本） */
export function isNonVideoResource(title: string): boolean {
  if (title.trim().length === 0) {
    return false
  }
  if (!NON_VIDEO_MARK.test(title)) {
    return false
  }
  // 带影视反证 → 仍算影视（"4K 修复版 附原著 epub"）
  return !VIDEO_MARK.test(title)
}

/** 从任意文本里抠出提取码：`?pwd=` 查询串、中文标签 */
export function extractPassword(text: string): string {
  const q = /[?&]pwd=([A-Za-z0-9]{4})\b/.exec(text)
  if (q !== null && q[1] !== undefined) {
    return q[1].toUpperCase()
  }
  const t = /(?:密码|提取码|提取碼|密碼)\s*[:：]?\s*([A-Za-z0-9]{4})\b/.exec(text)
  return t !== null && t[1] !== undefined ? t[1].toUpperCase() : ''
}

/** 清理标题：换行压空格、去开头的 emoji / 装饰符号、合并连续空白 */
export function cleanTitle(raw: string): string {
  let s = raw.replace(/[\r\n\t]+/g, ' ')
  s = s.replace(/^[\s\uD800-\uDBFF\uDC00-\uDFFF\u2600-\u27BF\u2B00-\u2BFF·•\-—–]+/, '')
  s = s.replace(/\s{2,}/g, ' ')
  return s.trim()
}

/** 把一条命中拼成规范化的资源 */
export function makeResource(
  rawUrl: string, rawPassword: string, rawTitle: string, publishedAt: string, source: string,
): PanResource | null {
  const shareId = quarkShareId(rawUrl)
  if (shareId.length === 0) {
    return null
  }
  const pwd = rawPassword.trim().toUpperCase()
  const clean = cleanTitle(rawTitle)
  return {
    shareId,
    url: `https://pan.quark.cn/s/${shareId}`,
    password: pwd.length > 0 ? pwd : extractPassword(rawUrl),
    title: clean.length > 0 ? clean : shareId,
    badges: detectBadges(`${clean} ${rawTitle}`),
    source,
    publishedAt,
  }
}

/** 搜索词归一化：去零宽字符、年份括号、季数、冒号 */
export function normalizeKeyword(raw: string): string {
  let s = raw
  s = s.replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, '')
  s = s.replace(/[(（]\s*(?:19|20)\d{2}\s*[)）]/g, ' ')
  s = s.replace(/\s*(?:第\s*[一二三四五六七八九十\d]+\s*季|Season\s*\d+)\s*/gi, ' ')
  s = s.replace(/[:：]/g, ' ')
  s = s.replace(/\s{2,}/g, ' ')
  return s.trim()
}

/** 完整片名 0 条时，提取更短的主标题补搜；缩短后无意义则返回空串 */
export function simplifyKeyword(raw: string): string {
  const norm = normalizeKeyword(raw)
  if (norm.length <= 3) {
    return ''
  }
  const firstSeg = norm.replace(/\s*[·•\-—–].*$/, '').split(' ')[0].trim()
  if (firstSeg.length >= 2 && firstSeg !== norm) {
    return firstSeg
  }
  const noDigit = firstSeg.replace(/\s*\d+$/, '').trim()
  return noDigit.length >= 2 && noDigit !== norm ? noDigit : ''
}

/** URL 编码（空格用 %20，不用 form 语义的 +） */
export function encodeUrlComponent(s: string): string {
  return encodeURIComponent(s).replace(/[+'()]/g, (c: string): string => {
    const hex: Record<string, string> = { '+': '%20', "'": '%27', '(': '%28', ')': '%29' }
    return hex[c] ?? c
  })
}

/** 拼请求 URL：`{kw}` 占位 > 已有 `?kw=` > 追加 */
export function buildSearchUrl(endpoint: string, keyword: string): string {
  const kw = encodeUrlComponent(keyword)
  if (endpoint.indexOf('{kw}') >= 0) {
    return endpoint.split('{kw}').join(kw)
  }
  if (/[?&]kw=/.test(endpoint)) {
    return endpoint
  }
  return endpoint + (endpoint.indexOf('?') >= 0 ? '&' : '?') + 'kw=' + kw
}

/** PanSou 兼容 JSON 的 GET 回退地址：补 cloud_types / res */
export function buildPanSouGetUrl(endpoint: string, keyword: string): string {
  const base = buildSearchUrl(endpoint, keyword)
  let out = base
  if (out.indexOf('cloud_types=') < 0) {
    out += (out.indexOf('?') >= 0 ? '&' : '?') + 'cloud_types=quark'
  }
  if (out.indexOf('res=') < 0) {
    out += (out.indexOf('?') >= 0 ? '&' : '?') + 'res=merge'
  }
  return out
}

/** PanSou 的 POST 请求体 */
export function buildPanSouPostBody(keyword: string): string {
  return JSON.stringify({ kw: keyword, res: 'merge', cloud_types: ['quark'] })
}

/** 按协议决定 GET 地址：只有 JSON 协议才追加 PanSou 自己的参数，其余一字不改 */
export function getUrlFor(src: PanSourceConfig, keyword: string): string {
  return src.protocol === 'json' ? buildPanSouGetUrl(src.endpoint, keyword) : buildSearchUrl(src.endpoint, keyword)
}

/** 按发布时间倒序；没有时间的排后面但保持原序。比较只返回 -1/0/1，不存在减法溢出 */
export function sortByTime(items: readonly PanResource[]): PanResource[] {
  const firstIndex = new Map<string, number>()
  items.forEach((it, i) => {
    if (!firstIndex.has(it.shareId)) {
      firstIndex.set(it.shareId, i)
    }
  })
  return items
    .map((item, index) => ({ item, index, t: parseTimeKey(item.publishedAt) }))
    .sort((a, b) => {
      if (a.t !== b.t) {
        return a.t > b.t ? -1 : 1
      }
      return (firstIndex.get(a.item.shareId) ?? a.index) - (firstIndex.get(b.item.shareId) ?? b.index)
    })
    .map((x) => x.item)
}

const NO_TIME = -9007199254740991

/** 宽松时间解析：只需相对顺序，识别不了返回最小值（排到最后） */
function parseTimeKey(s: string): number {
  if (s.trim().length === 0) {
    return NO_TIME
  }
  const full = /(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})/.exec(s)
  if (full !== null) {
    return timeKey(full[1], full[2], full[3], full[4], full[5], full[6])
  }
  const day = /(\d{4})-(\d{2})-(\d{2})/.exec(s)
  if (day !== null) {
    return timeKey(day[1], day[2], day[3], '0', '0', '0')
  }
  return NO_TIME
}

function timeKey(y: string | undefined, mo: string | undefined, d: string | undefined, h: string | undefined, mi: string | undefined, se: string | undefined): number {
  const a = Number(y ?? '0')
  const b = Number(mo ?? '0')
  const c = Number(d ?? '0')
  const e = Number(h ?? '0')
  const f = Number(mi ?? '0')
  const g = Number(se ?? '0')
  if (![a, b, c, e, f, g].every((n) => Number.isFinite(n))) {
    return NO_TIME
  }
  return ((((a * 12 + b) * 31 + c) * 24 + e) * 60 + f) * 60 + g
}

/** 宽容解析 JSON 文本；解析失败返回 null */
export function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

export { objOf, strOf }
