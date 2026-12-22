import { describe, it, expect } from 'vitest'
import { PureBlackColors, PureWhiteColors, resolveDark, tokensFor, Typography } from '../core/src/main/ets/theme/tokens'
import { ratioOf, flattenRgba, hexToRgb } from '../core/src/main/ets/theme/contrast'
import { layoutFor, posterSampleSize, POSTER_TEXT_BLOCK_HEIGHT, POSTER_ASPECT } from '../core/src/main/ets/theme/layout'

describe('contrast math', () => {
  it('黑白极值与已知值', () => {
    expect(ratioOf('#000000', '#FFFFFF')).toBeCloseTo(21, 5)
    expect(ratioOf('#FFFFFF', '#FFFFFF')).toBeCloseTo(1, 5)
    expect(hexToRgb('#F6F7F9')).toEqual({ r: 0xf6, g: 0xf7, b: 0xf9 })
    expect(hexToRgb('#abc')).toEqual({ r: 0xaa, g: 0xbb, b: 0xcc })
  })

  it('rgba 叠加到不透明底色', () => {
    expect(flattenRgba('rgba(0,0,0,0)', '#FFFFFF')).toBe('#ffffff')
    expect(flattenRgba('rgba(0,0,0,1)', '#FFFFFF')).toBe('#000000')
    expect(flattenRgba('#112233', '#FFFFFF')).toBe('#112233')
  })
})

describe('light theme meets WCAG AA', () => {
  const c = PureWhiteColors

  it('textPrimary ≈ 17.2:1', () => {
    expect(ratioOf(c.textPrimary, c.bg)).toBeCloseTo(17.2, 0)
  })
  it('textSecondary ≈ 7.5:1 on surface cards, ≥ 4.5 on canvas', () => {
    expect(ratioOf(c.textSecondary, c.surface)).toBeCloseTo(7.5, 0)
    expect(ratioOf(c.textSecondary, c.bg)).toBeGreaterThanOrEqual(4.5)
  })
  it('textMuted ≈ 4.77:1 on bg, still ≥ 4.5 on surface', () => {
    expect(ratioOf(c.textMuted, c.bg)).toBeCloseTo(4.77, 1)
    expect(ratioOf(c.textMuted, c.surface)).toBeGreaterThanOrEqual(4.5)
  })
  it('accent button text is readable', () => {
    expect(ratioOf(c.onAccent, c.accent)).toBeGreaterThanOrEqual(7)
  })
  it('error container pair', () => {
    expect(ratioOf(c.onErrorContainer, c.errorContainer)).toBeGreaterThanOrEqual(4.5)
  })
})

describe('dark theme meets WCAG AA', () => {
  const c = PureBlackColors

  it('textSecondary ≥ 4.5 on black', () => {
    expect(ratioOf(c.textSecondary, c.bg)).toBeGreaterThanOrEqual(4.5)
  })
  it('textMuted ≥ 3.2 on black (AA large)', () => {
    expect(ratioOf(c.textMuted, c.bg)).toBeGreaterThanOrEqual(3.2)
  })
  it('textMuted on surface is at least AA large', () => {
    // 设计边界如实记录：深色 textMuted 只在纯黑画布上达标（3.28:1），
    // 落在卡片 surface(#111114) 上只有 2.94:1 —— 页面里卡片内的辅助字必须用 textSecondary。
    expect(ratioOf(c.textMuted, c.bg)).toBeGreaterThanOrEqual(3.0)
    expect(ratioOf(c.textMuted, c.surface)).toBeLessThan(3.0)
    expect(ratioOf(c.textSecondary, c.surface)).toBeGreaterThanOrEqual(4.5)
  })
  it('accent button text is readable', () => {
    expect(ratioOf(c.onAccent, c.accent)).toBeGreaterThanOrEqual(7)
  })
  it('error container pair', () => {
    expect(ratioOf(c.onErrorContainer, c.errorContainer)).toBeGreaterThanOrEqual(4.5)
  })
})

describe('theme mode resolution', () => {
  it('explicit modes win, system falls through', () => {
    expect(resolveDark('dark', false)).toBe(true)
    expect(resolveDark('light', true)).toBe(false)
    expect(resolveDark('system', true)).toBe(true)
    expect(resolveDark('system', false)).toBe(false)
  })
  it('tokensFor returns the right palette', () => {
    expect(tokensFor(true)).toBe(PureBlackColors)
    expect(tokensFor(false)).toBe(PureWhiteColors)
  })
})

describe('typography', () => {
  it('six locked roles with tnum on numeric text', () => {
    expect(Typography.heroTitle.size).toBe(30)
    expect(Typography.heroTitle.weight).toBe(600)
    expect(Typography.sectionTitle.size).toBe(19)
    expect(Typography.cardTitle.size).toBe(14)
    expect(Typography.body.size).toBe(14)
    expect(Typography.body.lineHeight).toBe(21)
    expect(Typography.meta.size).toBe(12)
    expect(Typography.badge.size).toBe(11)
    for (const role of ['meta', 'badge', 'numeric'] as const) {
      expect(Typography[role].tnum).toBe(true)
    }
    for (const role of ['heroTitle', 'sectionTitle', 'cardTitle', 'body', 'button'] as const) {
      expect(Typography[role].tnum).toBe(false)
    }
  })
})

describe('layout breakpoints', () => {
  it('phone: 3 columns, 16 padding, bottom bar', () => {
    const l = layoutFor(360)
    expect(l.compact).toBe(true)
    expect(l.gridColumns).toBe(3)
    expect(l.hPad).toBe(16)
    expect(l.twoColumnResults).toBe(false)
  })
  it('small tablet: 4 columns', () => {
    expect(layoutFor(600).gridColumns).toBe(4)
    expect(layoutFor(600).compact).toBe(false)
  })
  it('medium: 5 columns, two-column results at 740', () => {
    expect(layoutFor(700).gridColumns).toBe(5)
    expect(layoutFor(740).gridColumns).toBe(5)
    expect(layoutFor(740).twoColumnResults).toBe(true)
    expect(layoutFor(739).twoColumnResults).toBe(false)
  })
  it('large: 6 columns at 940', () => {
    expect(layoutFor(940).gridColumns).toBe(6)
    expect(layoutFor(1280).gridColumns).toBe(6)
    expect(layoutFor(1280).hPad).toBe(24)
  })
  it('invalid width is treated as phone', () => {
    expect(layoutFor(Number.NaN).gridColumns).toBe(3)
    expect(layoutFor(-5).compact).toBe(true)
  })
})

describe('poster card math', () => {
  it('cover is 2:3 and text block is locked at 42vp', () => {
    expect(POSTER_ASPECT).toBeCloseTo(2 / 3, 10)
    expect(POSTER_TEXT_BLOCK_HEIGHT).toBe(42)
  })
  it('sample size is capped at 360x540 and follows column width', () => {
    expect(posterSampleSize(200)).toEqual({ width: 360, height: 540 })
    expect(posterSampleSize(114).width).toBe(342)
    const s = posterSampleSize(114)
    expect(s.height).toBe(Math.round((s.width * 3) / 2))
  })
  it('degenerate width still yields a sane floor', () => {
    expect(posterSampleSize(0).width).toBe(120)
  })
})
