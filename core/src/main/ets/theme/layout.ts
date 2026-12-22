/**
 * 海报卡数学锁死高度的唯一真源（对齐 PosterCard.kt）。
 * 封面严格 2:3，下方文字区恒定 —— 无副信息时也必须渲染空串占位，绝不能用 if 跳过。
 */
export const POSTER_ASPECT = 2 / 3
export const POSTER_RADIUS = 10
export const POSTER_BORDER = 0.5
/** 横排卡片宽度 */
export const POSTER_CARD_WIDTH = 114
/** 文字区高度：16 + 2 + 14 + 7 = 39，取 42 留余量 */
export const POSTER_TEXT_BLOCK_HEIGHT = 42
export const POSTER_GAP_H = 10
export const POSTER_GAP_V = 16
export const POSTER_IMAGE_WIDTH = 360
export const POSTER_IMAGE_HEIGHT = 540
/** 封面右上角唯一允许的角标 */
export const POSTER_BADGE_MAX = 1

/** 海报降采样尺寸：按列宽换算像素，但上限 360×540（与母本一致，兼顾清晰与内存） */
export function posterSampleSize(columnWidthVp: number): { width: number; height: number } {
  const w = Math.min(POSTER_IMAGE_WIDTH, Math.max(120, Math.round(columnWidthVp * 3)))
  return { width: w, height: Math.round((w * 3) / 2) }
}

/**
 * 手机 + 平板全页面响应式断点（任务书 1.3 矩阵）。
 * width 为内容区宽度（vp）。
 */
export interface LayoutBreakpoint {
  readonly compact: boolean
  readonly hPad: number
  readonly gridColumns: number
  readonly twoColumnResults: boolean
  readonly maxWidth: number
  readonly railWidth: number
}

export function layoutFor(widthVp: number): LayoutBreakpoint {
  const w = Number.isFinite(widthVp) ? Math.max(0, widthVp) : 0
  const compact = w < 600
  let gridColumns = 6
  if (w < 480) {
    gridColumns = 3
  } else if (w < 700) {
    gridColumns = 4
  } else if (w < 940) {
    gridColumns = 5
  }
  return {
    compact,
    hPad: compact ? 16 : 24,
    gridColumns,
    twoColumnResults: w >= 740,
    maxWidth: w >= 600 ? 820 : 0,
    railWidth: 72,
  }
}

/** 二级页内容容器限宽：设置/安全/缓存 760，历史/收藏 820 */
export function pageMaxWidth(kind: 'narrow' | 'wide'): number {
  return kind === 'narrow' ? 760 : 820
}
