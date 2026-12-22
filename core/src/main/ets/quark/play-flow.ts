/**
 * 夸克仓库的纯决策逻辑（对齐安卓 QuarkPlayFlow.kt / QuarkResumeMatch.kt / QuarkRepository.computeOwnerTag 等）。
 * 全部是"看列表就能答"的纯函数，不碰网络、不碰平台。
 */
import { isArchive, isVideo } from './filename-meta'
import { naturalSort } from '../titles/natural-sort'
import { sha256HexSync } from './sha256'

/** 最多自动钻几层目录（分享目录 → 子目录） */
export const MAX_AUTO_DEPTH = 2

export interface ShareItemLike {
  readonly fid: string
  readonly fileName: string
  readonly isDir: boolean
}

export type PlayStep =
  /** 这一层正好 1 个视频 → 直接转存这一个并开播 */
  | { readonly kind: 'single'; readonly fid: string }
  /** 视频 ≥ 2，或视频与文件夹混排 → 选集视图 */
  | { readonly kind: 'episodes'; readonly videos: readonly string[]; readonly folders: readonly string[] }
  /** 没有视频、只有一个文件夹 → 自动再进一层 */
  | { readonly kind: 'descend'; readonly fid: string }
  /** 播不了 */
  | { readonly kind: 'unplayable'; readonly reason: string }

/** 视频按文件名自然排序（第2集排在第10集前面） */
export function sortedVideoNames<T extends ShareItemLike>(entries: readonly T[]): T[] {
  return naturalSort(entries.filter((e) => !e.isDir && isVideo(e.fileName)), (e) => e.fileName)
}

/** 目录按名字自然排序 */
export function sortedFolderNames<T extends ShareItemLike>(entries: readonly T[]): T[] {
  return naturalSort(entries.filter((e) => e.isDir), (e) => e.fileName)
}

/** 判定一层列表该怎么走 */
export function decidePlayStep(entries: readonly ShareItemLike[], depth: number): PlayStep {
  const videos = sortedVideoNames(entries)
  const folders = sortedFolderNames(entries)

  if (videos.length === 1 && folders.length === 0) {
    return { kind: 'single', fid: videos[0].fid }
  }
  if (videos.length > 0) {
    return { kind: 'episodes', videos: videos.map((v) => v.fid), folders: folders.map((f) => f.fid) }
  }
  if (folders.length === 1 && depth < MAX_AUTO_DEPTH) {
    return { kind: 'descend', fid: folders[0].fid }
  }
  // 多个文件夹（第一季 / 第二季、4K / 1080P）或到达自动下钻上限：列出文件夹让用户自己点
  if (folders.length > 0) {
    return { kind: 'episodes', videos: [], folders: folders.map((f) => f.fid) }
  }
  const hasArchive = entries.some((e) => !e.isDir && isArchive(e.fileName))
  return { kind: 'unplayable', reason: hasArchive ? '这条分享里是压缩包，需要先下载解压' : '这条分享里没有可播放的视频' }
}

/** 从点下到出画面最多还要钻几层 */
export function depthBudget(depth: number): number {
  const left = MAX_AUTO_DEPTH - depth
  return left < 0 ? 0 : left
}

/* ============================ 续播同集匹配 ============================ */

const SEASON_PREFIX = /^(?:S\d{1,2}|第\s*[一二三四五六七八九十\d]+\s*季)\s*[·•・\-]\s*/
/** `第 19 集` / `EP05` / `S02 · 第 5 集` 这类不含片名的纯集号 */
const BARE_LABEL = /^(?:S\d{1,2}|第\s*[一二三四五六七八九十\d]+\s*季)?\s*(?:[·•・\-]\s*)?(?:第\s*(\d{1,4})\s*[集话話期回]|EP?(\d{1,4})|E(\d{1,4}))$/i
/** 文件名里任意位置的集号 */
const ANY_EPISODE = /第\s*(\d{1,4})\s*[集话話期回]|S\d{1,2}E(\d{1,4})|EP?(\d{1,4})/i

/** 这段文本是不是"只有集号、没有片名"的裸集标签 */
export function isBareEpisodeLabel(raw: string): boolean {
  const t = raw.trim()
  if (t.length === 0 || t.indexOf('/') >= 0 || t.indexOf('\\') >= 0) {
    return false
  }
  return BARE_LABEL.test(t)
}

/** 解析集号；解析不出来返回 -1。纯数字（`19`）不算集号 —— 目录名里的数字太多，误判代价高于漏判 */
export function bareEpisodeNumber(raw: string): number {
  const t = raw.trim()
  if (t.length === 0) {
    return -1
  }
  const bare = BARE_LABEL.exec(t)
  if (bare !== null) {
    return firstGroup(bare, [1, 2, 3])
  }
  const any = ANY_EPISODE.exec(t)
  if (any !== null) {
    return firstGroup(any, [1, 2, 3])
  }
  return -1
}

function firstGroup(m: RegExpExecArray, groups: readonly number[]): number {
  for (const g of groups) {
    const v = m[g]
    if (v !== undefined && v.length > 0) {
      const n = Number(v)
      return Number.isFinite(n) ? n : -1
    }
  }
  return -1
}

/** 去掉季前缀，让 `S02 · 第 5 集` 与 `第 5 集` 在集号维度上可比 */
export function stripSeasonPrefix(raw: string): string {
  return raw.trim().replace(SEASON_PREFIX, '').trim()
}

