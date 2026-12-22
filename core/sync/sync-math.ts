/**
 * 一起看核心同步数学（对齐安卓 SyncDriftMath.kt / SyncInviteCodec.kt / MutualBufferPolicy.kt）。
 */

/* ==================== 时钟与纠偏 ==================== */

/** 死区：小于这个偏差一律不动 */
export const SYNC_DEADBAND_MS = 120
/** 温和追平区间下界 */
export const SYNC_GENTLE_DRIFT_MS = 350
/** 硬跳阈值 */
export const SYNC_HARD_SEEK_MS = 1500
/** 硬跳后的冷却窗口 */
export const SYNC_HARD_SEEK_COOLDOWN_MS = 2500

export interface ClockEstimate {
  rttMs: number
  offsetMs: number
}

/** clientSentMs 发 ping、clientReceivedMs 收 pong（带 serverTimeMs）；假设上下行对称 */
export function estimateClock(clientSentMs: number, serverTimeMs: number, clientReceivedMs: number): ClockEstimate {
  const rtt = Math.max(0, clientReceivedMs - clientSentMs)
  return { rttMs: rtt, offsetMs: serverTimeMs - (clientSentMs + Math.trunc(rtt / 2)) }
}

export function serverNowMs(localNowMs: number, clockOffsetMs: number): number {
  return localNowMs + clockOffsetMs
}

/** 理论进度：basePosMs 是 serverTimeMs 那一刻的锚定位置，按 speed 外推到现在 */
export function expectedPosMs(basePosMs: number, serverTimeMs: number, localNowMs: number, clockOffsetMs: number, speed: number): number {
  const elapsed = serverNowMs(localNowMs, clockOffsetMs) - serverTimeMs
  const safeSpeed = speed > 0 ? speed : 1
  const pos = basePosMs + Math.trunc(elapsed * safeSpeed)
  return pos < 0 ? 0 : pos
}

export type SyncCorrection =
  | { readonly kind: 'hard_seek'; readonly targetPosMs: number }
  | { readonly kind: 'gentle_rate'; readonly rate: number }
  | { readonly kind: 'none' }

/** 四级纠偏阶梯：显式 seek 或 ≥1500ms 硬跳；350–1500ms ±12%→20% 线性追平；120–350ms ±4%；<120ms 不动 */
export function decideCorrection(localPosMs: number, expected: number, isExplicitSeek: boolean, baseSpeed: number): SyncCorrection {
  const safeBase = baseSpeed > 0 ? baseSpeed : 1
  const drift = localPosMs - expected
  const absDrift = Math.abs(drift)
  if (isExplicitSeek || absDrift >= SYNC_HARD_SEEK_MS) {
    return { kind: 'hard_seek', targetPosMs: expected }
  }
  if (absDrift >= SYNC_GENTLE_DRIFT_MS) {
    const t = Math.min(1, Math.max(0, (absDrift - SYNC_GENTLE_DRIFT_MS) / (SYNC_HARD_SEEK_MS - SYNC_GENTLE_DRIFT_MS)))
    const mag = 0.12 + 0.08 * t
    return { kind: 'gentle_rate', rate: drift > 0 ? safeBase * (1 - mag) : safeBase * (1 + mag) }
  }
  if (absDrift >= SYNC_DEADBAND_MS) {
    return { kind: 'gentle_rate', rate: drift > 0 ? safeBase * 0.96 : safeBase * 1.04 }
  }
  return { kind: 'none' }
}

/** 硬跳的动态补偿量：只补播放器 seek→出画延迟（100ms→180ms） */
export function seekLeadMs(heartbeatGapMs: number, baseSpeed: number): number {
  const safeBase = baseSpeed > 0 ? baseSpeed : 1
  const t = Math.min(1, Math.max(0, (heartbeatGapMs - 900) / 900))
  return Math.trunc((100 + 80 * t) * safeBase)
}

/** 滑动窗口（最近 8 次）+ 最低 RTT Top-3 中位数滤波 */
export class ClockWindow {
  private readonly samples: ClockEstimate[] = []
  private readonly size: number
  bestRttMs: number = Number.MAX_SAFE_INTEGER
  bestOffsetMs: number = 0

  constructor(size: number = 8) {
    this.size = size
  }

  add(est: ClockEstimate): void {
    if (this.samples.length >= this.size) {
      this.samples.shift()
    }
    this.samples.push(est)
    const lowest = this.samples.slice().sort((a, b) => a.rttMs - b.rttMs).slice(0, Math.min(3, this.samples.length))
    const offsets = lowest.map((s) => s.offsetMs).sort((a, b) => a - b)
    this.bestRttMs = lowest[0].rttMs
    this.bestOffsetMs = offsets[Math.trunc(offsets.length / 2)]
  }

  reset(): void {
    this.samples.length = 0
    this.bestRttMs = Number.MAX_SAFE_INTEGER
    this.bestOffsetMs = 0
  }

