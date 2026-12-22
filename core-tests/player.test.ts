import { describe, it, expect } from 'vitest'
import { BackAction, onPlayerBack, shouldHoldFullscreen } from '../core/src/main/ets/player/player-mode'
import {
  applyVertical, shouldApply, toIntValue, progress, percent, isNegligibleDrag,
  isInsideSafeArea, gestureSpanVp, MIN_BRIGHTNESS,
} from '../core/src/main/ets/player/player-gesture'
import {
  resumePositionMs, shouldSkipIntro, introSkipWindowMs, shouldSkipOutro,
  formatClock, remainingLabel, resumeHint,
} from '../core/src/main/ets/player/resume-policy'
import { fractionOf, timeAt, seekDelta, previewDelta, formatDelta, watchedPercent } from '../core/src/main/ets/player/player-seek'
import {
  currentTrackIndex, isCurrentTrack, transcodeRows, transcodeIndexFor, type TrackRef,
} from '../core/src/main/ets/player/track-selection'
import {
  pickTrack, isOriginalAfterPick, normalizeTrackPref, wantsOriginal, pickTrackForSync,
  type PlayOptions, type PlayTrack,
} from '../core/src/main/ets/player/track-preference'

describe('player back layering', () => {
  it('locks win over everything', () => {
    expect(onPlayerBack(true, true, true, true)).toBe(BackAction.IGNORE)
  })
  it('sync panel, then episode panel, then fullscreen, then exit', () => {
    expect(onPlayerBack(true, false, true, true)).toBe(BackAction.CLOSE_SYNC_PANEL)
    expect(onPlayerBack(true, false, true, false)).toBe(BackAction.CLOSE_PANEL)
    expect(onPlayerBack(true, false, false, false)).toBe(BackAction.EXIT_FULLSCREEN)
    expect(onPlayerBack(false, false, false, false)).toBe(BackAction.EXIT_PLAYER)
  })
  it('shell holds fullscreen on a landscape tablet', () => {
    expect(shouldHoldFullscreen(true, false)).toBe(true)
    expect(shouldHoldFullscreen(false, true)).toBe(true)
    expect(shouldHoldFullscreen(false, false)).toBe(false)
  })
})

describe('vertical gesture math', () => {
  it('twenty slow frames accumulate to +3 volume steps (the truncation bug)', () => {
    let vol = 5
    let last = 5
    let applied = 0
    // 每帧位移换算约 +0.15 档
    for (let f = 0; f < 20; f++) {
      vol = applyVertical(vol, -0.01 * 65, 65, 15)
      if (shouldApply(vol, last)) {
        last = toIntValue(vol)
        applied++
      }
    }
    expect(applied).toBeGreaterThanOrEqual(3)
    expect(toIntValue(vol)).toBe(8)
  })

  it('clamps at both ends and respects the brightness floor', () => {
    expect(applyVertical(14.9, -1000, 100, 15)).toBe(15)
    expect(applyVertical(0.5, 1000, 100, 1, MIN_BRIGHTNESS)).toBe(MIN_BRIGHTNESS)
  })

  it('degenerate span leaves the value untouched', () => {
    expect(applyVertical(7, -50, 0, 15)).toBe(7)
  })

  it('overlay progress is continuous, percent is an integer', () => {
    expect(progress(7.5, 15)).toBeCloseTo(0.5, 10)
    expect(percent(15, 15)).toBe(100)
    expect(percent(7.5, 15)).toBe(50)
    expect(percent(-3, 15)).toBe(0)
  })

  it('24vp edge band rejects gesture starts', () => {
    expect(isInsideSafeArea(30, 30, 360, 640)).toBe(true)
    expect(isInsideSafeArea(10, 300, 360, 640)).toBe(false)
    expect(isInsideSafeArea(300, 635, 360, 640)).toBe(false)
    expect(isInsideSafeArea(180, 320, 0, 640)).toBe(false)
  })

  it('a jittery tap is not a drag', () => {
    expect(isNegligibleDrag(3, 2)).toBe(true)
    expect(isNegligibleDrag(9, 0)).toBe(false)
    expect(gestureSpanVp(800)).toBeCloseTo(520, 10)
  })
})

describe('resume policy', () => {
  it('resumes only inside [5s, 95%) with a known duration', () => {
    expect(resumePositionMs(0, 100000)).toBeNull()
    expect(resumePositionMs(4999, 100000)).toBeNull()
    expect(resumePositionMs(5000, 100000)).toBe(5000)
    expect(resumePositionMs(94999, 100000)).toBe(94999)
    expect(resumePositionMs(95000, 100000)).toBeNull()
    expect(resumePositionMs(60000, 0)).toBeNull()
    expect(resumePositionMs(120000, 100000)).toBeNull()
  })

  it('intro skip happens once, only near the start', () => {
    expect(introSkipWindowMs(90000)).toBe(10000)
    expect(introSkipWindowMs(10000)).toBe(3000)
    expect(introSkipWindowMs(60000)).toBe(10000)
    expect(shouldSkipIntro(1000, 90000, false)).toBe(true)
    expect(shouldSkipIntro(1000, 90000, true)).toBe(false)
    expect(shouldSkipIntro(50000, 90000, false)).toBe(false)
    expect(shouldSkipIntro(0, 0, false)).toBe(false)
  })

  it('outro skip needs a next episode', () => {
    expect(shouldSkipOutro(95000, 100000, 10000, true)).toBe(true)
    expect(shouldSkipOutro(95000, 100000, 10000, false)).toBe(false)
    expect(shouldSkipOutro(89000, 100000, 10000, true)).toBe(false)
    expect(shouldSkipOutro(100000, 100000, 10000, true)).toBe(false)
  })

  it('clock formatting', () => {
    expect(formatClock(0)).toBe('00:00')
    expect(formatClock(61000)).toBe('01:01')
    expect(formatClock(3661000)).toBe('1:01:01')
    expect(resumeHint(65000)).toBe('已定位至上次观看 01:05')
  })

  it('remaining label never shows "剩 0 分钟"', () => {
    expect(remainingLabel(30000, 0)).toBe('已看 00:30')
    expect(remainingLabel(96000, 100000)).toBe('已看完')
    expect(remainingLabel(95000, 100000)).toBe('已看完')
    expect(remainingLabel(94000, 100000)).toBe('剩不足 1 分钟')
    expect(remainingLabel(40000, 100000)).toBe('剩 1 分钟')
    expect(remainingLabel(39000, 100000)).toBe('剩 2 分钟')
  })
})

