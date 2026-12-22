/**
 * 选集徽章解析（对齐安卓 EpisodeBadgeParser.kt）。
 * 把集数精准抽出来放到行首高亮，同时滤掉年份、分辨率、编码、帧率、声道、季号等干扰数字。
 */
export interface EpisodeBadge {
  /** 行首高亮徽章（第205集 / S04E205 / SP01 / 预告）；空串 = 未识别 */
  readonly badge: string
  /** 网格紧凑格子里的大字号短标（205 / S4·205 / SP1）；空串 = 未识别 */
  readonly shortNum: string
  /** 纯集数整数（供"搜集数"定位）；未识别为 null */
  readonly number: number | null
  /** 去掉扩展名后的文件名 */
  readonly cleanName: string
}

const EXT_RE = /\.(?:[A-Za-z0-9]{2,5})$/
/** 1. 明确季+集：S01E05 / S4.E205 / S04_EP205 */
const SEASON_EP_RE = /(?:^|[^A-Za-z0-9])S(\d{1,2})[.\s_-]*EP?(\d{1,4})(?:$|[^A-Za-z0-9])/i
/** 2. 明确中文集数：第205集 / 第 205 话 / 第12期 / 第03回 / 第5章 */
const CN_EP_RE = /第\s*(\d{1,4})\s*([集话話期回章])/
/** 3. 明确英文集数：EP205 / Ep.205 / E205 */
const EN_EP_RE = /(?:^|[^A-Za-z0-9])(?:EP|E)[.\s_-]?(\d{1,4})(?:$|[^A-Za-z0-9])/i
/** 4. 特别篇：SP / OVA / OAD / PV / OP / ED */
const SPECIAL_CODE_RE = /(?:^|[^A-Za-z0-9])(SP|OVA|OAD|PV|OP|ED)[.\s_-]?(\d{0,3})(?:$|[^A-Za-z0-9])/i
const SPECIAL_CN_RE = /(番外篇?|特别篇|特典|预告片?|先导片?|彩蛋|花絮)\s*(\d{0,3})/
/**
 * 5. 干扰项清洗：只在兜底的孤立数字匹配前执行，
 * 避免 2026 / 2160p / 10bit / 60fps / 5.1 / 年番4 / 第4季 / 全30集 被误判成集数。
 */
const NOISE_NUM_RE = new RegExp(
  '(?:19[2-9][0-9]|20[0-4][0-9]' +
    '|\\b[0-9]{3,4}[pi]\\b' +
    '|\\b[248]K\\b' +
    '|\\b(?:H\\.?26[45]|x26[45]|AV1|VP9|HEVC|AVC|HDR10\\+?|HDR|DV)\\b' +
    '|\\b[0-9]{1,2}\\s*-?\\s*bit\\b' +
    '|\\b[0-9]{2,3}\\s*fps\\b' +
    '|\\b[0-9]\\.[0-9](?:ch)?\\b' +
    '|\\b[0-9]+\\s*(?:Audio|Hz|Mbps|kbps|GB|MB)\\b' +
    '|年番\\s*[0-9]{1,2}' +
    '|第\\s*[0-9]{1,2}\\s*[季部卷]' +
    '|(?:Season|Part|Vol)\\.?\\s*[0-9]{1,2}' +
    '|\\bS[0-9]{1,2}\\b' +
    '|更(?:新)?至?\\s*[0-9]{1,4}\\s*[集话話]?' +
    '|全\\s*[0-9]{1,4}\\s*[集话話]' +
    ')',
  'gi',
)
/** 5a. 括号孤立数字：[205] / 【205】 / (205) */
const BRACKET_NUM_RE = /[\[【(]([0-9]{1,4})[\]】)]/
/** 5b. 分隔符孤立数字：- 205 / _205 / .205 / 开头 205. / 结尾空格 205；第 1 组捕获前导分隔符（行首时为空） */
const SEP_NUM_RE = /(^|[\s._\-–—])([0-9]{1,4})(?=$|[\s._\-–—])/g

const FORBIDDEN_BARE_NUMS: ReadonlySet<number> = new Set([480, 720, 1080, 1440, 2160, 4320, 264, 265])
/** 让个位数字也算集数的"强"分隔符：连字符 / 下划线 / 长破折号（空格不算，否则"沙丘 2"会被当成第 2 集） */
const STRONG_SEPS = '-_–'

