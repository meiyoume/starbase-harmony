/**
 * 上游错误响应体解析与人话翻译（对齐安卓 QuarkErrorBody.kt / QuarkRedact）。
 * 永远给出可读的一句话，且绝不全量带出响应体（里面可能有签名、路径、分享 token）。
 */

const KEEP_KEYS = ['status', 'code', 'message', 'msg', 'req_id', 'request_id', 'error', 'detail']
const SECRET_KEY_RE = /([\w.\-]*(?:cookie|token|sign|auth|key|secret|pass|session)[\w.\-]*)\s*[:=]\s*([^\s,;"'}]{4,})/gi

/** 文本里疑似凭据的键值对打码 */
export function maskSecrets(s: string): string {
  return s.replace(SECRET_KEY_RE, '$1=<redacted>')
}

/** 需要整段抹掉的 query 参数名（大小写不敏感） */
const SENSITIVE_PARAMS = ['sign', 'kps', 'vcode', 'token', 'access_token', 'auth', 'key', 'pwd_id', 'passcode', 'st', 'si', 'expire', 'uid']
const SENSITIVE_HEADERS = ['cookie', 'set-cookie', 'authorization']
const COOKIE_PAIR_RE = /(__puus|__pus|__kp|__kps|b-user-id|b-user-id-2)=[^;\s]+/g
const LONG_TOKEN_RE = /[A-Za-z0-9_\-]{32,}/g

/** 把任意文本里的敏感信息替换成 `***`（日志与 UI 文案的唯一出口） */
export function redactText(raw: string | null | undefined): string {
  const rawStr = String(raw ?? '')
  if (rawStr.length === 0) {
    return ''
  }
  let s = rawStr
  for (const p of SENSITIVE_PARAMS) {
    s = s.replace(new RegExp(`([?&]${p}=)[^&\\s]+`, 'gi'), '$1***')
  }
  for (const h of SENSITIVE_HEADERS) {
    s = s.replace(new RegExp(`(${h}:\\s*)[^\\r\\n]+`, 'gi'), '$1***')
  }
  s = s.replace(COOKIE_PAIR_RE, '$1=***')
  s = s.replace(LONG_TOKEN_RE, (v: string) => `***(${v.length})`)
  return s
}

/** 取前 n 个字符，压掉换行/制表符 */
function clip(s: string, n: number): string {
  const flat = s.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim()
  return flat.length > n ? `${flat.substring(0, n)}…` : flat
}

function isScalar(v: unknown): boolean {
  return v !== null && typeof v !== 'object'
}

function scalarToString(v: unknown): string {
  if (typeof v === 'string') {
    return v
  }
  if (typeof v === 'number' || typeof v === 'boolean') {
    return String(v)
  }
  return ''
}

/** 把一次失败响应压成一句可落盘的人话（只取白名单字段） */
export function describeErrorBody(httpStatus: number, body: string | null | undefined): string {
  const text = String(body ?? '')
  const parts: string[] = [`status=${httpStatus}`]
  if (text.trim().length === 0) {
    parts.push('body=(empty)')
    return parts.join(' ')
  }
  let obj: Record<string, unknown> | null = null
  try {
    const parsed: unknown = JSON.parse(text)
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      obj = parsed as Record<string, unknown>
    }
  } catch {
    obj = null
  }
  if (obj === null) {
    parts.push(`body=${clip(maskSecrets(text), 180)}`)
    return parts.join(' ')
  }
  let picked = 0
  for (const k of KEEP_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) {
      continue
    }
    const v = obj[k]
    if (v === null || v === undefined || !isScalar(v)) {
      continue
    }
    const sv = scalarToString(v)
    if (sv.length === 0) {
      continue
    }
    if (k === 'status' && sv === String(httpStatus)) {
      continue
    }
    parts.push(`${k}=${clip(maskSecrets(sv), 160)}`)
    picked++
  }
  if (picked === 0) {
    const names = Object.keys(obj)
    for (const k of names) {
      if (picked >= 4) {
        break
      }
      const v = obj[k]
      if (v === null || v === undefined || !isScalar(v)) {
        continue
      }
      const sv = scalarToString(v)
      if (sv.length === 0) {
        continue
      }
      parts.push(`${k}=${clip(maskSecrets(sv), 160)}`)
      picked++
    }
  }
  if (picked === 0) {
    parts.push(`keys=[${Object.keys(obj).slice(0, 10).join(',')}]`)
  }
  return parts.join(' ')
}

