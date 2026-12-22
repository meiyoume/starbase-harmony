/**
 * 夸克业务层风控信号识别（对齐安卓 QuarkRisk.kt）。
 * 夸克的风控大部分时候不返回 429，而是 HTTP 200 + 业务码（23018 / 23019 …）。
 * 只看 HTTP 状态会把它当成"成功但没数据"继续发请求，一路把账号送进风控。
 * 策略：已知码 + 语义关键词双判，码值变了语义识别还能兜住。
 */

const KNOWN_CODES: Readonly<Record<number, string>> = {
  23019: '需要滑块/人机验证',
  23020: '请求被风控拦截',
  23021: '访问受限',
  31001: '登录已失效',
  31002: '登录已失效',
  31004: '登录已失效',
  41013: '文件访问被限制',
}

/** 23018 有两条分支：大文件下载限制（产品策略）vs 真·频率风控 */
const CODE_SIZE_LIMIT = 23018
const SIZE_LIMIT_WORDS = ['size limit', 'file size', 'download limit', '大小', '尺寸', '超过', 'too large']
const RISK_WORDS = ['频繁', '验证', '限制', '风控', 'risk', 'captcha', 'too many', 'rate limit', 'blocked']

interface JsonLike {
  readonly [k: string]: unknown
}

function asNumber(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

/** 判一个已解析的响应体是不是风控；null = 不是风控，否则返回中文原因 */
export function classifyQuarkRisk(json: JsonLike | null | undefined): string | null {
  if (json === null || json === undefined) {
    return null
  }
  const code = asNumber(json['code'])
  // 登录失效交给调用方按"需要重登"处理，不算防封
  if (code === 31001 || code === 31002 || code === 31004) {
    return null
  }
  const rawMsg = asString(json['message'])
  const msg = rawMsg.length > 0 ? rawMsg : asString(json['msg'])

  // 23018 先分流：命中"大小/尺寸"语义是下载限制，放行；否则是频控
  if (code === CODE_SIZE_LIMIT) {
    const lower = msg.toLowerCase()
    if (lower.trim().length === 0) {
      return '操作过于频繁（服务端限流）'
    }
    for (const w of SIZE_LIMIT_WORDS) {
      if (lower.indexOf(w) >= 0) {
        return null
      }
    }
    return '操作过于频繁（服务端限流）'
  }

  const known = KNOWN_CODES[code]
  if (known !== undefined) {
    return known
  }

  if (msg.length > 0) {
    const lower = msg.toLowerCase()
    for (const w of RISK_WORDS) {
      if (lower.indexOf(w) >= 0) {
        return `服务端风控：${msg.substring(0, 24)}`
      }
    }
  }

  const ok = json['ok'] !== false
  const status = asNumber(json['status'])
  if (!ok && status === 500 && code >= 23000 && code <= 23999) {
    return '服务端风控拦截'
  }
  return null
}

/** 这个错误是不是"大文件下载限制"（调用方据此降级走转码流） */
export function isSizeLimit(json: JsonLike | null | undefined): boolean {
  if (json === null || json === undefined || asNumber(json['code']) !== CODE_SIZE_LIMIT) {
    return false
  }
  const rawMsg = asString(json['message'])
  const msg = (rawMsg.length > 0 ? rawMsg : asString(json['msg'])).toLowerCase()
  if (msg.trim().length === 0) {
    return false
  }
  for (const w of SIZE_LIMIT_WORDS) {
    if (msg.indexOf(w) >= 0) {
      return true
    }
  }
  return false
}