function toInt(s: string | undefined): number | null {
  if (s === undefined || s.length === 0) {
    return null
  }
  const n = Number(s)
  return Number.isInteger(n) ? n : null
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

function isBareEpisodeOk(n: number): boolean {
  return n >= 1 && n <= 2500 && !FORBIDDEN_BARE_NUMS.has(n)
}

/** 兜底 5a：取最后一个落在括号里的合法集数 */
function lastBracketNumber(scrubbed: string): number | null {
  let found: number | null = null
  const re = new RegExp(BRACKET_NUM_RE.source, 'g')
  let m = re.exec(scrubbed)
  while (m !== null) {
    const n = toInt(m[1])
    if (n !== null && isBareEpisodeOk(n)) {
      found = n
    }
    m = re.exec(scrubbed)
  }
  return found
}

/** 兜底 5b：取最后一个分隔符孤立数字；排除电影名结尾的个位续集号（沙丘 2 / 阿凡达 2） */
function lastSeparatedNumber(scrubbed: string): number | null {
  let found: number | null = null
  const re = new RegExp(SEP_NUM_RE.source, 'g')
  let m = re.exec(scrubbed)
  while (m !== null) {
    const n = toInt(m[2])
    if (n !== null && isBareEpisodeOk(n)) {
      const digits = m[2]
      const lead = m[1].length > 0 ? m[1] : ''
      const atStart = m.index === 0 && lead === ''
      const strong = digits.length >= 2 || atStart || STRONG_SEPS.indexOf(lead) >= 0
      if (strong) {
        found = n
      }
    }
    m = re.exec(scrubbed)
  }
  return found
}

function badgeOf(n: number, name: string): EpisodeBadge {
  return { badge: `第${n}集`, shortNum: String(n), number: n, cleanName: name }
}

/** 从文件名或集名提取集数徽章 */
export function parseEpisodeBadge(rawFileName: string): EpisodeBadge {
  const cleanName = rawFileName.trim().replace(EXT_RE, '').trim()
  if (cleanName.length === 0) {
    return { badge: '', shortNum: '', number: null, cleanName: '' }
  }
  const se = SEASON_EP_RE.exec(cleanName)
  if (se !== null) {
    const s = toInt(se[1])
    const e = toInt(se[2])
    if (s !== null && e !== null) {
      return {
        badge: `S${pad2(s)}E${e < 100 ? pad2(e) : String(e)}`,
        shortNum: s > 1 ? `S${s}·${e}` : String(e),
        number: e,
        cleanName: cleanName,
      }
    }
  }
  const cn = CN_EP_RE.exec(cleanName)
  if (cn !== null) {
    const n = toInt(cn[1])
    if (n !== null) {
      return { badge: `第${n}${cn[2] === '話' ? '话' : cn[2]}`, shortNum: String(n), number: n, cleanName: cleanName }
    }
  }
  const en = EN_EP_RE.exec(cleanName)
  if (en !== null) {
    const n = toInt(en[1])
    if (n !== null) {
      return badgeOf(n, cleanName)
    }
  }
  const code = SPECIAL_CODE_RE.exec(cleanName)
  if (code !== null) {
    const tag = code[1].toUpperCase()
    const n = toInt(code[2])
    const label = n === null ? tag : `${tag}${n}`
    return { badge: label, shortNum: label, number: n, cleanName: cleanName }
  }
  const sp = SPECIAL_CN_RE.exec(cleanName)
  if (sp !== null) {
    const tag = sp[1].replace(/篇$/, '').replace(/片$/, '')
    const n = toInt(sp[2])
    const label = n === null ? tag : `${tag}${n}`
    return { badge: label, shortNum: label, number: n, cleanName: cleanName }
  }
  const scrubbed = cleanName.replace(NOISE_NUM_RE, ' ')
  const bracket = lastBracketNumber(scrubbed)
  if (bracket !== null) {
    return badgeOf(bracket, cleanName)
  }
  const sep = lastSeparatedNumber(scrubbed)
  if (sep !== null) {
    return badgeOf(sep, cleanName)
  }
  return { badge: '', shortNum: '', number: null, cleanName: cleanName }
}

/** 列表或网格的兜底显示标签：有解析出集数优先用集数，否则回落 N+1 */
export function episodeGridLabel(rawFileName: string, fallbackIndex: number): string {
  const p = parseEpisodeBadge(rawFileName)
  return p.shortNum.length > 0 ? p.shortNum : String(fallbackIndex + 1)
}

/** 判断文件名/集名是否匹配快捷搜集关键词（支持搜 205、第205、番外 或任意片名片段） */
export function matchesEpisodeQuery(rawFileName: string, index: number, query: string): boolean {
  const q = query.trim()
  if (q.length === 0) {
    return true
  }
  if (rawFileName.toLowerCase().indexOf(q.toLowerCase()) >= 0) {
    return true
  }
  const p = parseEpisodeBadge(rawFileName)
  const ql = q.toLowerCase()
  if (p.badge.toLowerCase().indexOf(ql) >= 0 || p.shortNum.toLowerCase().indexOf(ql) >= 0) {
    return true
  }
  const qNum = Number(q)
  if (Number.isInteger(qNum) && q.trim().length > 0 && (p.number === qNum || index + 1 === qNum)) {
    return true
  }
  return false
}
