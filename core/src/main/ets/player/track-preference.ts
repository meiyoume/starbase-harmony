/**
 * 夸克"默认播放轨道偏好"（对齐安卓 QuarkTrackPreference.kt）。
 * 关键不是两条偏好，而是缺轨兜底：选原画但无原画 → 退转码；选转码但无转码 → 退原画。
 */
export const TRACK_TRANSCODE = 'TRANSCODE'
export const TRACK_ORIGINAL = 'ORIGINAL'

export interface PlayTrack {
  readonly name: string
  readonly url: string
}

export interface PlayOptions {
  /** 轨道 A：官方转码清晰度列表（可能为空） */
  readonly transcodeTracks: readonly PlayTrack[]
  /** 轨道 B：原画直链（null = 未申请 / 申请失败） */
  readonly original: PlayTrack | null
}

/** 设置页两档（顺序即显示顺序） */
export interface TrackChoiceOption {
  readonly value: string
  readonly label: string
}

export const TRACK_CHOICES: TrackChoiceOption[] = [
  { value: TRACK_TRANSCODE, label: '官方转码优先（推荐 · 低风控）' },
  { value: TRACK_ORIGINAL, label: '原画直链优先' },
]

/** 默认值：转码优先 */
export function defaultTrackPref(): string {
  return TRACK_TRANSCODE
}

/** 规范化：不认识的值一律回落默认 */
export function normalizeTrackPref(raw: string | null | undefined): string {
  return (raw ?? '').trim().toUpperCase() === TRACK_ORIGINAL ? TRACK_ORIGINAL : TRACK_TRANSCODE
}

export function trackPrefLabel(pref: string | null | undefined): string {
  const v = normalizeTrackPref(pref)
  const hit = TRACK_CHOICES.find((c) => c.value === v)
  return hit ? hit.label : TRACK_CHOICES[0].label
}

export function wantsOriginal(pref: string | null | undefined): boolean {
  return normalizeTrackPref(pref) === TRACK_ORIGINAL
}

/** 按偏好挑轨道，含缺轨兜底；null = 两条轨都没有可播地址 */
export function pickTrack(pref: string | null | undefined, options: PlayOptions): PlayTrack | null {
  const transcode = options.transcodeTracks.length > 0 ? options.transcodeTracks[0] : null
  const original = options.original
  if (wantsOriginal(pref)) {
    return original ?? transcode
  }
  return transcode ?? original
}

/** 挑完之后实际轨道是不是原画（偏好与实际在缺轨兜底时并不相等） */
export function isOriginalAfterPick(pref: string | null | undefined, options: PlayOptions): boolean {
  const picked = pickTrack(pref, options)
  if (picked === null || options.original === null) {
    return false
  }
  return picked.url === options.original.url && picked.name === options.original.name
}

/** 一起看同步观影：强制官方转码优先，绝不主动申请原画直链 */
export function pickTrackForSync(options: PlayOptions): PlayTrack | null {
  return pickTrack(TRACK_TRANSCODE, options)
}
