/**
 * 一起看上下行 JSON 编解码（对齐安卓 SyncProtocol.kt，线格式字节级一致）。
 */
import { arrOf, objOf, strOf } from '../quark/models'
import { type SyncMedia, syncMediaFromJson, syncMediaToJson, type SyncMember, syncMemberFromObj, syncMemberToObj, type SyncBarrier, parseSyncBarrier, SyncPresence } from './sync-models'

export const SYNC_PROTOCOL_VERSION = 1

export type SyncAction =
  | { readonly kind: 'play'; readonly positionMs: number | null; readonly speed: number | null }
  | { readonly kind: 'pause'; readonly positionMs: number | null }
  | { readonly kind: 'seek'; readonly positionMs: number }
  | { readonly kind: 'speed'; readonly speed: number }
  | { readonly kind: 'media_change'; readonly media: SyncMedia }
  | { readonly kind: 'buffering'; readonly buffering: boolean }
  | { readonly kind: 'ready'; readonly barrierId: string }

export interface SyncInvite {
  serverUrl: string
  secret: string
  roomId: string
  inviterName: string
}

/** 成员在线态 */
export const PRESENCE_IDLE = 'idle'
export const PRESENCE_WATCHING = 'watching'

/* ==================== 上行 ==================== */

export function encodeEnter(roomId: string, clientId: string, secret: string, nickname: string, presence: SyncPresence, rttMs: number | null): string {
  const o: Record<string, unknown> = {
    type: 'enter', v: SYNC_PROTOCOL_VERSION, roomId, clientId, secret, nickname, mode: presence, caps: ['ready-barrier'],
  }
  if (rttMs !== null && rttMs > 0) {
    o['rttMs'] = rttMs
  }
  return JSON.stringify(o)
}

export function encodeAction(action: SyncAction): string {
  switch (action.kind) {
    case 'play': {
      const o: Record<string, unknown> = { type: 'play' }
      if (action.positionMs !== null) {
        o['positionMs'] = action.positionMs
      }
      if (action.speed !== null) {
        o['speed'] = action.speed
      }
      return JSON.stringify(o)
    }
    case 'pause': {
      const o: Record<string, unknown> = { type: 'pause' }
      if (action.positionMs !== null) {
        o['positionMs'] = action.positionMs
      }
      return JSON.stringify(o)
    }
    case 'seek':
      return JSON.stringify({ type: 'seek', positionMs: action.positionMs })
    case 'speed':
      return JSON.stringify({ type: 'speed', speed: action.speed })
    case 'media_change':
      return JSON.stringify({ type: 'media_change', media: syncMediaToJson(action.media), playing: true })
    case 'buffering':
      return JSON.stringify({ type: 'buffering', buffering: action.buffering })
    case 'ready':
      return JSON.stringify({ type: 'ready', barrierId: action.barrierId })
  }
}

export function encodePresence(presence: SyncPresence): string {
  return JSON.stringify({ type: 'presence', mode: presence })
}

export function encodeLeave(): string {
  return JSON.stringify({ type: 'leave' })
}

export function encodePing(clientTimeMs: number, rttMs: number | null): string {
  const o: Record<string, unknown> = { type: 'ping', clientTime: clientTimeMs }
  if (rttMs !== null && rttMs > 0) {
    o['rttMs'] = rttMs
  }
  return JSON.stringify(o)
}

/** 权威实时进度卡（3s 保鲜 / report_pos 回包） */
export function encodeAnchor(positionMs: number, playing: boolean, speed: number, respondTo: string | null): string {
  const o: Record<string, unknown> = {
    type: 'anchor', positionMs: Math.max(0, Math.trunc(positionMs)), playing, speed,
  }
  if (respondTo !== null && respondTo.trim().length > 0) {
    o['respondTo'] = respondTo
  }
  return JSON.stringify(o)
}

export function encodeSyncPull(): string {
  return JSON.stringify({ type: 'sync_pull' })
}

/* ==================== 下行 ==================== */

export type SyncDownstream =
  | { readonly type: 'state_snapshot'; readonly roomId: string; readonly snapshot: SyncSnapshot; readonly liveAnchor: boolean }
  | { readonly type: 'state'; readonly op: string; readonly seq: number; readonly serverTime: number; readonly playing: boolean; readonly basePosMs: number; readonly speed: number; readonly media: SyncMedia | null; readonly members: SyncMember[]; readonly from: SyncMember | null; readonly barrierId: string; readonly startAtServerTime: number; readonly barrier: SyncBarrier | null }
  | { readonly type: 'ack'; readonly op: string; readonly seq: number; readonly serverTime: number }
  | { readonly type: 'barrier_status'; readonly barrierId: string; readonly ready: number; readonly members: number; readonly total: number; readonly cancelled: boolean; readonly serverTime: number; readonly timeoutMs: number }
  | { readonly type: 'peer_status'; readonly roomId: string; readonly members: SyncMember[]; readonly changed: SyncMember | null }
  | { readonly type: 'peer_buffering'; readonly from: SyncMember | null; readonly buffering: boolean; readonly serverTime: number }
  | { readonly type: 'peer_watching'; readonly from: SyncMember | null; readonly media: SyncMedia | null; readonly title: string; readonly serverTime: number }
  | { readonly type: 'report_pos'; readonly requesterId: string }
  | { readonly type: 'sync_tick'; readonly roomId: string; readonly serverTime: number; readonly basePosMs: number; readonly playing: boolean; readonly speed: number; readonly media: SyncMedia | null; readonly from: SyncMember | null }
  | { readonly type: 'pong'; readonly clientTime: number; readonly serverTime: number }
  | { readonly type: 'error'; readonly code: string; readonly message: string }

