/**
 * 屏障放行调度（对齐安卓 WatchTogetherBridge.scheduleBarrierReleaseCore 的纯逻辑部分）。
 *
 * 服务器在全员就绪后广播 `state{startAtServerTime>0}`：这是"放行时刻"的服务端时间戳。
 * 到点才起播；放行时刻已过则把位置外推到此刻；位置差 ≤550ms 不 seek（不冲掉已预缓冲的解码器）。
 */
import { decideCorrection as decideCorrectionBase, expectedPosMs } from './sync-math'

/** 放行瞬间允许直接开播的位置容差 */
export const BARRIER_RELEASE_SEEK_THRESHOLD_MS = 550
/** 开播/快进后的快速收敛窗 */
export const FAST_SYNC_WINDOW_MS = 4500
/** 快速收敛窗内直接硬跳的偏差阈值 */
export const FAST_HARD_SEEK_MS = 850

export interface BarrierReleaseInput {
  /** 放行时刻（服务端时间戳，≤0 表示立即） */
  startAtServerTime: number
  /** 放行时刻对应的基准位置 */
  basePosMs: number
  speed: number
  clockOffsetMs: number
  localNowMs: number
  /** 本机播放器当前位置 */
  localPosMs: number
  /** seek→出画延迟补偿（毫秒） */
  seekLeadMs: number
}

export type BarrierReleasePlan =
  | { readonly kind: 'seek_then_play'; readonly waitMs: number; readonly seekToMs: number; readonly targetPosMs: number; readonly speed: number }
  | { readonly kind: 'play_in_place'; readonly waitMs: number; readonly targetPosMs: number; readonly speed: number }

export function planBarrierRelease(i: BarrierReleaseInput): BarrierReleasePlan {
  const speed = i.speed > 0 ? i.speed : 1
  const waitMs = i.startAtServerTime > 0 ? Math.max(0, i.startAtServerTime - (i.localNowMs + i.clockOffsetMs)) : 0
  // 放行时刻已过：位置按 speed 外推到此刻；还没到：就停在基准位置等
  const target = waitMs <= 0 && i.startAtServerTime > 0
    ? expectedPosMs(i.basePosMs, i.startAtServerTime, i.localNowMs, i.clockOffsetMs, speed)
    : i.basePosMs
  if (Math.abs(i.localPosMs - target) > BARRIER_RELEASE_SEEK_THRESHOLD_MS) {
    return { kind: 'seek_then_play', waitMs, seekToMs: Math.max(0, target + i.seekLeadMs), targetPosMs: target, speed }
  }
  return { kind: 'play_in_place', waitMs, targetPosMs: target, speed }
}

/**
 * 快速收敛窗内的纠偏：开播/快进后 4.5s 内偏差 ≥850ms 直接硬跳（不等 1500ms 的常规阈值），
 * 窗外退回常规阶梯。
 */
export function decideCorrectionFast(localPosMs: number, expected: number, isExplicitSeek: boolean, baseSpeed: number, inFastWindow: boolean):
  | { readonly kind: 'hard_seek'; readonly targetPosMs: number }
  | { readonly kind: 'gentle_rate'; readonly rate: number }
  | { readonly kind: 'none' } {
  const absDrift = Math.abs(localPosMs - expected)
  if (inFastWindow && !isExplicitSeek && absDrift >= FAST_HARD_SEEK_MS && absDrift < 1500) {
    return { kind: 'hard_seek', targetPosMs: expected }
  }
  return decideCorrectionBase(localPosMs, expected, isExplicitSeek, baseSpeed)
}
