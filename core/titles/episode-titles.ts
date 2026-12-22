/**
 * 剧名清洗与集数格式化（与安卓 EpisodeTitles.kt / 电脑 episode-titles.ts 同一套规则）。
 *
 *  ① 弱目录名黑名单：纯分季、集数区间、清晰度/语言/合集标签一律不当剧名；
 *  ② 真实剧名优先级：分享标题 → 面包屑首个非弱目录 → 文件名去噪 → 兜底；
 *  ③ 集数格式化：S01E23 / E023 / EP23 / 第23集 / 开头数字 → `第 23 集`
 *     （多季 S02E05 → `S02 · 第 5 集`）；命中不了回退 `第 N 集`。
 */

/** 清洗符号噪声：去竖线乱码与不可见字符，压缩空白 */
export function tidyText(raw: string | null | undefined): string {
  return String(raw ?? '')
    .replace(/[\u200b-\u200f\u202a-\u202e\ufeff]/g, '')
    .replace(/[|｜¦]/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

const NOISE_TOKENS: readonly string[] = [
  '4k', '8k', '2160p', '1080p', '720p', '480p', 'uhd', 'hdr', 'hdr10', 'dv', 'dolby', 'vision',
  'web-dl', 'webdl', 'webrip', 'bluray', 'blu-ray', 'bdrip', 'remux', 'hdtv', 'dvdrip',
  'h264', 'h265', 'hevc', 'avc', 'x264', 'x265', 'aac', 'ac3', 'dts', 'flac', 'atmos',
  '国语', '粤语', '国粤双语', '中字', '中文字幕', '中英双字', '双语', '字幕', '内嵌', '简繁',
  '合集', '全集', '正片', '蓝光原盘', '原盘', '完结', '更新中', '高清', '超清', '标清',
  'season', 'complete', 'repack', 'proper', 'extended', 'uncut',
]

/** 该 token 是否是噪声（大小写不敏感，整段等值） */
export function isNoiseToken(tok: string): boolean {
  const t = tidyText(tok)
    .toLowerCase()
    .replace(/^[.[\](){}《》\-–—_]+|[.[\](){}《》\-–—_]+$/g, '')
  if (!t) {
    return true
  }
  if (NOISE_TOKENS.includes(t)) {
    return true
  }
  if (NOISE_TOKENS.includes(t.replace(/[-_.]/g, ''))) {
    return true
  }
  if (/^s\d{1,2}$/.test(t)) {
    return true
  }
  if (/^season\s*\d{1,2}$/.test(t)) {
    return true
  }
  if (/^第[0-9一二三四五六七八九十百]+季$/.test(t)) {
    return true
  }
  if (/^\d{1,4}\s*[-~—–]\s*\d{1,4}$/.test(t)) {
    return true
  }
  if (/^第?\d{1,4}\s*[-~—–]\s*\d{1,4}\s*[集话話]$/.test(t)) {
    return true
  }
  if (/^(19|20)\d{2}$/.test(t)) {
    return true
  }
  return false
}

/** 弱目录名判定（整段判定，不做子串匹配） */
export function isWeakTitle(raw: string | null | undefined): boolean {
  const t = tidyText(raw)
  if (!t) {
    return true
  }
  if (isNoiseToken(t)) {
    return true
  }
  const toks = t.split(/[\s._\-–—()\[\]{}《》/\\]+/).filter(Boolean)
  if (toks.length && toks.every((x) => isNoiseToken(x))) {
    return true
  }
  return isWeakJoined(t)
}

/**
 * 鸿蒙版补强：连字符既是分隔符又是复合噪声词的内部字符，
 * 拆分后 `WEB-DL` → `web` + `dl` 就认不出来。这里把分隔符全部压掉后再判一次：
 * 压平后的串必须能**完整**切成若干个"去分隔符的噪声词"，才算弱。
 * `4K花园` 压成 `4k花园` 后剩余的 `花园` 不在表内 → 不弱，真实片名不会被误杀。
 */
function isWeakJoined(t: string): boolean {
  const flat = t.toLowerCase().replace(/[\s._\-–—()\[\]{}《》/\\|｜¦+]+/g, '')
  if (flat.length === 0) {
    return true
  }
  const parts: string[] = NOISE_TOKENS.map((w) => w.replace(/[-_.]/g, ''))
  return canSegment(flat, parts, 0, 0)
}

/** flat[start..] 能否被 parts 完整切分（限制递归深度，避免病态回溯） */
function canSegment(flat: string, parts: string[], start: number, depth: number): boolean {
  if (start >= flat.length) {
    return true
  }
  if (depth > 8) {
    return false
  }
  for (const p of parts) {
    if (p.length > 0 && flat.startsWith(p, start) && canSegment(flat, parts, start + p.length, depth + 1)) {
      return true
    }
  }
  return false
}

/** 剥掉视频扩展名 */
export function stripExt(name: string): string {
  return tidyText(name).replace(/\.(mkv|mp4|avi|ts|m2ts|flv|wmv|mov|rmvb|webm|m4v|mpg|mpeg)$/i, '')
}

export interface EpisodeNumber {
  /** 季号（S02E05 → 2）；无季信息为 0 */
  readonly season: number
  /** 集号（1 起）；解析不到为 0 */
  readonly episode: number
  /** 命中解析时是否带季号 */
  readonly hasSeason: boolean
}

const CN_NUM: Readonly<Record<string, number>> = {
  零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
  十一: 11, 十二: 12, 十三: 13, 十四: 14, 十五: 15, 十六: 16, 十七: 17, 十八: 18, 十九: 19, 二十: 20,
}

function cnToNumber(s: string): number {
  if (/^\d+$/.test(s)) {
    return Number(s)
  }
  const v = CN_NUM[s]
  if (v !== undefined) {
    return v
  }
  const m = /^([一二三四五六七八九])十([一二三四五六七八九])?$/.exec(s)
  if (m) {
    return (CN_NUM[m[1] ?? ''] ?? 0) * 10 + (m[2] ? CN_NUM[m[2]] ?? 0 : 0)
  }
  return 0
}

const NONE: EpisodeNumber = { season: 0, episode: 0, hasSeason: false }
const FORBIDDEN_NUMS = new Set([2160, 1440, 1080, 720, 480, 360, 240, 60, 120, 144])

/** 从任意文本里抽集号（文件名 / 集标题 / 目录名） */
export function parseEpisodeNumber(text: string | null | undefined): EpisodeNumber {
  const s = stripExt(String(text ?? ''))
  if (!s) {
    return NONE
  }

  // ① S02E05 / S02.E05 / S02 EP05
  const se = /(?:^|[^A-Za-z])S(\d{1,2})[\s._-]*(?:E|EP|Episode\s*)(\d{1,4})(?![0-9])/i.exec(s)
  if (se) {
    const season = Number(se[1])
    const ep = Number(se[2])
    if (ep > 0) {
      return { season, episode: ep, hasSeason: season > 0 }
    }
  }

  // ② E023 / EP23 / Episode 23（不带季号）
  const eOnly = /(?:^|[^A-Za-z])E(?:P(?:ISODE)?)?[\s._-]*(\d{1,4})(?![0-9])/i.exec(s)
  if (eOnly) {
    const ep = Number(eOnly[1])
    if (ep > 0) {
      return { season: 0, episode: ep, hasSeason: false }
    }
  }

  // ③ 第23集 / 第23话 / 第二十三集
  const cn = /第\s*([0-9]{1,4}|[一二三四五六七八九十]{1,3})\s*[集话話]/.exec(s)
  if (cn && cn[1]) {
    const ep = cnToNumber(cn[1])
    if (ep > 0) {
      return { season: 0, episode: ep, hasSeason: false }
    }
  }

  // ④ 独立数字段（拒绝年份 / 分辨率）
  const tokens = s.split(/[\s._\-–—()\[\]{}《》/\\]+/).filter(Boolean)
  for (const tok of tokens) {
    if (!/^\d{1,4}$/.test(tok)) {
      continue
    }
    const n = Number(tok)
    if (n <= 0 || (n >= 1900 && n <= 2100) || FORBIDDEN_NUMS.has(n) || n > 999) {
      continue
    }
    return { season: 0, episode: n, hasSeason: false }
  }

  // ⑤ 尾段连写数字
  const tail = /(?:^|[^0-9])(\d{1,3})$/.exec(s)
  if (tail && tail[1]) {
    const n = Number(tail[1])
    if (n > 0 && n <= 999) {
      return { season: 0, episode: n, hasSeason: false }
    }
  }

  return NONE
}

/**
 * 集数展示文案（双端唯一格式）：
 * S02E05 → `S02 · 第 5 集`；E023 / 第23集 → `第 23 集`；无集号 → `第 N 集`（N = index + 1）
 */
export function formatEpisodeLabel(raw: string | null | undefined, episodeIndex = 0): string {
  const p = parseEpisodeNumber(raw)
  if (p.episode > 0) {
    return p.hasSeason && p.season >= 2
      ? `S${String(p.season).padStart(2, '0')} · 第 ${p.episode} 集`
      : `第 ${p.episode} 集`
  }
  const idx = Number.isFinite(episodeIndex) && episodeIndex >= 0 ? Math.floor(episodeIndex) : 0
  return `第 ${idx + 1} 集`
}

/** 从文件名里剥掉集号 / 清晰度 / 编码噪声，留下可能的剧名 */
export function titleFromFileName(raw: string | null | undefined): string {
  let s = stripExt(String(raw ?? ''))
  s = s.replace(/(?:^|[^A-Za-z])S\d{1,2}[\s._-]*(?:E|EP|Episode\s*)\d{1,4}/gi, ' ')
  s = s.replace(/(?:^|[^A-Za-z])E(?:P(?:ISODE)?)?[\s._-]*\d{1,4}(?![0-9])/gi, ' ')
  s = s.replace(/第\s*(?:\d{1,4}|[一二三四五六七八九十]{1,3})\s*[集话話]/g, ' ')
  s = s.replace(/\b(web[\s._-]?dl|web[\s._-]?rip|blu[\s._-]?ray|bd[\s._-]?rip|h\.?26[45]|x\.?26[45]|dolby[\s._-]?vision|国粤双语|中英双字|蓝光原盘)\b/gi, ' ')
  s = s.replace(/[.\s_\-–—()[\]{}]+/g, ' ')
  const toks = s.split(/\s+/).filter((t) => t && !isNoiseToken(t))
  return toks.join(' ').trim()
}

/** 真实剧名提取（优先级链，纯函数） */
export function pickRealTitle(opts: {
  readonly shareTitle?: string | null
  readonly crumbs?: readonly (string | null | undefined)[]
  readonly fileName?: string | null
  readonly fallback?: string | null
}): string {
  const share = tidyText(opts.shareTitle ?? '')
  if (share && !isWeakTitle(share)) {
    return share
  }
  for (const c of opts.crumbs ?? []) {
    const t = tidyText(c)
    if (t && !isWeakTitle(t)) {
      return t
    }
  }
  const fromFile = titleFromFileName(opts.fileName ?? '')
  if (fromFile && !isWeakTitle(fromFile)) {
    return fromFile
  }
  return tidyText(opts.fallback ?? '') || '未命名'
}

/** 面包屑里的"外层真实剧名 + 内层子目录名" */
export function splitCrumbs(crumbs: readonly (string | null | undefined)[]): { title: string; dirName: string } {
  const list = (crumbs ?? []).map((c) => tidyText(c)).filter(Boolean)
  const title = list.find((c) => !isWeakTitle(c)) ?? ''
  const dirName = list.length ? list[list.length - 1] : ''
  return { title, dirName }
}
