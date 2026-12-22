/**
 * 字幕解析（对齐安卓 SubtitleParser.kt）：SRT / ASS / SSA / VTT → 有序 cue 列表，
 * 以及二分查找当前应显示的 cue（支持多条重叠、支持延迟偏移）。
 */
export interface Cue {
  readonly startMs: number
  readonly endMs: number
  /** 已处理换行与特效标签的纯文本，可能含 `\n` */
  readonly text: string
}

export enum SubtitleFormat {
  SRT = 'srt',
  VTT = 'vtt',
  ASS = 'ass',
}

/** 格式判定 */
export function detectFormat(text: string): SubtitleFormat {
  const head = text.replace(/^\s+/, '').substring(0, 500)
  if (startsWithIgnoreCase(head, 'WEBVTT')) {
    return SubtitleFormat.VTT
  }
  if (head.indexOf('[Script Info]') >= 0 || head.indexOf('[V4+ Styles]') >= 0 || indexOfIgnoreCase(head, 'Dialogue:') >= 0) {
    return SubtitleFormat.ASS
  }
  return SubtitleFormat.SRT
}

function startsWithIgnoreCase(s: string, prefix: string): boolean {
  return s.length >= prefix.length && s.substring(0, prefix.length).toLowerCase() === prefix.toLowerCase()
}

function indexOfIgnoreCase(s: string, needle: string): number {
  return s.toLowerCase().indexOf(needle.toLowerCase())
}

/** hh:mm:ss(.|,)fff → 毫秒；毫秒段 1~3 位（`.9` = 900ms） */
function toMs(h: string, m: string, s: string, frac: string): number {
  const hh = Number(h) || 0
  const mm = Number(m) || 0
  const ss = Number(s) || 0
  const ms = Number(frac.padEnd(3, '0').substring(0, 3)) || 0
  return hh * 3600000 + mm * 60000 + ss * 1000 + ms
}

const SRT_TIME = /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/
const VTT_TIME = /(?:(\d{1,2}):)?(\d{2}):(\d{2})[.](\d{3})\s*-->\s*(?:(\d{1,2}):)?(\d{2}):(\d{2})[.](\d{3})/
const ASS_TIME = /(\d+):(\d{2}):(\d{2})[.:](\d{1,3})/

/**
 * 按"时间行"扫描，而不是按空行分块。
 * 国内大量字幕每一行之间都插了空行，按空行切块会让时间行所在的块里没有正文，全部 cue 被丢掉。
 */
function parseTimed(text: string, timeRe: RegExp, hourOptional: boolean): Cue[] {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  const ts: number[] = []
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].indexOf('-->') >= 0 && timeRe.test(lines[i])) {
      ts.push(i)
    }
  }
  if (ts.length === 0) {
    return []
  }
  timeRe.lastIndex = 0

  const out: Cue[] = []
  for (let k = 0; k < ts.length; k++) {
    const i = ts[k]
    timeRe.lastIndex = 0
    const m = timeRe.exec(lines[i])
    if (m === null) {
      continue
    }
    const endIdx = k + 1 < ts.length ? ts[k + 1] : lines.length
    const bodyLines: string[] = []
    for (let j = i + 1; j < endIdx; j++) {
      bodyLines.push(lines[j])
    }
    trimBlank(bodyLines, false)
    // 剔掉"下一条 cue 的序号"（范围里最后一行且纯数字）；只在后面确实还有 cue 时才剔
    if (k + 1 < ts.length && bodyLines.length > 0 && /^\d{1,6}$/.test(bodyLines[bodyLines.length - 1].trim())) {
      bodyLines.pop()
    }
    trimBlank(bodyLines, true)

    let start = 0
    let end = 0
    if (hourOptional) {
      const h1 = m[1] ?? ''
      const h2 = m[5] ?? ''
      start = toMs(h1, m[2] ?? '0', m[3] ?? '0', m[4] ?? '0')
      end = toMs(h2, m[6] ?? '0', m[7] ?? '0', m[8] ?? '0')
    } else {
      start = toMs(m[1] ?? '0', m[2] ?? '0', m[3] ?? '0', m[4] ?? '0')
      end = toMs(m[5] ?? '0', m[6] ?? '0', m[7] ?? '0', m[8] ?? '0')
    }
    // 时间行写坏了（end ≤ start）给 1.5s 兜底，否则这条 cue 会被过滤光
    if (end <= start) {
      end = start + 1500
    }
    out.push({ startMs: start, endMs: end, text: cleanBody(bodyLines.join('\n')) })
  }
  return out
}

/** 去掉首/尾的空行 */
function trimBlank(lines: string[], fromHead: boolean): void {
  if (fromHead) {
    while (lines.length > 0 && lines[0].trim().length === 0) {
      lines.shift()
    }
  } else {
    while (lines.length > 0 && lines[lines.length - 1].trim().length === 0) {
      lines.pop()
    }
  }
}

