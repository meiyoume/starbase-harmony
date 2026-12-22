/**
 * 夸克登录 Cookie 的多域合并与登录页规则（对齐安卓 QuarkLoginCookies.kt）。
 * Set-Cookie 吸收与会话键判定在 api-client.ts 里（mergeSetCookies / cookieHasSession），这里不重复实现。
 */
import { cookieHasSession, mergeSetCookies } from './api-client'

export { cookieHasSession, mergeSetCookies }

/** 要读 Cookie 的五个域；顺序就是优先级：drive-pc > pan > drive-h > drive > 裸域 */
export const QUARK_COOKIE_URLS: readonly string[] = [
  'https://drive-pc.quark.cn/',
  'https://pan.quark.cn/',
  'https://drive-h.quark.cn/',
  'https://drive.quark.cn/',
  'https://quark.cn/',
]

/** 电脑版 UA：让用户能切到扫码登录 */
export const QUARK_DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

/**
 * 从多个域读到 Cookie 后合并成一个请求头。
 * 同名以**先出现的为准**（后面的域不覆盖）—— drive-pc 上的是"当前这套客户端"的最新值，
 * 父域常残留其它产品线写的老值。注意这与 Set-Cookie 吸收的合并方向相反。
 */
export function mergeQuarkCookies(parts: ReadonlyArray<string>): string {
  const jar = new Map<string, string>()
  for (const p of parts) {
    for (const part of p.split(';')) {
      const piece = part.trim()
      const eq = piece.indexOf('=')
      if (eq <= 0) {
        continue
      }
      const name = piece.substring(0, eq).trim()
      if (name.length === 0) {
        continue
      }
      if (!jar.has(name)) {
        jar.set(name, piece.substring(eq + 1).trim())
      }
    }
  }
  let out = ''
  for (const kv of jar.entries()) {
    out += out.length === 0 ? '' : '; '
    out += `${kv[0]}=${kv[1]}`
  }
  return out
}

/** 登录页里塞满唤端链接（quark:// / alipays:// 等）；非 http(s) 一律静默拦掉，避免白屏 */
export function shouldBlockQuarkUrl(url: string): boolean {
  if (url.length === 0) {
    return false
  }
  return !url.startsWith('http://') && !url.startsWith('https://')
}

/** 去掉 WebView 默认 UA 里的 `; wv` 标记（夸克据此识别内嵌浏览器） */
export function stripWebViewMark(ua: string): string {
  return ua.split('; wv').join('').split(' wv').join('')
}
