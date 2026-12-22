/**
 * 星幕影院 · 鸿蒙版 语义色板（与安卓 StarbaseColors.kt / 电脑 PureBlackColors 逐值一致）。
 *
 * 纪律：任何页面严禁写裸色值，统一读 ThemeTokens。
 * accent 是唯一"强"色，它本身就是黑或白 —— 不存在第三强调色。
 * 功能状态色只允许出现在小圆点 / 状态文字 / 错误卡，绝不铺色块。
 */
export interface ThemeTokens {
  readonly bg: string
  readonly surface: string
  readonly surfaceElevated: string
  readonly border: string
  readonly borderStrong: string
  readonly textPrimary: string
  readonly textSecondary: string
  readonly textMuted: string
  readonly accent: string
  readonly onAccent: string
  readonly accentSoft: string
  readonly liveDot: string
  readonly warning: string
  readonly success: string
  readonly error: string
  readonly errorContainer: string
  readonly onErrorContainer: string
  readonly posterGradientStart: string
  readonly posterGradientEnd: string
  readonly scrimTop: string
  readonly scrimBottom: string
  readonly skeletonBase: string
  readonly skeletonHighlight: string
}

/** 纯黑 OLED 主题（观影沉浸） */
export const PureBlackColors: ThemeTokens = {
  bg: '#000000',
  surface: '#111114',
  surfaceElevated: '#18181D',
  border: '#232329',
  borderStrong: '#34343D',
  textPrimary: '#FFFFFF',
  textSecondary: '#8E8E93',
  textMuted: '#5E5E68',
  accent: '#FFFFFF',
  onAccent: '#000000',
  accentSoft: 'rgba(255,255,255,0.10)',
  liveDot: '#FF3B30',
  warning: '#FF9500',
  success: '#30D158',
  error: '#FF453A',
  errorContainer: '#2C1215',
  onErrorContainer: '#FFD6D6',
  posterGradientStart: '#1A1A1F',
  posterGradientEnd: '#111114',
  scrimTop: 'rgba(0,0,0,0)',
  scrimBottom: 'rgba(0,0,0,0.90)',
  skeletonBase: '#15151A',
  skeletonHighlight: '#1F1F26',
}

/** 精致浅色主题（默认日间） */
export const PureWhiteColors: ThemeTokens = {
  bg: '#F6F7F9',
  surface: '#FFFFFF',
  surfaceElevated: '#FFFFFF',
  border: '#E6E8EC',
  borderStrong: '#D0D5DD',
  textPrimary: '#111318',
  textSecondary: '#4E5563',
  textMuted: '#666E80',
  accent: '#18181B',
  onAccent: '#FFFFFF',
  accentSoft: 'rgba(24,24,27,0.063)',
  liveDot: '#E53935',
  warning: '#D97706',
  success: '#16A34A',
  error: '#DC2626',
  errorContainer: '#FEE2E2',
  onErrorContainer: '#7F1D1D',
  posterGradientStart: '#E9EBEF',
  posterGradientEnd: '#F2F4F7',
  scrimTop: 'rgba(0,0,0,0)',
  scrimBottom: 'rgba(0,0,0,0.85)',
  skeletonBase: '#EDEFF3',
  skeletonHighlight: '#F7F8FA',
}

export type ThemeMode = 'light' | 'dark' | 'system'

/** ThemeMode → 当前到底是不是暗色档 */
export function resolveDark(mode: ThemeMode, systemDark: boolean): boolean {
  if (mode === 'dark') {
    return true
  }
  if (mode === 'light') {
    return false
  }
  return systemDark
}

export function tokensFor(dark: boolean): ThemeTokens {
  return dark ? PureBlackColors : PureWhiteColors
}

export type TypographyRole =
  | 'heroTitle'
  | 'sectionTitle'
  | 'cardTitle'
  | 'body'
  | 'meta'
  | 'badge'
  | 'button'
  | 'numeric'

export interface TypographyToken {
  readonly size: number
  readonly lineHeight: number
  /** 字重 400 / 500 / 600（ArkUI FontWeight.Normal / Medium / Bold 映射见 entry 侧） */
  readonly weight: number
  /** 是否使用等宽数字（评分 / 时长 / 集数 / 容量 / 倒计时必须为 true） */
  readonly tnum: boolean
  readonly letterSpacing?: number
}

/** 6 档锁定排版（与 StarbaseTypography.kt 一致；meta / badge / numeric 走等宽数字） */
export const Typography: Readonly<Record<TypographyRole, TypographyToken>> = {
  heroTitle: { size: 30, lineHeight: 38, weight: 600, tnum: false, letterSpacing: -0.4 },
  sectionTitle: { size: 19, lineHeight: 26, weight: 600, tnum: false, letterSpacing: -0.1 },
  cardTitle: { size: 14, lineHeight: 19, weight: 500, tnum: false },
  body: { size: 14, lineHeight: 21, weight: 400, tnum: false },
  meta: { size: 12, lineHeight: 16, weight: 400, tnum: true },
  badge: { size: 11, lineHeight: 14, weight: 500, tnum: true },
  button: { size: 14, lineHeight: 18, weight: 500, tnum: false },
  numeric: { size: 14, lineHeight: 18, weight: 500, tnum: true },
}
