/**
 * 各协议响应解析（对齐安卓 PanSearchParser.parse / PanAltParsers / PanHtmlSearchParser）。
 * 全部"永不抛异常"：脏数据一律跳过。
 */
import { arrOf, objOf, strOf } from '../quark/models'
import {
  cleanTitle, detectBadges, extractPassword, isNonVideoResource, makeResource, parseJsonText, quarkShareId,
  type PanResource,
} from './pan-parser'

/** PanSou 兼容 JSON：新版 `data.merged_by_type.quark[]` 与旧版 `data.results[].links[]` 两种形状都解析，按 shareId 去重 */
export function parsePanSouJson(root: unknown, source: string): PanResource[] {
  const o = objOf(root)
  if (o === null) {
    return []
  }
  const data = objOf(o['data'])
  if (data === null) {
    return []
  }
  const out: PanResource[] = []
  const seen = new Set<string>()
  const push = (url: string, password: string, title: string, date: string): void => {
    const r = makeResource(url, password, title, date, source)
    if (r !== null && !seen.has(r.shareId)) {
      seen.add(r.shareId)
      out.push(r)
    }
  }
  const merged = objOf(data['merged_by_type'])
  if (merged !== null) {
    for (const raw of arrOf(merged['quark'])) {
      const it = objOf(raw)
      if (it === null) {
        continue
      }
      const note = strOf(it['note'])
      push(strOf(it['url']), strOf(it['password']), note.length > 0 ? note : strOf(it['title']), strOf(it['datetime']))
    }
  }
  for (const raw of arrOf(data['results'])) {
    const it = objOf(raw)
    if (it === null) {
      continue
    }
    const title = strOf(it['title']).length > 0 ? strOf(it['title']) : strOf(it['name'])
    const date = strOf(it['datetime']).length > 0 ? strOf(it['datetime']) : strOf(it['date'])
    for (const l of arrOf(it['links'])) {
      const link = objOf(l)
      if (link === null || strOf(link['url']).length === 0) {
        continue
      }
      push(strOf(link['url']), strOf(link['password']), title, date)
    }
  }
  return out
}

/** SSE 逐行 JSON（`data: {...}` 每行一条），`url` 直接是明文夸克链 */
export function parseSsePlain(raw: string, source: string): PanResource[] {
  if (raw.trim().length === 0) {
    return []
  }
  const out: PanResource[] = []
  const seen = new Set<string>()
  for (const line of raw.split('\n')) {
    const t = line.trim()
    if (t.indexOf('data:') !== 0) {
      continue
    }
    const payload = t.substring(5).trim()
    // `线路：夸克`、`[DONE]`、心跳注释都不是结果
    if (payload.length === 0 || payload === '[DONE]' || payload.charAt(0) !== '{') {
      continue
    }
    const o = objOf(parseJsonText(payload))
    if (o === null) {
      continue
    }
    // `\/` 转义要归一
    const url = strOf(o['url']).split('\\/').join('/')
    const id = quarkShareId(url)
    if (id.length === 0 || seen.has(id)) {
      continue
    }
    seen.add(id)
    const title = cleanTitle(strOf(o['title']).length > 0 ? strOf(o['title']) : strOf(o['note']))
    const pwd = strOf(o['password']).length > 0 ? strOf(o['password']) : extractPassword(url)
    out.push({
      shareId: id,
      url: `https://pan.quark.cn/s/${id}`,
      password: pwd.toUpperCase(),
      title: title.length > 0 ? title : id,
      badges: detectBadges(`${title} ${strOf(o['title'])}`),
      source,
      publishedAt: strOf(o['datetime']),
    })
  }
  return out
}

export interface HashItem {
  hash: string
  title: string
  datetime: string
}