/** 去扩展名 / 方括号标签 / 空白标点后小写，用于跨端按文件名兜底匹配同一集 */
export function normalizeEpisodeName(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return ''
  }
  const dot = trimmed.lastIndexOf('.')
  const noExt = (dot > 0 ? trimmed.substring(0, dot) : trimmed).toLowerCase()
  const stripped = noExt.replace(/\[[^\]]*\]|\([^)]*\)|【[^】]*】/g, ' ')
  const cleaned = stripped.replace(/[\s._\-·]+/g, '')
  return cleaned.length > 0 ? cleaned : noExt
}

/** 历史记录里的这一集，是不是分享目录里的这一项（fid → 原始文件名 → 集号） */
export function isSameEpisode(
  resumeFid: string, resumeName: string, resumeIndex: number,
  candidate: { readonly fid: string; readonly fileName: string }, candidateIndex: number,
): boolean {
  const cf = candidate.fid.trim()
  if (resumeFid.trim().length > 0 && cf.length > 0 && resumeFid === cf) {
    return true
  }
  const want = resumeName.trim()
  if (want.length > 0 && want === candidate.fileName.trim()) {
    return true
  }
  // 历史里只剩集标签：按集号比（同一目录内集号唯一）
  if (isBareEpisodeLabel(want)) {
    const n = bareEpisodeNumber(want)
    const c = bareEpisodeNumber(candidate.fileName)
    if (n > 0 && c > 0 && n === c) {
      return true
    }
    if (resumeIndex >= 0 && resumeIndex === candidateIndex) {
      return true
    }
  }
  return false
}

/** 在分享目录里找目标集：只用 fid 或归一化文件名精确匹配，绝不按序号兜底 */
export function findExactTarget(
  videos: readonly { readonly fid: string; readonly fileName: string }[],
  want: { readonly fid: string; readonly episodeName: string },
): { readonly fid: string; readonly fileName: string } | null {
  if (want.fid.length > 0) {
    const byFid = videos.find((v) => v.fid === want.fid)
    if (byFid !== undefined) {
      return byFid
    }
  }
  const norm = normalizeEpisodeName(want.episodeName)
  if (norm.length > 0) {
    const byName = videos.find((v) => normalizeEpisodeName(v.fileName) === norm)
    if (byName !== undefined) {
      return byName
    }
  }
  return null
}

/** 带序号兜底的匹配：只允许在完整扫描结束后对最终候选列表使用 */
export function findTargetWithFallback(
  videos: readonly { readonly fid: string; readonly fileName: string }[],
  want: { readonly fid: string; readonly episodeName: string; readonly episodeIndex: number },
): { readonly fid: string; readonly fileName: string } | null {
  const exact = findExactTarget(videos, want)
  if (exact !== null) {
    return exact
  }
  const idx = Math.floor(want.episodeIndex)
  return idx >= 0 && idx < videos.length ? videos[idx] : null
}

/* ============================ 账号标签与历史键 ============================ */

const HEX = '0123456789abcdef'

/** `starbase-qk:<昵称>` 的 SHA-256 前 12 位十六进制（与电脑版 computeQuarkOwnerTag 字节级一致） */
export async function computeOwnerAccountTag(nickname: string, sha256Hex: (text: string) => Promise<string>): Promise<string> {
  const clean = nickname.trim()
  if (clean.length === 0) {
    return ''
  }
  const digest = (await sha256Hex(`starbase-qk:${clean}`)).toLowerCase()
  return digest.substring(0, 12)
}

/** `starbase-qk:<昵称>` 的 SHA-256 前 12 位十六进制（同步纯 TS 实现，与 PC 端 createHash('sha256') 字节级一致） */
export function quarkOwnerTag(nickname: string): string {
  const clean = nickname.trim()
  if (clean.length === 0) {
    return ''
  }
  return sha256HexSync(`starbase-qk:${clean}`).substring(0, 12)
}

/** 把字节数组转成小写十六进制串（平台层算完摘要后用它转文本） */
export function bytesToHex(bytes: readonly number[] | Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]
    out += HEX.charAt((b >> 4) & 0x0f) + HEX.charAt(b & 0x0f)
  }
  return out
}

/** 同账号判定：双方都有标签且相等 */
export function isSameQuarkAccount(myTag: string, mediaOwnerTag: string): boolean {
  return myTag.length > 0 && mediaOwnerTag.length > 0 && myTag === mediaOwnerTag
}

export const QUARK_SITE_KEY = 'quark'

/**
 * 观看记录主键：分享播放按 `quark:share:<pwdId>` 记 —— 同一部剧不管看第几集都只留一条；
 * 私有网盘文件仍按 `quark:<fid>`。
 */
export function historyKeyOf(fid: string, sharePwdId: string): string {
  const pwd = sharePwdId.trim()
  return pwd.length > 0 ? `${QUARK_SITE_KEY}:share:${pwd}` : `${QUARK_SITE_KEY}:${fid.trim()}`
}

/** 历史行的视频 id（分享记录里是 pwdId，私有文件是 fid） */
export function videoIdOfHistoryKey(key: string): string {
  const prefix = `${QUARK_SITE_KEY}:share:`
  if (key.indexOf(prefix) === 0) {
    return key.substring(prefix.length)
  }
  const colon = key.indexOf(':')
  return colon >= 0 ? key.substring(colon + 1) : key
}

/** 分享记录是否来自某个 pwdId */
export function sharePwdIdOfHistoryKey(key: string): string {
  const prefix = `${QUARK_SITE_KEY}:share:`
  return key.indexOf(prefix) === 0 ? key.substring(prefix.length) : ''
}

/* ============================ 临时转存清理 ============================ */

/** 退出播放器后临时目录的清理策略：保留最近 N 个，其余删除 */
export const TEMP_KEEP_RECENT = 3

export function pickTempFilesToDelete(savedFids: readonly string[], keep: readonly string[]): string[] {
  const keepSet = new Set(keep)
  return savedFids.filter((f) => !keepSet.has(f))
}
