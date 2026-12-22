import { ratioOf, flattenRgba } from './contrast'
import type { ThemeTokens } from './tokens'

/**
 * 哪些"文字色 × 底色"组合允许在页面里使用（深色档的约束比浅色严）。
 * 页面审查工具（tools/audit-harmony.mjs）与单测共用这一份判据。
 */
export type TextRole = 'textPrimary' | 'textSecondary' | 'textMuted' | 'onAccent' | 'onErrorContainer'
export type SurfaceRole = 'bg' | 'surface' | 'surfaceElevated' | 'accent' | 'errorContainer'

/** 文字在某底色上需要的最低对比度：普通文字 4.5，弱提示（muted）按大字号放宽到 3.0 */
export function requiredRatio(role: TextRole): number {
  return role === 'textMuted' ? 3.0 : 4.5
}

/** 角色 → 令牌里的实际颜色 */
export function colorOf(tokens: ThemeTokens, role: TextRole): string {
  if (role === 'onAccent') {
    return tokens.onAccent
  }
  if (role === 'onErrorContainer') {
    return tokens.onErrorContainer
  }
  return tokens[role]
}

/** 该组合是否达标 */
export function isAllowed(tokens: ThemeTokens, text: TextRole, surface: SurfaceRole): boolean {
  if (surface === 'accent') {
    // 实心强调按钮上只允许 onAccent 一种文字色
    return text === 'onAccent' && ratioOf(tokens.onAccent, tokens.accent) >= 4.5
  }
  if (text === 'onAccent') {
    return false
  }
  if (surface === 'errorContainer') {
    return text === 'onErrorContainer' && ratioOf(tokens.onErrorContainer, tokens.errorContainer) >= 4.5
  }
  return ratioOf(colorOf(tokens, text), tokens[surface]) >= requiredRatio(text)
}

/** 需要压在半透明强调底（accentSoft）上的文字：先把底色压平再判 */
export function isAllowedOnSoft(tokens: ThemeTokens, text: TextRole, base: 'bg' | 'surface'): boolean {
  const flat = flattenRgba(tokens.accentSoft, tokens[base])
  return ratioOf(colorOf(tokens, text), flat) >= requiredRatio(text)
}