/** SSE 里"url 不是链接而是站内哈希"的条目（需逐条二次解密） */
export function parseSseHashes(raw: string): HashItem[] {
  if (raw.trim().length === 0) {
    return []
  }
  const out: HashItem[] = []
  for (const line of raw.split('\n')) {
    const t = line.trim()
    if (t.indexOf('data:') !== 0) {
      continue
    }
    const payload = t.substring(5).trim()
    if (payload.charAt(0) !== '{') {
      continue
    }
    const o = objOf(parseJsonText(payload))
    if (o === null) {
      continue
    }
    const u = strOf(o['url'])
    if (u.length === 0) {
      continue
    }
    const normalized = u.split('\\/').join('/')
    // 已经是明文链的跳过
    if (quarkShareId(normalized).length > 0) {
      continue
    }
    out.push({ hash: normalized, title: strOf(o['title']), datetime: strOf(o['datetime']) })
  }
  return out
}

/** pansou.top 的 `/api/other/save_url` 响应：`{"data":{"url":"https://pan.quark.cn/s/x"}}` */
export function parseSaveUrl(raw: string): string {
  if (raw.trim().length === 0) {
    return ''
  }
  const o = objOf(parseJsonText(raw))
  if (o === null) {
    return ''
  }
  const d = objOf(o['data'])
  return d === null ? '' : strOf(d['url']).split('\\/').join('/')
}

/** yunso.net 的 `Data[]` 数组：混有迅雷 / UC，只保留夸克 */
export function parseYunso(raw: string, source: string): PanResource[] {
  const root = objOf(parseJsonText(raw))
  if (root === null) {
    return []
  }
  const out: PanResource[] = []
  const seen = new Set<string>()
  for (const item of arrOf(root['Data'])) {
    const o = objOf(item)
    if (o === null) {
      continue
    }
    const kind = strOf(o['Scrurlname'])
    const url = strOf(o['Scrurl'])
    const id = quarkShareId(url)
    if (id.length === 0 || seen.has(id)) {
      continue
    }
    // 类型字段有值时必须明确是夸克；为空则信任 url 本身
    if (kind.length > 0 && kind !== '夸克') {
      continue
    }
    seen.add(id)
    const title = cleanTitle(strOf(o['ScrName']))
    const pwd = strOf(o['Scrpass']).length > 0 ? strOf(o['Scrpass']) : extractPassword(url)
    out.push({
      shareId: id,
      url: `https://pan.quark.cn/s/${id}`,
      password: pwd.toUpperCase(),
      title: title.length > 0 ? title : id,
      badges: detectBadges(title),
      source,
      publishedAt: millisToIso(strOf(o['addtime'])),
    })
  }
  return out
}

/** 13 位毫秒时间戳 → `yyyy-MM-ddTHH:mm:ss`（纯算术，不依赖宿主时区） */
export function millisToIso(raw: string): string {
  if (!/^\d+$/.test(raw.trim())) {
    return ''
  }
  const ms = Number(raw.trim())
  if (!(ms > 0)) {
    return ''
  }
  const sec = Math.trunc(ms / 1000)
  const days = Math.trunc(sec / 86400)
  let rem = sec % 86400
  const hh = Math.trunc(rem / 3600)
  rem %= 3600
  const mm = Math.trunc(rem / 60)
  const ss = rem % 60
  // 自 1970-01-01 起的天数 → 公历年月日（civil_from_days）
  const z = days + 719468
  const era = z >= 0 ? Math.trunc(z / 146097) : Math.trunc((z - 146096) / 146097)
  const doe = z - era * 146097
  const yoe = Math.trunc((doe - Math.trunc(doe / 1460) + Math.trunc(doe / 36524) - Math.trunc(doe / 146096)) / 365)
  const y = yoe + era * 400
  const doy = doe - (365 * yoe + Math.trunc(yoe / 4) - Math.trunc(yoe / 100))
  const mp = Math.trunc((5 * doy + 2) / 153)
  const d = doy - Math.trunc((153 * mp + 2) / 5) + 1
  const m = mp < 10 ? mp + 3 : mp - 9
  const year = m <= 2 ? y + 1 : y
  const two = (n: number): string => (n < 10 ? `0${n}` : `${n}`)
  const four = (n: number): string => (n < 1000 ? `${'0'.repeat(4 - String(n).length)}${n}` : `${n}`)
  return `${four(year)}-${two(m)}-${two(d)}T${two(hh)}:${two(mm)}:${two(ss)}`
}

/* ============================ 服务端直出 HTML ============================ */

