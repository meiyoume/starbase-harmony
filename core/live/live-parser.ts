/**
 * 直播列表解析（对齐安卓 engine/Live.java）。
 * 支持三种格式：TVBox txt（`名称,地址`、`分组,#genre#`）、m3u（`#EXTINF` / `group-title`）、JSON。
 * 同名同组的台合并成一个多条线路；带 `|User-Agent=..&Referer=..` 的线路头必须逐线保存。
 */
import { arrOf, objOf, strOf } from '../quark/models'

export interface LiveLine {
  url: string
  /** 这条线路专属请求头（UA / Referer / Origin） */
  headers: Record<string, string>
}

export interface RawChannel {
  name: string
  group: string
  url: string
  alts: LiveLine[]
  ua: string
  referer: string
  origin: string
  headers: Record<string, string>
}

/** 每个台最多留几条线 */
export const LIVE_MAX_LINES = 8

/** 明显已失效或根本不能当电视看的地址（只用于给线路降级，绝不拦用户自己添加的源） */
export function isStaleLiveUrl(url: string): boolean {
  if (url.length === 0) {
    return true
  }
  const u = url.toLowerCase()
  return u.indexOf('qingting.fm') >= 0 || u.indexOf('kwimgs.com') >= 0 || u.indexOf('quklive.com') >= 0 || u.indexOf('auth_key=') >= 0
}

/** 按地址判媒体源类型 */
export type LiveSourceKind = 'hls' | 'dash' | 'progressive' | 'auto'

export function liveSourceKindOf(url: string): LiveSourceKind {
  const path = url.toLowerCase().split('?')[0] ?? ''
  if (path.indexOf('.m3u8') >= 0) {
    return 'hls'
  }
  if (path.endsWith('.mpd')) {
    return 'dash'
  }
  if (path.endsWith('.mp4') || path.endsWith('.flv') || path.endsWith('.mkv') || path.endsWith('.ts') || path.endsWith('.m4v')) {
    return 'progressive'
  }
  return 'auto'
}

/** 解析类错误后该换成什么类型重试；只往 PROGRESSIVE 翻，已是 PROGRESSIVE 则返回 null */
export function liveFlipTarget(current: LiveSourceKind): LiveSourceKind | null {
  return current === 'progressive' ? null : 'progressive'
}

interface Setting {
  ua: string
  referer: string
  origin: string
  headers: Record<string, string>
}

function emptySetting(): Setting {
  return { ua: '', referer: '', origin: '', headers: {} }
}

function settingHasAny(s: Setting): boolean {
  return s.ua.length > 0 || s.referer.length > 0 || s.origin.length > 0 || Object.keys(s.headers).length > 0
}

function attrOf(line: string, key: string): string {
  const m = new RegExp(key + '="([^"]*)"').exec(line)
  return m === null || m[1] === undefined ? '' : m[1]
}

