/**
 * WCAG 2.1 相对亮度与对比度（与安卓 Contrast.kt / ThemeSettingsTest 同一套公式）。
 * 每次构建都重算一遍，保证设计稿色值真的达标，而不是"估的"。
 */
export const AA_NORMAL = 4.5
export const AA_LARGE = 3.0
export const AAA_NORMAL = 7.0
export const AAA_LARGE = 4.5

/** sRGB 分量（0..1）线性化 */
export function linearize(c: number): number {
  const d = c
  return d <= 0.03928 ? d / 12.92 : Math.pow((d + 0.055) / 1.055, 2.4)
}

/** 相对亮度，入参是 sRGB 分量 0..1 */
export function luminance(r: number, g: number, b: number): number {
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b)
}

/** 两个亮度之间的对比度（结果 ≥ 1） */
export function ratio(l1: number, l2: number): number {
  const hi = Math.max(l1, l2)
  const lo = Math.min(l1, l2)
  return (hi + 0.05) / (lo + 0.05)
}

/** `#RRGGBB` → 相对亮度；支持带 alpha 的 `#RRGGBBAA`（忽略 alpha，只算色相亮度） */
export function luminanceOf(hex: string): number {
  const { r, g, b } = hexToRgb(hex)
  return luminance(r / 255, g / 255, b / 255)
}

/** 两个 `#RRGGBB` 的对比度 */
export function ratioOf(fg: string, bg: string): number {
  return ratio(luminanceOf(fg), luminanceOf(bg))
}

export interface Rgb {
  readonly r: number
  readonly g: number
  readonly b: number
}

export function hexToRgb(hex: string): Rgb {
  const h = hex.trim().replace(/^#/, '')
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  const n = parseInt(full.slice(0, 6), 16)
  if (!Number.isFinite(n)) {
    return { r: 0, g: 0, b: 0 }
  }
  return { r: (n >> 16) & 0xff, g: (n >> 8) & 0xff, b: n & 0xff }
}

/** `rgba(r,g,b,a)` 叠在不透明底色上的等效不透明色 */
export function flattenRgba(fg: string, bg: string): string {
  const m = /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)$/i.exec(fg.trim())
  if (!m) {
    return fg
  }
  const f = { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) }
  const a = Number(m[4])
  const b = hexToRgb(bg)
  const mix = (x: number, y: number): number => Math.round(x * a + y * (1 - a))
  const to = (v: number): string => v.toString(16).padStart(2, '0')
  return `#${to(mix(f.r, b.r))}${to(mix(f.g, b.g))}${to(mix(f.b, b.b))}`
}
