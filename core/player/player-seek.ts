/**
 * 进度条与横滑手势的纯数学（对齐安卓 PlayerSeekMath.kt）。
 */
import { formatClock } from './resume-policy'

/** 一屏宽的横滑跨度 = 整片时长的这一比例 */
export const SCREEN_SPAN_RATIO = 0.5
/** 横滑多少 vp 后才算"拖进度" */
export const DRAG_THRESHOLD_VP = 24

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

/** 点击/拖动位置 → 比例，钳到 [0,1] */
export function fractionOf(x: number, width: number): number {
  if (width <= 0 || !Number.isFinite(width)) {
    return 0
  }
  if (!Number.isFinite(x)) {
    return 0
  }
  return clamp(x / width, 0, 1)
}

/** 比例 → 目标时间。总长未知（≤0）时返回 0，不猜 */
export function timeAt(fraction: number, durationMs: number): number {
  if (durationMs <= 0) {
    return 0
  }
  const f = Number.isFinite(fraction) ? clamp(fraction, 0, 1) : 0
  return clamp(Math.trunc(f * durationMs), 0, durationMs)
}

/** 横滑位移 → 新的播放位置。总长/屏宽未知时原地不动 */
export function seekDelta(baseMs: number, dxVp: number, durationMs: number, screenWidthVp: number): number {
  if (durationMs <= 0 || screenWidthVp <= 0 || !Number.isFinite(screenWidthVp)) {
    return baseMs
  }
  if (!Number.isFinite(dxVp)) {
    return clamp(baseMs, 0, durationMs)
  }
  const perVp = (durationMs * SCREEN_SPAN_RATIO) / screenWidthVp
  const next = baseMs + dxVp * perVp
  return clamp(Math.trunc(next), 0, durationMs)
}

/** 预览浮层显示的差值：目标 − 起手位置 */
export function previewDelta(targetMs: number, originMs: number): number {
  return targetMs - originMs
}

/** 差值文案：`快进 00:35` / `快退 00:15` / `原位 00:00` */
export function formatDelta(deltaMs: number): string {
  if (deltaMs > 0) {
    return `快进 ${formatClock(deltaMs)}`
  }
  if (deltaMs < 0) {
    return `快退 ${formatClock(Math.abs(deltaMs))}`
  }
  return '原位 00:00'
}

/** 已看百分比 0..100（时长未知返回 0） */
export function watchedPercent(positionMs: number, durationMs: number): number {
  if (durationMs <= 0) {
    return 0
  }
  return clamp(Math.trunc((Math.max(0, positionMs) / durationMs) * 100), 0, 100)
}