function afterEquals(line: string, key: string): string {
  const i = line.indexOf(key)
  return i < 0 ? '' : line.substring(i + key.length).trim().replace(/"/g, '')
}

function applyHeaderJson(s: Setting, json: string): void {
  const o = objOf(parseLooseJson(json.trim()))
  if (o === null) {
    return
  }
  for (const k of Object.keys(o)) {
    const v = strOf(o[k])
    if (k.length === 0) {
      continue
    }
    const lk = k.toLowerCase()
    if (lk === 'user-agent') {
      s.ua = v
    } else if (lk === 'referer') {
      s.referer = v
    } else if (lk === 'origin') {
      s.origin = v
    } else {
      s.headers[k] = v
    }
  }
}

function applySettingLine(s: Setting, line: string): void {
  if (line.indexOf('#EXTHTTP:') === 0) {
    applyHeaderJson(s, line.substring('#EXTHTTP:'.length))
    return
  }
  if (line.indexOf('#EXTVLCOPT:') === 0) {
    const v = line.substring('#EXTVLCOPT:'.length).trim()
    if (v.indexOf('http-user-agent') === 0) {
      s.ua = afterEquals(v, '=')
    } else if (v.indexOf('http-referer') === 0) {
      s.referer = afterEquals(v, '=')
    } else if (v.indexOf('http-origin') === 0) {
      s.origin = afterEquals(v, '=')
    } else if (v.indexOf('http-cookie') === 0) {
      s.headers['Cookie'] = afterEquals(v, '=')
    }
    return
  }
  if (line.indexOf('ua') === 0) {
    s.ua = afterEquals(line, 'ua=')
    return
  }
  if (line.indexOf('referer') === 0) {
    s.referer = afterEquals(line, 'referer=')
    return
  }
  if (line.indexOf('referrer') === 0) {
    s.referer = afterEquals(line, 'referrer=')
    return
  }
  if (line.indexOf('origin') === 0) {
    s.origin = afterEquals(line, 'origin=')
    return
  }
  if (line.indexOf('header=') === 0) {
    applyHeaderJson(s, line.substring('header='.length))
  }
}

function isSettingLine(line: string): boolean {
  return line.indexOf('ua=') === 0 || line.indexOf('ua =') === 0 || line.indexOf('referer=') === 0 || line.indexOf('referrer=') === 0 ||
    line.indexOf('origin=') === 0 || line.indexOf('header=') === 0 || line.indexOf('#EXTHTTP:') === 0 || line.indexOf('#EXTVLCOPT:') === 0
}

function applyQueryHeaders(s: Setting, q: string): void {
  for (const kv of q.split('&')) {
    const eq = kv.indexOf('=')
    if (eq <= 0) {
      continue
    }
    const k = kv.substring(0, eq).trim()
    const v = kv.substring(eq + 1).trim()
    const lk = k.toLowerCase()
    if (lk === 'user-agent') {
      s.ua = v
    } else if (lk === 'referer') {
      s.referer = v
    } else if (lk === 'origin') {
      s.origin = v
    } else if (k.length > 0) {
      s.headers[k] = v
    }
  }
}

function headersMapOf(ua: string, referer: string, origin: string, extra: Record<string, string>): Record<string, string> {
  const m: Record<string, string> = {}
  if (ua.length > 0) {
    m['User-Agent'] = ua
  }
  if (referer.length > 0) {
    m['Referer'] = referer
  }
  if (origin.length > 0) {
    m['Origin'] = origin
  }
  for (const k of Object.keys(extra)) {
    if (k.length > 0 && extra[k].length > 0) {
      m[k] = extra[k]
    }
  }
  return m
}

function lineHeadersOf(o: Record<string, unknown>): Record<string, string> {
  const extra: Record<string, string> = {}
  const h = objOf(o['headers'])
  if (h !== null) {
    for (const k of Object.keys(h)) {
      const v = strOf(h[k])
      if (k.length > 0 && v.length > 0) {
        extra[k] = v
      }
    }
  }
  return headersMapOf(strOf(o['ua']), strOf(o['referer']), strOf(o['origin']), extra)
}

function parseLooseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

interface Builder {
  name: string
  group: string
  lines: LiveLine[]
}

/** 合并：一条线路一个对象（带头才带 headers），同 url 去重，上限 8 条 */
function addLine(b: Builder, url: string, headers: Record<string, string>): void {
  if (url.length === 0) {
    return
  }
  for (const l of b.lines) {
    if (l.url === url) {
      return
    }
  }
  if (b.lines.length >= LIVE_MAX_LINES) {
    return
  }
  b.lines.push({ url, headers })
}

/** 名字与地址的分隔符：逗号 / 全角逗号 / 制表符，取最先出现的那个 */
function cutIndex(line: string): number {
  let best = -1
  for (const sep of [',', '\t', '，']) {
    const i = line.indexOf(sep)
    if (i <= 0) {
      continue
    }
    if (line.substring(0, i).indexOf('://') >= 0) {
      continue
    }
    if (best < 0 || i < best) {
      best = i
    }
  }
  return best
}

/**
 * 解析一份直播列表文本。
 * 分组：txt 用 `分组名,#genre#`，m3u 用 `group-title="..."`；同名同组合并为多条线路。
 */
export function parseLiveList(text: string, fallbackGroup: string = '直播'): RawChannel[] {
  if (text.length === 0) {
    return []
  }
  const t = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const fb = fallbackGroup.length > 0 ? fallbackGroup : '直播'
  const isM3u = t.indexOf('#EXTM3U') >= 0 && t.indexOf('#genre#') < 0
  const byName = new Map<string, Builder>()
  let set = emptySetting()
  let group = fb
  let pendingName: string | null = null
  let pendingGroup: string | null = null
  const EXTINF_RE = /#EXTINF:\s*(-?\d+)\s*(.*?),(.*)$/

  for (const raw of t.split('\n')) {
    const line = raw.trim()
    if (line.length === 0) {
      continue
    }
    if (isSettingLine(line)) {
      applySettingLine(set, line)
      continue
    }
    // 分组行不以 # 开头，这条判断必须在 startsWith('#') 之前
    if (line.indexOf('#genre#') >= 0) {
      const g = line.replace('#genre#', '').replace(/,/g, '').replace(/，/g, '').trim()
      if (g.length > 0) {
        group = g
      }
      set = emptySetting()
      continue
    }
    if (line.indexOf('#EXTINF') === 0) {
      const m = EXTINF_RE.exec(line)
      const title = m === null || m[3] === undefined ? '' : m[3].trim()
      const g = attrOf(line, 'group-title')
      pendingName = title.length > 0 ? title : '未命名'
      pendingGroup = g.length > 0 ? g : group
      const u = attrOf(line, 'http-user-agent')
      if (u.length > 0) {
        set.ua = u
      }
      continue
    }
    if (line.indexOf('#') === 0) {
      continue
    }
    // 地址行
    let name = pendingName
    const g = pendingGroup === null ? group : pendingGroup
    let rest = line
    if (name === null) {
      const cut = cutIndex(line)
      if (cut > 0) {
        name = line.substring(0, cut).trim()
        rest = line.substring(cut + 1).trim()
      }
    }
    pendingName = null
    pendingGroup = null
    for (const piece of rest.split('#')) {
      let u = piece.trim()
      if (u.length === 0) {
        continue
      }
      const per = emptySetting()
      const bar = u.indexOf('|')
      if (bar > 0) {
        applyQueryHeaders(per, u.substring(bar + 1))
        u = u.substring(0, bar).trim()
      }
      const dol = u.indexOf('$')
      if (dol > 0) {
        u = u.substring(0, dol).trim()
      }
      if (u.indexOf('://') < 0) {
        continue
      }
      let chName = name
      if (chName === null || chName.length === 0) {
        chName = u.replace(/^.*\//, '').replace(/\..*$/, '')
        if (chName.length === 0) {
          chName = '未命名'
        }
      }
      const eff = settingHasAny(set) ? set : per
      const headers = headersMapOf(eff.ua, eff.referer, eff.origin, eff.headers)
      const key = `${(g === null || g.length === 0 ? fb : g)}\u0001${chName}`
      let b = byName.get(key)
      if (b === undefined) {
        b = { name: chName, group: g === null || g.length === 0 ? fb : g, lines: [] }
        byName.set(key, b)
      }
      addLine(b, u, headers)
      // 单次设置：用完即清
      set = emptySetting()
    }
  }

  const out: RawChannel[] = []
  for (const b of byName.values()) {
    if (b.lines.length === 0) {
      continue
    }
    out.push({
      name: b.name,
      group: b.group,
      url: b.lines[0].url,
      alts: b.lines.slice(1),
      ua: '',
      referer: '',
      origin: '',
      headers: b.lines[0].headers,
    })
  }
  return out
}

/** JSON 形态：数组，或 `{channels:[...]}` / `{list:[...]}`；TVBox 仓库格式 `{urls:[{name,url}]}` 由上层继续拉 */
export function parseLiveJson(root: unknown, fallbackGroup: string = '直播'): RawChannel[] {
  const arr = arrOf(root)
  const o = arr.length > 0 ? null : objOf(root)
  const list = o === null ? arr : arrOf(o['channels']).length > 0 ? arrOf(o['channels']) : arrOf(o['list'])
  let out: RawChannel[] = []
  for (const item of list) {
    const c = objOf(item)
    if (c === null) {
      continue
    }
    const u = strOf(c['url'])
    if (u.length === 0) {
      continue
    }
    const base = lineHeadersOf(c)
    const lines: LiveLine[] = [{ url: u, headers: base }]
    for (const alt of arrOf(c['alts'])) {
      if (typeof alt === 'string') {
        lines.push({ url: alt.trim(), headers: base })
      } else {
        const ao = objOf(alt)
        if (ao !== null) {
          lines.push({ url: strOf(ao['url']).trim(), headers: { ...base, ...lineHeadersOf(ao) } })
        }
      }
    }
    out.push({
      name: strOf(c['name']).length > 0 ? strOf(c['name']) : (strOf(c['title']).length > 0 ? strOf(c['title']) : '未命名'),
      group: strOf(c['group']).length > 0 ? strOf(c['group']) : fallbackGroup,
      url: u,
      alts: lines.slice(1),
      ua: '',
      referer: '',
      origin: '',
      headers: base,
    })
  }
  return out
}

/** 把失效线路挪到末尾，有效线路排前面；全是失效的保持原样 */
export function demoteStaleLines(ch: RawChannel): void {
  const all: LiveLine[] = [{ url: ch.url, headers: ch.headers }, ...ch.alts]
  const good: LiveLine[] = []
  const bad: LiveLine[] = []
  for (const l of all) {
    if (isStaleLiveUrl(l.url)) {
      bad.push(l)
    } else {
      good.push(l)
    }
  }
  if (good.length === 0) {
    return
  }
  ch.url = good[0].url
  ch.headers = good[0].headers
  ch.alts = [...good.slice(1), ...bad]
}
