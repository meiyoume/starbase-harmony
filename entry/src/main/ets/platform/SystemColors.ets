/**
 * 系统接口专用的颜色字面量。
 *
 * window.SystemBarProperties 只接受 '#AARRGGBB' 字符串，没有语义色入口，
 * 所以这几处字面量是平台接口的硬性格式，集中放在这里，是全工程唯一允许出现裸色值的地方。
 * 页面与组件严禁引用本文件，一律走 ThemeTokens。
 */
export const SYSTEM_BAR_TRANSPARENT = '#00000000'
export const SYSTEM_ICON_LIGHT = '#FFFFFF'
export const SYSTEM_ICON_DARK = '#000000'
