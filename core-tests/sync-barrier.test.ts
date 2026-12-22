import { describe, it, expect } from 'vitest'
import { planBarrierRelease, decideCorrectionFast, BARRIER_RELEASE_SEEK_THRESHOLD_MS, FAST_HARD_SEEK_MS } from '../core/src/main/ets/sync/sync-barrier'

describe('barrier release plan', () => {
  const base = {
    basePosMs: 0, speed: 1, clockOffsetMs: 0, localNowMs: 100_000, localPosMs: 0, seekLeadMs: 0,
  }

  it('waits until the server start time before playing', () => {
    const plan = planBarrierRelease({ ...base, startAtServerTime: 102_500 })
    expect(plan.waitMs).toBe(2500)
    expect(plan.kind).toBe('play_in_place')
    expect(plan.targetPosMs).toBe(0)
  })

  it('extrapolates the position when the start time has already passed', () => {
    const plan = planBarrierRelease({ ...base, startAtServerTime: 99_000 })
    expect(plan.waitMs).toBe(0)
    expect(plan.targetPosMs).toBe(1000)
    expect(plan.kind).toBe('seek_then_play')
    expect(plan.seekToMs).toBe(1000)
  })

  it('applies the clock offset and the playback speed', () => {
    // 本地时间 + 偏移 = 服务端时间：偏移 +500 时服务端"现在"是 100500，放行时刻 100000 已过 500ms
    // → 不等待，且位置按 speed 外推这 500ms
    expect(planBarrierRelease({ ...base, startAtServerTime: 100_000, clockOffsetMs: 500 })).toMatchObject({ waitMs: 0, targetPosMs: 500 })
    expect(planBarrierRelease({ ...base, startAtServerTime: 101_000, clockOffsetMs: 500 }).waitMs).toBe(500)
    expect(planBarrierRelease({ ...base, startAtServerTime: 101_000, clockOffsetMs: -500 }).waitMs).toBe(1500)
    expect(planBarrierRelease({ ...base, startAtServerTime: 95_000, speed: 2 }).targetPosMs).toBe(10_000)
    expect(planBarrierRelease({ ...base, startAtServerTime: 95_000, speed: 0 }).targetPosMs).toBe(5000)
  })

  it('does not seek when the local position is already within 550ms', () => {
    expect(planBarrierRelease({ ...base, startAtServerTime: 100_000, localPosMs: BARRIER_RELEASE_SEEK_THRESHOLD_MS }).kind).toBe('play_in_place')
    expect(planBarrierRelease({ ...base, startAtServerTime: 100_000, localPosMs: BARRIER_RELEASE_SEEK_THRESHOLD_MS + 1 }).kind).toBe('seek_then_play')
    expect(planBarrierRelease({ ...base, startAtServerTime: 100_000, localPosMs: 4000 }).seekToMs).toBe(0)
  })

  it('adds the seek lead when a seek is needed, but never seeks below zero', () => {
    // 放行时刻已过 1s：目标 1000ms，本地在 0 → 需要 seek，目标上再叠加出画补偿
    const ahead = planBarrierRelease({ ...base, startAtServerTime: 99_000, seekLeadMs: 120 })
    expect(ahead.kind === 'seek_then_play' ? ahead.seekToMs : undefined).toBe(1120)
    // 本地超前很多：目标 0，先加出画补偿再钳到不低于 0（与母本 coerceAtLeast(0) 顺序一致）
    const behind = planBarrierRelease({ ...base, startAtServerTime: 100_000, localPosMs: 9999, seekLeadMs: 120 })
    expect(behind.kind === 'seek_then_play' ? behind.seekToMs : undefined).toBe(120)
    const atZero = planBarrierRelease({ ...base, startAtServerTime: 100_000, localPosMs: 9999, seekLeadMs: 0 })
    expect(atZero.kind === 'seek_then_play' ? atZero.seekToMs : undefined).toBe(0)
    // 位置差在容差内：不 seek，也就没有 seekToMs
    const inPlace = planBarrierRelease({ ...base, startAtServerTime: 101_000, seekLeadMs: 120 })
    expect(inPlace.kind).toBe('play_in_place')
    expect('seekToMs' in inPlace).toBe(false)
  })

  it('treats a missing start time as immediate release at the base position', () => {
    const plan = planBarrierRelease({ ...base, startAtServerTime: 0 })
    expect(plan.waitMs).toBe(0)
    expect(plan.targetPosMs).toBe(0)
    expect(plan.kind).toBe('play_in_place')
  })
})

describe('fast convergence window', () => {
  it('hard-seeks sooner inside the window and falls back to the normal ladder outside', () => {
    expect(decideCorrectionFast(1000 + FAST_HARD_SEEK_MS, 1000, false, 1, true)).toEqual({ kind: 'hard_seek', targetPosMs: 1000 })
    expect(decideCorrectionFast(1000 + FAST_HARD_SEEK_MS - 1, 1000, false, 1, true).kind).toBe('gentle_rate')
    expect(decideCorrectionFast(1000 + FAST_HARD_SEEK_MS, 1000, false, 1, false).kind).toBe('gentle_rate')
    expect(decideCorrectionFast(1000 + 2000, 1000, false, 1, false)).toEqual({ kind: 'hard_seek', targetPosMs: 1000 })
    expect(decideCorrectionFast(1000, 1000, false, 1, true)).toEqual({ kind: 'none' })
    expect(decideCorrectionFast(1000, 1000, true, 1, true)).toEqual({ kind: 'hard_seek', targetPosMs: 1000 })
  })
})