/** 房间最新快照：basePosMs 为 serverTime 这一刻的锚定进度，播放中按 speed 外推 */
export interface SyncSnapshot {
  roomId: string
  media: SyncMedia | null
  playing: boolean
  basePosMs: number
  speed: number
  serverTime: number
  seq: number
  members: SyncMember[]
  barrier: SyncBarrier | null
}

function idList(v: unknown): string[] {
  const out: string[] = []
  for (const x of arrOf(v)) {
    if (typeof x === 'string' && x.length > 0) {
      out.push(x)
    }
  }
  return out
}

function memberList(v: unknown): SyncMember[] {
  const out: SyncMember[] = []
  for (const x of arrOf(v)) {
    const o = objOf(x)
    if (o !== null) {
      out.push(syncMemberFromObj(o))
    }
  }
  return out
}

export function parseSyncDownstream(raw: string): SyncDownstream | null {
  const o = objOf(parseSyncJson(raw))
  if (o === null) {
    return null
  }
  const type = strOf(o['type'])
  switch (type) {
    case 'state_snapshot': {
      const roomId = strOf(o['roomId'])
      return {
        type, roomId, liveAnchor: o['liveAnchor'] === true,
        snapshot: {
          roomId,
          media: syncMediaFromJson(objOf(o['media'])),
          playing: o['playing'] === true,
          basePosMs: numOf(o['basePosMs']),
          speed: speedOf(o['speed']),
          serverTime: numOf(o['serverTime']),
          seq: numOf(o['seq']),
          members: memberList(o['members']),
          barrier: parseSyncBarrier(objOf(o['barrier'])),
        },
      }
    }
    case 'state':
      return {
        type,
        op: strOf(o['op']),
        seq: numOf(o['seq']),
        serverTime: numOf(o['serverTime']),
        playing: o['playing'] === true,
        basePosMs: numOf(o['basePosMs']),
        speed: speedOf(o['speed']),
        media: syncMediaFromJson(objOf(o['media'])),
        members: memberList(o['members']),
        from: syncMemberFromObjOrNull(o['from']),
        barrierId: strOf(o['barrierId']),
        startAtServerTime: numOf(o['startAtServerTime']),
        barrier: parseSyncBarrier(objOf(o['barrier'])),
      }
    case 'ack':
      return { type, op: strOf(o['op']), seq: numOf(o['seq']), serverTime: numOf(o['serverTime']) }
    case 'barrier_status':
      return {
        type,
        barrierId: strOf(o['barrierId']),
        ready: idList(o['ready']).length,
        members: idList(o['members']).length,
        total: numOf(o['total']),
        cancelled: o['cancelled'] === true,
        serverTime: numOf(o['serverTime']),
        timeoutMs: numOf(o['timeoutMs']),
      }
    case 'peer_status':
      return { type, roomId: strOf(o['roomId']), members: memberList(o['members']), changed: syncMemberFromObjOrNull(o['changed']) }
    case 'peer_buffering':
      return { type, from: syncMemberFromObjOrNull(o['from']), buffering: o['buffering'] === true, serverTime: numOf(o['serverTime']) }
    case 'peer_watching':
      return { type, from: syncMemberFromObjOrNull(o['from']), media: syncMediaFromJson(objOf(o['media'])), title: strOf(o['title']), serverTime: numOf(o['serverTime']) }
    case 'report_pos':
      return { type, requesterId: strOf(o['requesterId']) }
    case 'sync_tick':
      return {
        type,
        roomId: strOf(o['roomId']),
        serverTime: numOf(o['serverTime']),
        basePosMs: numOf(o['basePosMs']),
        playing: o['playing'] === true,
        speed: speedOf(o['speed']),
        media: syncMediaFromJson(objOf(o['media'])),
        from: syncMemberFromObjOrNull(o['from']),
      }
    case 'pong':
      return { type, clientTime: numOf(o['clientTime']), serverTime: numOf(o['serverTime']) }
    case 'error':
      return { type, code: strOf(o['code']), message: strOf(o['message']) }
    default:
      return null
  }
}

function parseSyncJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return null
  }
}

function numOf(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

function speedOf(v: unknown): number {
  const n = numOf(v)
  return n > 0 ? n : 1
}

function syncMemberFromObjOrNull(v: unknown): SyncMember | null {
  const o = objOf(v)
  return o === null ? null : syncMemberFromObj(o)
}

/** 脱敏：日志里绝不出现 secret、STARBASE-SYNC:// 原始串、夸克提取码 */
export function redactSyncText(raw: string, secret: string = ''): string {
  if (raw.length === 0) {
    return ''
  }
  let out = raw.replace(/STARBASE-SYNC:\/\/[A-Za-z0-9_-]+/g, 'STARBASE-SYNC://***')
  out = out.replace(/"passcode"\s*:\s*"[^"]*"/g, '"passcode":"***"')
  out = out.replace(/passcode=[^\s&,;]+/g, 'passcode=***')
  out = out.replace(/"secret"\s*:\s*"[^"]*"/g, '"secret":"***"')
  if (secret.length > 0) {
    out = out.split(secret).join('***')
  }
  return out
}