  get count(): number {
    return this.samples.length
  }
}

/** 远端命令门闸：只接受严格递增的 seq；可重入计数用于切断回声 */
export class RemoteCommandGate {
  private lastAppliedSeq: number
  private applyingDepth: number = 0

  constructor(initialSeq: number = -1) {
    this.lastAppliedSeq = initialSeq
  }

  accept(seq: number): boolean {
    if (seq <= this.lastAppliedSeq) {
      return false
    }
    this.lastAppliedSeq = seq
    return true
  }

  lastApplied(): number {
    return this.lastAppliedSeq
  }

  reset(seq: number = -1): void {
    this.lastAppliedSeq = seq
  }

  isApplyingRemote(): boolean {
    return this.applyingDepth > 0
  }

  withRemoteApply<T>(block: () => T): T {
    this.applyingDepth++
    try {
      return block()
    } finally {
      this.applyingDepth--
    }
  }
}

/* ==================== 缓冲互等 ==================== */

export const PEER_BUFFERING_GRACE_MS = 1500
export const HINT_PEER_BUFFERING = '对方正在缓冲…'

export type BufferDecision = 'none' | 'pause_for_peer' | 'resume_after_peer'

export interface MutualBufferState {
  peerBuffering: boolean
  peerBufferingSinceMs: number | null
  localBuffering: boolean
  userPaused: boolean
  pausedForPeer: boolean
  hint: string | null
}

export const INITIAL_MUTUAL_BUFFER_STATE: MutualBufferState = {
  peerBuffering: false, peerBufferingSinceMs: null, localBuffering: false, userPaused: false, pausedForPeer: false, hint: null,
}

export interface BufferTransition {
  state: MutualBufferState
  decision: BufferDecision
}

function canResume(s: MutualBufferState): boolean {
  return s.pausedForPeer && !s.userPaused && !s.peerBuffering && !s.localBuffering
}

export function onPeerBuffering(state: MutualBufferState, buffering: boolean, nowMs: number): BufferTransition {
  if (buffering) {
    if (state.peerBuffering) {
      return { state, decision: 'none' }
    }
    return { state: { ...state, peerBuffering: true, peerBufferingSinceMs: nowMs, hint: null }, decision: 'none' }
  }
  const cleared: MutualBufferState = { ...state, peerBuffering: false, peerBufferingSinceMs: null, hint: null }
  if (canResume(cleared)) {
    return { state: { ...cleared, pausedForPeer: false }, decision: 'resume_after_peer' }
  }
  return { state: cleared, decision: 'none' }
}

/** 由定时器推进：对方持续缓冲满 1500ms 才介入 */
export function bufferTick(state: MutualBufferState, nowMs: number): BufferTransition {
  if (!state.peerBuffering || state.peerBufferingSinceMs === null) {
    return { state, decision: 'none' }
  }
  if (nowMs - state.peerBufferingSinceMs < PEER_BUFFERING_GRACE_MS || state.pausedForPeer) {
    return { state, decision: 'none' }
  }
  if (state.userPaused) {
    return state.hint === HINT_PEER_BUFFERING
      ? { state, decision: 'none' }
      : { state: { ...state, hint: HINT_PEER_BUFFERING }, decision: 'none' }
  }
  return { state: { ...state, pausedForPeer: true, hint: HINT_PEER_BUFFERING }, decision: 'pause_for_peer' }
}

export function onLocalBuffering(state: MutualBufferState, buffering: boolean): BufferTransition {
  const next: MutualBufferState = { ...state, localBuffering: buffering }
  if (buffering) {
    return { state: next, decision: 'none' }
  }
  if (canResume(next)) {
    return { state: { ...next, pausedForPeer: false, hint: null }, decision: 'resume_after_peer' }
  }
  return { state: next, decision: 'none' }
}

export function onUserPause(state: MutualBufferState): BufferTransition {
  return { state: { ...state, userPaused: true, pausedForPeer: false, hint: null }, decision: 'none' }
}

export function onUserPlay(state: MutualBufferState): BufferTransition {
  return { state: { ...state, userPaused: false }, decision: 'none' }
}

/* ==================== 邀请口令 ==================== */

export const SYNC_SCHEME = 'STARBASE-SYNC://'
export const SYNC_INVITE_HEADER = '【星幕一起看】复制整段打开星幕即可一键绑定：\n'
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const ROOM_ID_RE = /^[A-Za-z0-9_-]{8,32}$/
const TOKEN_RE = /STARBASE-SYNC:\/\/([A-Za-z0-9_-]+)/

/** 16 位高熵房间号 */
export function generateSyncRoomId(random: () => number = Math.random): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  let out = ''
  for (let i = 0; i < 16; i++) {
    out += chars[Math.floor(random() * chars.length)]
  }
  return out
}

