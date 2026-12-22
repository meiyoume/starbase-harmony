import { describe, it, expect } from 'vitest'
import { isAllowed, isAllowedOnSoft } from '../core/src/main/ets/theme/contrast-rules'
import { PureBlackColors, PureWhiteColors } from '../core/src/main/ets/theme/tokens'

describe('text/surface usage rules', () => {
  it('primary and secondary text work on every opaque surface in both themes', () => {
    for (const t of [PureWhiteColors, PureBlackColors]) {
      for (const text of ['textPrimary', 'textSecondary'] as const) {
        for (const surface of ['bg', 'surface', 'surfaceElevated'] as const) {
          expect(isAllowed(t, text, surface), `${text} on ${surface}`).toBe(true)
        }
      }
    }
  })

  it('muted text is only legal on the canvas, never inside a dark card', () => {
    expect(isAllowed(PureBlackColors, 'textMuted', 'bg')).toBe(true)
    expect(isAllowed(PureBlackColors, 'textMuted', 'surface')).toBe(false)
    expect(isAllowed(PureBlackColors, 'textMuted', 'surfaceElevated')).toBe(false)
    expect(isAllowed(PureWhiteColors, 'textMuted', 'bg')).toBe(true)
    expect(isAllowed(PureWhiteColors, 'textMuted', 'surface')).toBe(true)
  })

  it('solid accent buttons only take onAccent text', () => {
    for (const t of [PureWhiteColors, PureBlackColors]) {
      expect(isAllowed(t, 'onAccent', 'accent')).toBe(true)
      expect(isAllowed(t, 'textPrimary', 'accent')).toBe(false)
      expect(isAllowed(t, 'textMuted', 'accent')).toBe(false)
    }
  })

  it('error container only takes its paired text color', () => {
    for (const t of [PureWhiteColors, PureBlackColors]) {
      expect(isAllowed(t, 'onErrorContainer', 'errorContainer')).toBe(true)
      expect(isAllowed(t, 'textPrimary', 'errorContainer')).toBe(false)
    }
  })

  it('onAccent never sits on a plain surface', () => {
    expect(isAllowed(PureWhiteColors, 'onAccent', 'surface')).toBe(false)
  })

  it('soft accent chip keeps text legible after flattening', () => {
    for (const t of [PureWhiteColors, PureBlackColors]) {
      for (const base of ['bg', 'surface'] as const) {
        expect(isAllowedOnSoft(t, 'textPrimary', base), `textPrimary on soft/${base}`).toBe(true)
      }
    }
  })
})
