/**
 * 续播与片头/片尾跳过策略（对齐安卓 ResumePolicy.kt）。
 * 续播：太靠前（<5s）不值得提示，太靠后（≥95%）等于看完，都不续。
 */

/** 低于这个进度不续播 */
export const MIN_RESUME_MS = 5000
/** 进度比例 ≥ 此值视为"看完了"，不再续播 */
export const MAX_RESUME_RATIO = 0.95

/** 该从哪里起播；返回 null 表示从头播 */
export function resumePositionMs(savedMs: number, durationMs: number): number | null {
  if (savedMs <= 0) {
    return null
  }
  if (savedMs < MIN_RESUME_MS) {
    return null
  }
  // 总长未知时不续播：可能是直播 / 还没探到时长，硬 seek 会卡住
  if (durationMs <= 0) {
    return null
  }
  if (savedMs / durationMs >= MAX_RESUME_RATIO) {
    return null
  }
  if (savedMs >= durationMs) {
    return null
  }
  return savedMs
}

/** 起播判断窗口：片头点的 20%，最少 3 秒、最多 10 秒 */
export function introSkipWindowMs(introSkipMs: number): number {
  const w = Math.trunc(introSkipMs * 0.2)
  return w < 3000 ? 3000 : w > 10000 ? 10000 : w
}

/** 片头该不该跳：只在起播头几秒内判断，且一集只跳一次 */
export function shouldSkipIntro(positionMs: number, introSkipMs: number, alreadySkipped: boolean): boolean {
  if (introSkipMs <= 0) {
    return false
  }
  if (alreadySkipped) {
    return false
  }
  if (positionMs >= introSkipMs) {
    return false
  }
  return positionMs <= introSkipWindowMs(introSkipMs)
}

/** 该不该提前连播下一集：有下一集、且已进入片尾阈值 */
export function shouldSkipOutro(positionMs: number, durationMs: number, outroSkipMs: number, hasNext: boolean): boolean {
  if (outroSkipMs <= 0 || !hasNext || durationMs <= 0) {
    return false
  }
  if (outroSkipMs >= durationMs) {
    return false
  }
  const triggerAt = durationMs - outroSkipMs
  return positionMs >= triggerAt && positionMs < durationMs
}

/** mm:ss 或 h:mm:ss */
export function formatClock(ms: number): string {
  const total = Math.trunc(Math.max(0, ms) / 1000)
  const h = Math.trunc(total / 3600)
  const m = Math.trunc((total % 3600) / 60)
  const s = total % 60
  const two = (n: number): string => (n < 10 ? `0${n}` : `${n}`)
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`
}

/** 「已定位至上次观看 mm:ss」 */
export function resumeHint(positionMs: number): string {
  return `已定位至上次观看 ${formatClock(positionMs)}`
}

/**
 * 观看进度剩余时间文案（继续观看卡片与历史页共用）。
 * 总长未知 → 已看时长；≥95% 或剩余 ≤5s → 已看完；剩余 <60s → 剩不足 1 分钟；其余向上取整分钟。
 */
export function remainingLabel(positionMs: number, durationMs: number): string {
  const pos = Math.max(0, positionMs)
  if (durationMs <= 0) {
    return `已看 ${formatClock(pos)}`
  }
  const left = Math.max(0, durationMs - pos)
  if (pos / durationMs >= MAX_RESUME_RATIO || left <= 5000) {
    return '已看完'
  }
  if (left < 60000) {
    return '剩不足 1 分钟'
  }
  const minutes = Math.trunc((left + 59999) / 60000)
  return `剩 ${minutes} 分钟`
}