/** 纯算术 UTF-8 编码（不依赖宿主全局对象） */
export function utf8Encode(text: string): Uint8Array {
  const out: number[] = []
  for (let i = 0; i < text.length; i++) {
    let cp = text.charCodeAt(i)
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
      const lo = text.charCodeAt(i + 1)
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00)
        i++
      }
    }
    if (cp < 0x80) {
      out.push(cp)
    } else if (cp < 0x800) {
      out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f))
    } else if (cp < 0x10000) {
      out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f))
    } else {
      out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f))
    }
  }
  return new Uint8Array(out)
}

/** 纯算术 UTF-8 解码（非法序列用 U+FFFD 替换，与宿主 TextDecoder 行为一致） */
export function utf8Decode(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length;) {
    const b0 = bytes[i]
    if (b0 < 0x80) {
      out += String.fromCharCode(b0)
      i++
      continue
    }
    let cp = 0
    let len = 0
    if ((b0 & 0xe0) === 0xc0) {
      cp = b0 & 0x1f
      len = 2
    } else if ((b0 & 0xf0) === 0xe0) {
      cp = b0 & 0x0f
      len = 3
    } else if ((b0 & 0xf8) === 0xf0) {
      cp = b0 & 0x07
      len = 4
    } else {
      out += '\ufffd'
      i++
      continue
    }
    if (i + len > bytes.length) {
      out += '\ufffd'
      break
    }
    let valid = true
    for (let k = 1; k < len; k++) {
      const b = bytes[i + k]
      if ((b & 0xc0) !== 0x80) {
        valid = false
        break
      }
      cp = (cp << 6) | (b & 0x3f)
    }
    if (!valid) {
      out += '\ufffd'
      i++
      continue
    }
    if (cp >= 0x10000) {
      cp -= 0x10000
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff))
    } else {
      out += String.fromCharCode(cp)
    }
    i += len
  }
  return out
}

export function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]
    const has1 = i + 1 < bytes.length
    const has2 = i + 2 < bytes.length
    const b1 = has1 ? bytes[i + 1] : 0
    const b2 = has2 ? bytes[i + 2] : 0
    out += B64[b0 >> 2]
    out += B64[((b0 & 0x03) << 4) | (b1 >> 4)]
    if (has1) {
      out += B64[((b1 & 0x0f) << 2) | (b2 >> 6)]
    }
    if (has2) {
      out += B64[b2 & 0x3f]
    }
  }
  return out
}

export function base64UrlDecodeBytes(text: string): Uint8Array | null {
  const clean = text.replace(/=+$/, '')
  if (clean.length === 0) {
    return new Uint8Array(0)
  }
  const out: number[] = []
  let buffer = 0
  let bits = 0
  for (const ch of clean) {
    const v = B64.indexOf(ch)
    if (v < 0) {
      return null
    }
    buffer = ((buffer << 6) | v) & 0xffffff
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out.push((buffer >> bits) & 0xff)
      buffer &= (1 << bits) - 1
    }
  }
  return new Uint8Array(out)
}

export function isSyncInviteValid(invite: SyncInviteLike): boolean {
  const url = invite.serverUrl.trim()
  if (!url.startsWith('wss://') && !url.startsWith('ws://')) {
    return false
  }
  if (/\s/.test(url)) {
    return false
  }
  const rest = url.substring(url.indexOf('://') + 3)
  if (rest.length === 0 || rest.startsWith('/')) {
    return false
  }
  return ROOM_ID_RE.test(invite.roomId)
}

interface SyncInviteLike {
  readonly serverUrl: string
  readonly roomId: string
}

export function encodeSyncInvite(invite: { serverUrl: string; secret: string; roomId: string; inviterName: string }): string {
  const payload = JSON.stringify({ u: invite.serverUrl, t: invite.secret, r: invite.roomId, n: invite.inviterName })
  return SYNC_INVITE_HEADER + SYNC_SCHEME + base64UrlEncodeBytes(utf8Encode(payload))
}

/** 从任意微信聊天文本里提取口令；非法输入返回 null，不抛异常 */
export function decodeSyncInvite(rawText: string): { serverUrl: string; secret: string; roomId: string; inviterName: string } | null {
  const m = TOKEN_RE.exec(rawText)
  if (m === null || m[1] === undefined) {
    return null
  }
  const bytes = base64UrlDecodeBytes(m[1])
  if (bytes === null || bytes.length === 0) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(utf8Decode(bytes)) as unknown
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null
  }
  const o = parsed as Record<string, unknown>
  const invite = {
    serverUrl: typeof o['u'] === 'string' ? o['u'].trim() : '',
    secret: typeof o['t'] === 'string' ? o['t'] : '',
    roomId: typeof o['r'] === 'string' ? o['r'].trim() : '',
    inviterName: typeof o['n'] === 'string' ? o['n'].trim() : '',
  }
  return isSyncInviteValid(invite) ? invite : null
}