/**
 * 把失败响应翻成用户能理解并据此行动的中文。
 * 返回 (人话, 是否资源级)。资源级 = 这条分享本身不可用，该"换下一条"，不计入熔断。
 */
export function humanizeError(httpStatus: number, body: string | null | undefined): { message: string; resourceScoped: boolean } {
  const text = String(body ?? '')
  let obj: Record<string, unknown> | null = null
  try {
    const parsed: unknown = JSON.parse(text)
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      obj = parsed as Record<string, unknown>
    }
  } catch {
    obj = null
  }
  const bizCode = obj !== null && typeof obj['code'] === 'number' ? obj['code'] : 0
  const rawMsg = obj !== null
    ? (typeof obj['message'] === 'string' && obj['message'].length > 0
      ? obj['message']
      : typeof obj['msg'] === 'string' ? obj['msg'] : '')
    : ''
  const msg = maskSecrets(redactText(rawMsg))

  if (bizCode === 41012 || bizCode === 41031 || bizCode === 41006 || bizCode === 41038 || bizCode === 14001) {
    return { message: '这条分享已失效或被取消，请换下一条', resourceScoped: true }
  }
  if (bizCode === 41008 || bizCode === 41009) {
    return { message: '这条资源需要正确的提取码，请换下一条', resourceScoped: true }
  }
  if (bizCode === 41013 || bizCode === 41004 || bizCode === 41011) {
    return { message: '这条分享受限无法访问，请换下一条', resourceScoped: true }
  }
  if (httpStatus === 404 && (bizCode === 0 || text.trim().length === 0)) {
    return { message: '这条分享已失效或被取消，请换下一条', resourceScoped: true }
  }
  if (httpStatus === 429 || bizCode === 50003) {
    return { message: '夸克提醒请求太频繁，请稍等一会儿再试', resourceScoped: false }
  }
  if (httpStatus === 401 || bizCode === 31001 || bizCode === 31002 || bizCode === 31004) {
    return { message: '夸克登录态已失效，请重新登录', resourceScoped: false }
  }
  const tail = msg.length > 0 ? msg : '未知原因'
  const codePart = bizCode !== 0 ? ` / code=${bizCode}` : ''
  return { message: `夸克接口返回 ${httpStatus}${codePart}：${tail}`, resourceScoped: false }
}

const HAS_CJK_RE = /[\u4E00-\u9FFF]/

/** 异常 → 可直接展示的中文；技术性英文 / 取消异常一律回落到 fallback */
export function userFacingMessage(t: { readonly message?: string | null } | null | undefined, fallback: string): string {
  const raw = String(t?.message ?? '').trim()
  if (raw.length === 0) {
    return fallback
  }
  const low = raw.toLowerCase()
  if (
    low.indexOf('was cancelled') >= 0 || low.indexOf('job was cancelled') >= 0 ||
    low.indexOf('coroutine') >= 0 || low === 'canceled' || low === 'cancelled' ||
    low.indexOf('attempt to invoke') === 0 || low.indexOf('java.') === 0 ||
    low.indexOf('kotlin.') === 0 || low.indexOf('androidx.') === 0
  ) {
    return fallback
  }
  const redacted = redactText(raw)
  if (redacted.length === 0) {
    return fallback
  }
  if (HAS_CJK_RE.test(redacted)) {
    return redacted
  }
  if (low.indexOf('timeout') >= 0 || low.indexOf('timed out') >= 0) {
    return '请求超时，请稍后重试'
  }
  if (low.indexOf('unknownhost') >= 0 || low.indexOf('unable to resolve') >= 0 || low.indexOf('no address') >= 0) {
    return '无法连接服务器，请检查网络'
  }
  if (low.indexOf('ssl') >= 0 || low.indexOf('handshake') >= 0 || low.indexOf('cert') >= 0) {
    return '安全连接失败，请检查网络或系统时间'
  }
  if (low.indexOf('eof') >= 0 || low.indexOf('unexpected end of stream') >= 0) {
    return '连接意外中断，请重试'
  }
  if (low.indexOf('connect') >= 0 || low.indexOf('refused') >= 0 || low.indexOf('reset') >= 0 || low.indexOf('broken pipe') >= 0) {
    return '网络连接中断，请稍后重试'
  }
  return redacted
}

/** 毫秒 → `mm:ss`，熔断倒计时用（向上取整：还有 1ms 也显示 00:01） */
export function formatRemaining(ms: number): string {
  const total = Math.trunc((Math.max(0, ms) + 999) / 1000)
  const m = Math.trunc(total / 60)
  const s = total % 60
  return `${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}`
}