/** ASS / SSA：按逗号切 10 段，前 9 段固定字段，第 10 段起全部是正文 */
function parseAss(text: string): Cue[] {
  const out: Cue[] = []
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  for (const raw of lines) {
    const line = raw.trim()
    if (!startsWithIgnoreCase(line, 'Dialogue:')) {
      continue
    }
    const payload = line.substring('Dialogue:'.length).trim()
    const parts = splitLimit(payload, ',', 10)
    if (parts.length < 10) {
      continue
    }
    ASS_TIME.lastIndex = 0
    const s = ASS_TIME.exec(parts[1].trim())
    ASS_TIME.lastIndex = 0
    const e = s === null ? null : ASS_TIME.exec(parts[2].trim())
    if (s === null || e === null) {
      continue
    }
    const start = toMs(s[1] ?? '0', s[2] ?? '0', s[3] ?? '0', s[4] ?? '0')
    const end = toMs(e[1] ?? '0', e[2] ?? '0', e[3] ?? '0', e[4] ?? '0')
    out.push({ startMs: start, endMs: end, text: cleanBody(parts[9]) })
  }
  return out
}

/** 前 limit-1 个分隔符生效，其余保留在最后一段 */
function splitLimit(s: string, sep: string, limit: number): string[] {
  const out: string[] = []
  let rest = s
  while (out.length < limit - 1) {
    const i = rest.indexOf(sep)
    if (i < 0) {
      break
    }
    out.push(rest.substring(0, i))
    rest = rest.substring(i + sep.length)
  }
  out.push(rest)
  return out
}

/**
 * 清洗字幕正文：去 `{\...}` 特效码、`\N` → 换行、去 HTML 标签与实体、折叠空白。
 * 字符类外的 `}` 一律转义（与母本一致的书写纪律）。
 */
export function cleanBody(body: string): string {
  let s = body
  s = s.replace(/\{[^\}]*\}/g, '')
  s = s.replace(/\\[Nn]/g, '\n')
  s = s.replace(/<\/?(?:i|b|u|s|font|ruby|rt|c|v|lang|span)[^>]*>/gi, '')
  s = s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  s = s.replace(/[ \t]+/g, ' ')
  const lines = s.split('\n').map((l) => l.trim())
  s = lines.join('\n')
  s = s.replace(/\n{3,}/g, '\n\n')
  return s.trim()
}

/** 文本 → 有序 cue 列表（按 startMs 升序、去空、去无效区间） */
export function parseSubtitleText(text: string): Cue[] {
  if (text.trim().length === 0) {
    return []
  }
  let cues: Cue[]
  const fmt = detectFormat(text)
  if (fmt === SubtitleFormat.ASS) {
    cues = parseAss(text)
  } else if (fmt === SubtitleFormat.VTT) {
    cues = parseTimed(text, VTT_TIME, true)
  } else {
    cues = parseTimed(text, SRT_TIME, false)
  }
  const valid: Cue[] = []
  for (const c of cues) {
    if (c.text.trim().length > 0 && c.endMs > c.startMs) {
      valid.push(c)
    }
  }
  return stableSortByStart(valid)
}

function stableSortByStart(cues: Cue[]): Cue[] {
  const indexed = cues.map((c, i) => ({ c, i }))
  indexed.sort((a, b) => (a.c.startMs === b.c.startMs ? a.i - b.i : a.c.startMs - b.c.startMs))
  return indexed.map((x) => x.c)
}

/**
 * 一条字幕轨的查询索引：cue 列表 + 前缀最大结束时间。
 * 只要 prefixMaxEnd[i] > t，说明 0..i 里存在一条还没结束的 cue，必须继续往前看。
 */
export class SubtitleTrack {
  private readonly cues: Cue[]
  private readonly prefixMaxEnd: number[]

  constructor(cues: Cue[]) {
    this.cues = cues
    const arr: number[] = []
    let max = 0
    for (const c of cues) {
      if (c.endMs > max) {
        max = c.endMs
      }
      arr.push(max)
    }
    this.prefixMaxEnd = arr
  }

  /** t 时刻应显示的 cue（按时间先后） */
  at(t: number): Cue[] {
    const cues = this.cues
    const n = cues.length
    if (n === 0) {
      return []
    }
    // 最后一个 startMs <= t 的下标
    let lo = 0
    let hi = n - 1
    let idx = -1
    while (lo <= hi) {
      const mid = Math.trunc((lo + hi) / 2)
      if (cues[mid].startMs <= t) {
        idx = mid
        lo = mid + 1
      } else {
        hi = mid - 1
      }
    }
    if (idx < 0) {
      return []
    }
    const found: Cue[] = []
    for (let i = idx; i >= 0 && this.prefixMaxEnd[i] > t; i--) {
      const c = cues[i]
      if (t >= c.startMs && t < c.endMs) {
        found.push(c)
      }
    }
    return found.reverse()
  }

  get size(): number {
    return this.cues.length
  }
}

/**
 * 当前时刻的 cue，可带延迟。offsetMs > 0 表示字幕整体延后（查询点前移 offsetMs）。
 */
export function cuesAt(track: SubtitleTrack, positionMs: number, offsetMs: number = 0): Cue[] {
  return track.at(positionMs - offsetMs)
}

/** 便捷版：合并后的文本（`\n` 连接），用于渲染层 */
export function textAt(track: SubtitleTrack, positionMs: number, offsetMs: number = 0): string {
  const list = cuesAt(track, positionMs, offsetMs)
  const parts: string[] = []
  for (const c of list) {
    parts.push(c.text)
  }
  return parts.join('\n')
}

/** 字幕总时长 */
export function spanMs(cues: readonly Cue[]): number {
  let max = 0
  for (const c of cues) {
    if (c.endMs > max) {
      max = c.endMs
    }
  }
  return max
}
