/**
 * 播放页竖向手势换算（对齐安卓 PlayerGestureMath.kt）。
 *
 * 根治两个现象：慢速上滑不动（小数被截断丢弃）、下滑狂掉（负数截断方向不同）。
 * 做法是浮点累加器：整个手势期间持有未截断的浮点值，只在取整跨过整数边界时才真正调系统 API。
 */

/** 边缘防误触：屏幕四周各 24vp 内起手的拖动不算手势 */
export const GESTURE_EDGE_VP = 24

/** 起手点是否在安全区内（x/y/width/height 为 vp） */
export function isInsideSafeArea(x: number, y: number, width: number, height: number): boolean {
  if (width <= 0 || height <= 0) {
    return false
  }
  return x >= GESTURE_EDGE_VP && x <= width - GESTURE_EDGE_VP && y >= GESTURE_EDGE_VP && y <= height - GESTURE_EDGE_VP
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

/**
 * 竖向拖动的一次累加。
 * dy 向下为正；上滑（dy < 0）增大。spanVp 为"滑满整屏"对应的跨度。
 */
export function applyVertical(
  current: number,
  dy: number,
  spanVp: number,
  maxValue: number,
  minValue: number = 0,
): number {
  if (spanVp <= 0) {
    return clamp(current, minValue, maxValue)
  }
  const delta = (-dy / spanVp) * maxValue
  return clamp(current + delta, minValue, maxValue)
}

/** 这一帧是否需要真的调用系统 API（取整后与上次已应用的值不同） */
export function shouldApply(currentFloat: number, lastAppliedInt: number): boolean {
  return Math.round(currentFloat) !== lastAppliedInt
}

/** 浮点值 → 要应用的整数档位（未钳制，由调用方按上限钳） */
export function toIntValue(currentFloat: number): number {
  return Math.round(currentFloat)
}

/** 浮层进度 0..1（用浮点值，保证每移动 1 像素都线性跟手） */
export function progress(currentFloat: number, maxValue: number): number {
  if (maxValue <= 0) {
    return 0
  }
  return clamp(currentFloat / maxValue, 0, 1)
}

/** 百分比文案用的整数 0..100 */
export function percent(currentFloat: number, maxValue: number): number {
  return clamp(Math.round(progress(currentFloat, maxValue) * 100), 0, 100)
}

/** 一次竖向手势是否"几乎没动"（区分点击与拖动，阈值单位 vp） */
export function isNegligibleDrag(totalDy: number, totalDx: number, thresholdVp: number = 8): boolean {
  return Math.abs(totalDy) < thresholdVp && Math.abs(totalDx) < thresholdVp
}

/** 亮度下限：全黑会让用户以为死机 */
export const MIN_BRIGHTNESS = 0.02

/** "滑满整屏"的跨度：实测取可视高度的 65% */
export function gestureSpanVp(heightVp: number): number {
  return heightVp <= 0 ? 0 : heightVp * 0.65
}