const HTML_LINK_RE = /https?:\/\/pan\.quark\.cn\/s\/([0-9a-zA-Z]{6,})(?:\?[^\s"'<>]*)?/g
const HTML_PWD_RE = /(?:提取码|访问码|密码)\s*[:：]?\s*([0-9a-zA-Z]{4})/

function stripTags(s: string): string {
  return s
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

const NAV_WORDS = ['首页', '搜索', '登录', '注册', '关于', '联系', '免责', '声明', '导航', '更多', '热门']

function pickTitle(window: string): string {
  const segs = window
    .split('|')
    .join('\n')
    .split('·')
    .join('\n')
    .split('—')
    .join('\n')
    .split('-')
    .join('\n')
    .split('\n')
    .map((x) => x.trim())
    .filter((x) => x.length >= 4)
  if (segs.length === 0) {
    return ''
  }
  const candidates = segs.filter((s) => !NAV_WORDS.some((w) => s === w || s.indexOf(w) === 0))
  const pool = candidates.length > 0 ? candidates : segs
  const wellSized = pool.find((s) => s.length >= 8 && s.length <= 90)
  if (wellSized !== undefined) {
    return wellSized
  }
  let longest = pool[0]
  for (const s of pool) {
    if (s.length > longest.length) {
      longest = s
    }
  }
  return longest.substring(0, 120)
}

/** 服务端直出 HTML：以分享链接为锚点，取其前面 240 字符的可见文本作标题 */
export function parsePanHtml(html: string, sourceName: string): PanResource[] {
  if (html.trim().length === 0 || html.toLowerCase().indexOf('pan.quark.cn') < 0) {
    return []
  }
  const out: PanResource[] = []
  const seen = new Set<string>()
  HTML_LINK_RE.lastIndex = 0
  for (;;) {
    const m = HTML_LINK_RE.exec(html)
    if (m === null) {
      break
    }
    const shareId = m[1] ?? ''
    if (shareId.length === 0 || seen.has(shareId)) {
      continue
    }
    seen.add(shareId)
    const linkStart = m.index
    const start = Math.max(0, linkStart - 240)
    const window = stripTags(html.substring(start, linkStart))
    const title = pickTitle(window)
    const inUrl = /[?&]pwd=([0-9a-zA-Z]{4})/.exec(m[0])
    const nearby = HTML_PWD_RE.exec(window)
    const inUrlPwd = inUrl === null || inUrl[1] === undefined ? '' : inUrl[1]
    const nearbyPwd = nearby === null || nearby[1] === undefined ? '' : nearby[1]
    const password = inUrlPwd.length > 0 ? inUrlPwd : nearbyPwd
    const finalTitle = title.length > 0 ? title : `夸克资源 ${shareId}`
    out.push({
      shareId,
      url: `https://pan.quark.cn/s/${shareId}`,
      password,
      title: finalTitle,
      badges: detectBadges(finalTitle),
      source: sourceName,
      publishedAt: '',
    })
  }
  HTML_LINK_RE.lastIndex = 0
  return out
}

/** 解密后的哈希条目 → 资源（解密失败的空串跳过） */
export function resourceFromDecryptedHash(item: HashItem, realUrl: string, source: string): PanResource | null {
  if (realUrl.length === 0) {
    return null
  }
  const id = quarkShareId(realUrl)
  if (id.length === 0) {
    return null
  }
  const title = cleanTitle(item.title)
  if (isNonVideoResource(title)) {
    return null
  }
  return {
    shareId: id,
    url: `https://pan.quark.cn/s/${id}`,
    password: extractPassword(realUrl),
    title: title.length > 0 ? title : id,
    badges: detectBadges(title),
    source,
    publishedAt: item.datetime,
  }
}

/** 候选打分：解密名额有限，优先给"像正片"的条目 */
export function hashScore(title: string): number {
  const t = title.toLowerCase()
  let s = 0
  if (/4k|2160/.test(t)) {
    s += 30
  }
  if (/蓝光|原盘|remux|bdrip/.test(t)) {
    s += 22
  }
  if (/1080/.test(t)) {
    s += 18
  }
  if (/中字|国语|中英|双语/.test(t)) {
    s += 12
  }
  if (/合集|全集|打包/.test(t)) {
    s -= 8
  }
  return s
}
