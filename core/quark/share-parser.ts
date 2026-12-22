/**
 * 夸克分享链接解析（对齐安卓 QuarkShareParser.kt）。
 * 宁可不解析也不猜错：拿不到 pwdId 就返回 null。
 */

export interface QuarkShareRef {
  /** 分享 id（URL 里的最后一段） */
  readonly pwdId: string
  /** 提取码，null = 没给 */
  readonly passcode: string | null
  /** 原始文本里带的分享标题（「」或【】里的内容） */
  readonly title: string | null
}

const LINK = /(?:https?:\/\/)?(?:pan|drive)\.quark\.cn\/s\/([A-Za-z0-9_-]+)(\?[^\s"'<>）)]*)?/i
const PASSCODE_IN_TEXT = /(?:提取码|访问码|密码)\s*[:：]?\s*([A-Za-z0-9]{2,8})/
const PWD_IN_QUERY = /[?&]pwd=([A-Za-z0-9]+)/i
const TITLE = /[「【]([^」】]{1,60})[」】]/

/** 从任意文案中解析分享引用；null = 这段文本里没有可识别的夸克分享链接 */
export function parseQuarkShare(rawText: string | null | undefined): QuarkShareRef | null {
  const text = String(rawText ?? '').trim()
  if (text.length === 0) {
    return null
  }
  const m = LINK.exec(text)
  if (m === null) {
    return null
  }
  const pwdId = m[1] ?? ''
  if (pwdId.length < 4) {
    return null
  }
  const query = m[2] ?? ''
  let fromQuery: string | null = null
  if (query.length > 0) {
    const q = PWD_IN_QUERY.exec(query)
    fromQuery = q === null ? null : q[1] ?? null
  }
  const t = PASSCODE_IN_TEXT.exec(text)
  const fromText = t === null ? null : t[1] ?? null
  // 提取码优先级：URL 的 pwd= > 正文「提取码：」
  const passcode = fromQuery ?? fromText
  const tm = TITLE.exec(text)
  const rawTitle = tm === null ? '' : (tm[1] ?? '').trim()
  return {
    pwdId,
    passcode: passcode !== null && passcode.length > 0 ? passcode : null,
    title: rawTitle.length > 0 ? rawTitle : null,
  }
}

/** 生成分享链接（不带提取码，避免把凭据写进日志） */
export function shareLinkOf(pwdId: string): string {
  return `https://pan.quark.cn/s/${pwdId}`
}

/** 裸 shareId 判定：纯字母数字 6~32 位，不含任何 URL 特征字符 */
export function isBareShareId(s: string): boolean {
  return /^[0-9a-zA-Z]{6,32}$/.test(s.trim())
}

/** shareId（可选提取码）→ 可直接解析的分享链接 */
export function buildShareLink(shareId: string, passcode?: string | null): string {
  const id = String(shareId ?? '').trim()
  if (id.length === 0) {
    return ''
  }
  const base = `https://pan.quark.cn/s/${id}`
  const code = String(passcode ?? '').trim()
  return code.length > 0 ? `${base}?pwd=${code}` : base
}

/**
 * 续播去重用的稳定键：能取出裸 id 就用裸 id，否则回落原串
 * （与电脑版 shareKeyId 一致 —— 回落而不是空串，否则无法解析的键之间会互相碰撞）。
 */
export function shareIdOf(key: string): string {
  const raw = String(key ?? '').trim()
  if (raw.length === 0) {
    return ''
  }
  const cleanKey = raw.replace(/#ep=\d+$/, '').trim()
  if (isBareShareId(cleanKey)) {
    return cleanKey
  }
  const m = /pan\.quark\.cn\/s\/([0-9a-zA-Z]{6,32})/.exec(cleanKey)
  return m !== null && m[1] !== undefined ? m[1] : cleanKey
}

/** 严格口径：只取裸 shareId，取不到返回空串（用于"这是不是一条夸克分享"的判定） */
export function strictShareIdOf(key: string): string {
  const raw = String(key ?? '').trim()
  if (raw.length === 0) {
    return ''
  }
  const cleanKey = raw.replace(/#ep=\d+$/, '').trim()
  if (isBareShareId(cleanKey)) {
    return cleanKey
  }
  const m = /pan\.quark\.cn\/s\/([0-9a-zA-Z]{6,32})/.exec(cleanKey)
  return m !== null && m[1] !== undefined ? m[1] : ''
}

/** 从 shareKey 里取出提取码 */
export function passcodeOf(key: string): string {
  const cleanKey = String(key ?? '').trim().replace(/#ep=\d+$/, '')
  const m = /[?&]pwd=([0-9A-Za-z]{3,8})/i.exec(cleanKey)
  return m !== null && m[1] !== undefined ? m[1] : ''
}