describe('seek math', () => {
  it('tap position maps to time and clamps', () => {
    expect(fractionOf(50, 100)).toBeCloseTo(0.5, 10)
    expect(fractionOf(-5, 100)).toBe(0)
    expect(fractionOf(150, 100)).toBe(1)
    expect(fractionOf(50, 0)).toBe(0)
    expect(timeAt(0.6, 10000)).toBe(6000)
    expect(timeAt(0.6, 0)).toBe(0)
  })

  it('horizontal drag moves by half a movie per screen width', () => {
    expect(seekDelta(1000, 360, 7200, 720)).toBe(2800)
    expect(seekDelta(0, -99999, 7200, 720)).toBe(0)
    expect(seekDelta(100, 50, 0, 720)).toBe(100)
    expect(seekDelta(100, 50, 7200, 0)).toBe(100)
  })

  it('preview delta is target minus origin, with a direction word', () => {
    expect(previewDelta(9000, 4000)).toBe(5000)
    expect(formatDelta(5000)).toBe('快进 00:05')
    expect(formatDelta(-15000)).toBe('快退 00:15')
    expect(formatDelta(0)).toBe('原位 00:00')
  })

  it('watched percent', () => {
    expect(watchedPercent(2500, 10000)).toBe(25)
    expect(watchedPercent(5000, 0)).toBe(0)
  })
})

describe('track selection', () => {
  const tracks: TrackRef[] = [
    { name: '流畅', isOriginal: false },
    { name: '高清', isOriginal: false },
    { name: '原画', isOriginal: true },
  ]

  it('exactly one row is marked current (never all transcodes)', () => {
    const i = currentTrackIndex(tracks, '高清', false)
    expect(i).toBe(1)
    expect(tracks.filter((_, k) => isCurrentTrack(k, tracks, '高清', false))).toHaveLength(1)
  })

  it('falls back to name, then to track kind', () => {
    expect(currentTrackIndex(tracks, '原画', false)).toBe(2)
    expect(currentTrackIndex(tracks, '', false)).toBe(0)
    expect(currentTrackIndex(tracks, '', true)).toBe(2)
    expect(currentTrackIndex([], '高清', false)).toBe(-1)
  })

  it('transcode tiers skip the original row', () => {
    expect(transcodeRows(tracks)).toEqual([
      { listIndex: 0, tier: 0, name: '流畅' },
      { listIndex: 1, tier: 1, name: '高清' },
    ])
    expect(transcodeIndexFor(5, 2)).toBe(1)
    expect(transcodeIndexFor(-1, 2)).toBe(0)
    expect(transcodeIndexFor(0, 0)).toBe(-1)
  })
})

describe('track preference with missing-track fallback', () => {
  const low: PlayTrack = { name: '流畅', url: 'u-low' }
  const orig: PlayTrack = { name: '原画', url: 'u-orig' }
  const both: PlayOptions = { transcodeTracks: [low], original: orig }
  const onlyT: PlayOptions = { transcodeTracks: [low], original: null }
  const onlyO: PlayOptions = { transcodeTracks: [], original: orig }

  it('honours the preference when both tracks exist', () => {
    expect(pickTrack('ORIGINAL', both)?.url).toBe('u-orig')
    expect(pickTrack('TRANSCODE', both)?.url).toBe('u-low')
  })
  it('falls back instead of failing to play', () => {
    expect(pickTrack('ORIGINAL', onlyT)?.url).toBe('u-low')
    expect(pickTrack('TRANSCODE', onlyO)?.url).toBe('u-orig')
    expect(pickTrack('ORIGINAL', { transcodeTracks: [], original: null })).toBeNull()
  })
  it('unknown values normalise to transcode; sync never asks for original', () => {
    expect(normalizeTrackPref('garbage')).toBe('TRANSCODE')
    expect(normalizeTrackPref(' original ')).toBe('ORIGINAL')
    expect(wantsOriginal(null)).toBe(false)
    expect(pickTrackForSync(both)?.url).toBe('u-low')
    expect(pickTrackForSync(onlyO)?.url).toBe('u-orig')
  })
  it('reports the actual track, not the preference', () => {
    expect(isOriginalAfterPick('ORIGINAL', both)).toBe(true)
    expect(isOriginalAfterPick('ORIGINAL', onlyT)).toBe(false)
    expect(isOriginalAfterPick('TRANSCODE', onlyO)).toBe(true)
  })
})
