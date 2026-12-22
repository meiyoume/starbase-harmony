/**
 * 夸克网盘数据模型（对齐安卓 QuarkModels.kt）。
 * 字段名刻意保留夸克协议原名（fid / pdir_fid / file_name），与抓包一一对得上。
 */
import { formatSize, tagsOf } from './filename-meta'

/** 一条目录项（文件或文件夹） */
export interface QuarkEntry {
  fid: string
  pdirFid: string
  fileName: string
  isDir: boolean
  /** 字节数（文件夹为 0） */
  size: number
  /** 更新时间（毫秒时间戳，0 = 未知） */
  updatedAt: number
  /** 从文件名本地正则解析出的标签；文件夹为空 */
  tags: string[]
}

export function entrySizeText(e: QuarkEntry): string {
  return e.isDir ? '' : formatSize(e.size)
}

/** 账号信息 + 配额 */
export interface QuarkAccount {
  nickName: string
  /** 会员类型中文名，非会员为空串 */
  vipLabel: string
  totalBytes: number
  usedBytes: number
}

export function accountUsedRatio(a: QuarkAccount): number {
  if (a.totalBytes <= 0) {
    return 0
  }
  const r = a.usedBytes / a.totalBytes
  return r < 0 ? 0 : r > 1 ? 1 : r
}

export function accountQuotaText(a: QuarkAccount): string {
  return `${formatSize(a.usedBytes)} / ${formatSize(a.totalBytes)}`
}

/** 一条可用的播放清晰度 */
export interface QuarkPlayTrack {
  /** 清晰度名（流畅 / 高清 / 超清 / 原画） */
  name: string
  /** 播放地址（m3u8 或 mp4 直链） */
  url: string
}

/** 双轨播放选项 */
export interface QuarkPlayOptions {
  /** 轨道 A：转码清晰度列表（可能为空 = 不支持转码） */
  transcodeTracks: QuarkPlayTrack[]
  /** 轨道 B：原画直链（null = 未申请 / 申请失败） */
  original: QuarkPlayTrack | null
  /** 原画直链申请失败的原因（已脱敏） */
  originalError: string
  /** 解析时刻 */
  resolvedAt: number
}

/** 分享目录里的一项 */
export interface QuarkShareEntry {
  fid: string
  pdirFid: string
  fileName: string
  isDir: boolean
  size: number
  tags: string[]
  /** 分享侧的 fid 令牌；转存要求 fid_token_list 与 fid_list 一一对应 */
  shareFidToken: string
}

export function shareEntrySizeText(e: QuarkShareEntry): string {
  return e.isDir ? '' : formatSize(e.size)
}

/** 已登录凭据（toString 形态已脱敏，任何拼进日志的地方都不会泄漏） */
export interface QuarkCredential {
  cookie: string
  userAgent: string
}

export const QUARK_REFERER = 'https://pan.quark.cn/'
export const QUARK_ORIGIN = 'https://pan.quark.cn'

/** 从目录项 JSON 解析一条 QuarkEntry */
export function entryFromJson(it: Record<string, unknown>, fallbackPdir: string): QuarkEntry | null {
  const name = strOf(it['file_name'])
  if (name.length === 0 || name.charAt(0) === '.') {
    return null
  }
  const isDir = numOf(it['file_type']) === 0 || it['dir'] === true
  return {
    fid: strOf(it['fid']),
    pdirFid: strOf(it['pdir_fid']).length > 0 ? strOf(it['pdir_fid']) : fallbackPdir,
    fileName: name,
    isDir,
    size: numOf(it['size']),
    updatedAt: parseQuarkTime(strOf(it['updated_at'])),
    tags: isDir ? [] : tagsOf(name),
  }
}

/** 从分享目录项 JSON 解析一条 QuarkShareEntry */
export function shareEntryFromJson(it: Record<string, unknown>, fallbackPdir: string): QuarkShareEntry | null {
  const name = strOf(it['file_name'])
  if (name.length === 0) {
    return null
  }
  const isDir = numOf(it['file_type']) === 0
  const pdir = strOf(it['pdir_fid'])
  return {
    fid: strOf(it['fid']),
    pdirFid: pdir.length > 0 ? pdir : fallbackPdir,
    fileName: name,
    isDir,
    size: numOf(it['size']),
    tags: isDir ? [] : tagsOf(name),
    shareFidToken: strOf(it['share_fid_token']),
  }
}

/** 宽容取字符串（数字也会转成字符串） */
export function strOf(v: unknown): string {
  if (typeof v === 'string') {
    return v
  }
  if (typeof v === 'number' && Number.isFinite(v)) {
    return String(v)
  }
  return ''
}

/** 宽容取整数（字符串数字也认） */
export function numOf(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) {
    return Math.trunc(v)
  }
  if (typeof v === 'string' && v.trim().length > 0) {
    const n = Number(v)
    return Number.isFinite(n) ? Math.trunc(n) : 0
  }
  return 0
}

/** 宽容取对象 */
export function objOf(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
}

/** 宽容取数组 */
export function arrOf(v: unknown): unknown[] {
  return Array.isArray(v) ? v : []
}

/** 夸克的 updated_at 是 ISO 字符串，也可能是毫秒 / 秒数字 */
export function parseQuarkTime(s: string): number {
  if (s.length === 0) {
    return 0
  }
  if (/^\d+$/.test(s)) {
    const n = Number(s)
    return n < 10000000000 ? n * 1000 : n
  }
  const t = Date.parse(s)
  return Number.isFinite(t) ? t : 0
}
