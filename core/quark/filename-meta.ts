/**
 * 从文件名里解析画质/编码标签（对齐安卓 QuarkFilenameMeta.kt）—— 纯函数，无 IO。
 * 铁律 4：绝不为拿这些标签去请求任何缩略图/元信息接口，UI 想要标签只能调这里。
 */
interface TagRule {
  readonly label: string
  readonly re: RegExp
}

/** 顺序有意义：输出胶囊按此顺序排列 */
const RULES: readonly TagRule[] = [
  { label: '8K', re: /(?<![0-9A-Za-z])(8K|4320P)(?![0-9A-Za-z])/i },
  { label: '4K', re: /(?<![0-9A-Za-z])(4K|2160P|UHD)(?![0-9A-Za-z])/i },
  { label: '1080P', re: /(?<![0-9A-Za-z])(1080P|FHD)(?![0-9A-Za-z])/i },
  { label: '720P', re: /(?<![0-9A-Za-z])(720P|HD)(?![0-9A-Za-z])/i },
  { label: 'HDR', re: /(?<![0-9A-Za-z])(HDR10\+|HDR10|HDR|HLG)(?![0-9A-Za-z])/i },
  { label: '杜比视界', re: /(杜比视界|DOLBY[\s._-]?VISION|DOVI)/i },
  { label: '杜比全景声', re: /(杜比全景声|DOLBY[\s._-]?ATMOS|ATMOS)/i },
  { label: 'HEVC', re: /(?<![0-9A-Za-z])(HEVC|H\.?265|X265)(?![0-9A-Za-z])/i },
  { label: 'AVC', re: /(?<![0-9A-Za-z])(AVC|H\.?264|X264)(?![0-9A-Za-z])/i },
  { label: 'AV1', re: /(?<![0-9A-Za-z])(AV1)(?![0-9A-Za-z])/i },
  { label: 'MKV', re: /\.MKV(?![0-9A-Za-z])/i },
  { label: 'MP4', re: /\.MP4(?![0-9A-Za-z])/i },
  { label: 'TS', re: /\.TS(?![0-9A-Za-z])/i },
  { label: '国语', re: /(国语|国配|普通话|CHS[\s._-]?国)/i },
  { label: '中字', re: /(中字|中文字幕|简中|繁中|CHS|CHT|BIG5)/i },
  { label: 'REMUX', re: /(?<![0-9A-Za-z])(REMUX)(?![0-9A-Za-z])/i },
  { label: '蓝光', re: /(蓝光|BLU[\s._-]?RAY|BDRIP|BDMV)/i },
  { label: 'WEB-DL', re: /(WEB[\s._-]?DL)/i },
]

const VIDEO_EXTS = new Set(['mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'ts', 'm2ts', 'webm', 'm4v', 'rmvb', 'mpg', 'mpeg', '3gp'])
const ARCHIVE_EXTS = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso', 'cab', '001'])
const SUBTITLE_EXTS = new Set(['srt', 'ass', 'ssa', 'sub', 'vtt', 'idx', 'sup'])
const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic'])
const TEXT_EXTS = new Set(['txt', 'md', 'log', 'csv'])
const DOC_EXTS = new Set(['pdf', 'epub', 'mobi', 'azw3'])
const AUDIO_EXTS = new Set(['mp3', 'flac', 'wav', 'aac', 'm4a', 'ogg', 'ape'])
const EXPLICIT_NON_VIDEO_EXTS = new Set<string>([
  ...ARCHIVE_EXTS, ...SUBTITLE_EXTS, ...IMAGE_EXTS, ...TEXT_EXTS,
  'svg', 'nfo', 'xml', 'json', 'ini', 'url', 'html', 'htm', ...DOC_EXTS, ...AUDIO_EXTS,
  'wma', 'apk', 'exe', 'dmg', 'msi', 'torrent', 'part', 'tmp',
])

/** 取小写扩展名（不含点）；没有扩展名返回空串 */
export function extOf(fileName: string): string {
  const n = fileName.trim()
  const dot = n.lastIndexOf('.')
  if (dot <= 0 || dot === n.length - 1) {
    return ''
  }
  return n.substring(dot + 1).toLowerCase()
}

export function isVideo(fileName: string): boolean {
  return VIDEO_EXTS.has(extOf(fileName))
}

export function isSubtitle(fileName: string): boolean {
  return SUBTITLE_EXTS.has(extOf(fileName))
}

export function isArchive(fileName: string): boolean {
  return ARCHIVE_EXTS.has(extOf(fileName))
}

/** 是否为明确的非视频文件（压缩包/字幕/图片/文档/音频/安装包等） */
export function isExplicitNonVideo(fileName: string): boolean {
  const ext = extOf(fileName)
  return ext.length > 0 && EXPLICIT_NON_VIDEO_EXTS.has(ext)
}

/** 非视频文件的类型标签；视频返回空串 */
export function nonVideoLabel(fileName: string): string {
  const ext = extOf(fileName)
  if (ext.length === 0) {
    return '文件'
  }
  if (VIDEO_EXTS.has(ext)) {
    return ''
  }
  if (ARCHIVE_EXTS.has(ext)) {
    return '压缩包'
  }
  if (SUBTITLE_EXTS.has(ext)) {
    return '字幕'
  }
  if (IMAGE_EXTS.has(ext)) {
    return '图片'
  }
  if (TEXT_EXTS.has(ext)) {
    return '文本'
  }
  if (DOC_EXTS.has(ext)) {
    return '文档'
  }
  if (AUDIO_EXTS.has(ext)) {
    return '音频'
  }
  return '文件'
}

/** 点非视频文件时的提示语：说清类型、为什么不能播、下一步做什么 */
export function nonVideoHint(fileName: string): string {
  const ext = extOf(fileName)
  const extText = ext.length === 0 ? '没有扩展名的文件' : `「.${ext}」文件`
  if (isArchive(fileName)) {
    return `这是压缩包（${extText}），不支持直接播放；请先在网盘里解压，或选择视频文件`
  }
  if (isSubtitle(fileName)) {
    return `这是字幕文件（${extText}），不能单独播放；请选择同一目录下的视频文件`
  }
  if (IMAGE_EXTS.has(ext)) {
    return `这是图片（${extText}），不支持播放`
  }
  const label = nonVideoLabel(fileName)
  return `这是${label.length > 0 ? label : '文件'}（${extText}），不支持直接播放；请选择视频文件`
}

/** 提取标签，顺序固定、已去重 */
export function tagsOf(fileName: string): string[] {
  if (fileName.trim().length === 0) {
    return []
  }
  const out: string[] = []
  for (const rule of RULES) {
    if (rule.re.test(fileName) && out.indexOf(rule.label) < 0) {
      out.push(rule.label)
    }
  }
  return out
}

/** 文件大小 → 人类可读（1024 进制，保留 1 位小数；≥100 不带小数） */
export function formatSize(bytes: number): string {
  if (bytes <= 0) {
    return '0 B'
  }
  if (bytes < 1024) {
    return `${bytes} B`
  }
  const units = ['KB', 'MB', 'GB', 'TB', 'PB']
  let v = bytes / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  if (v >= 100) {
    return `${Math.trunc(v)} ${units[i]}`
  }
  return `${(Math.trunc(v * 10) / 10).toFixed(1)} ${units[i]}`
}
