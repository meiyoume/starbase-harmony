/**
 * 一起看数据模型（对齐安卓 SyncModels.kt）。
 * 媒体同步描述符只带「可公开的定位信息」；严禁把房主的夸克文件 fid / Cookie / 登录态塞进协议。
 */

export type SyncPresence = 'idle' | 'watching'

export type SyncMedia =
  | { readonly kind: 'quark_share'; readonly shareUrl: string; readonly passcode: string; readonly title: string; readonly episodeName: string; readonly sourceShareFid: string; readonly episodeIndex: number; readonly pdirFid: string; readonly driveFid: string; readonly drivePdirFid: string; readonly ownerTag: string }
  | { readonly kind: 'quark_drive'; readonly driveFid: string; readonly drivePdirFid: string; readonly title: string; readonly episodeName: string; readonly episodeIndex: number; readonly ownerTag: string; readonly shareError: string }
  | { readonly kind: 'cms_vod'; readonly siteKey: string; readonly vodId: string; readonly title: string; readonly lineName: string; readonly episodeIndex: number }
  | { readonly kind: 'live_channel'; readonly channelId: string; readonly channelName: string }

export interface SyncMember {
  clientId: string
  nickname: string
  presence: SyncPresence
  buffering: boolean
}

/** Ready Barrier：多设备同步起播前等待所有在线端首帧就绪 */
export interface SyncBarrier {
  id: string
  ready: string[]
  members: string[]
  total: number
  timeoutMs: number
}

export function syncMemberFromObj(o: Record<string, unknown>): SyncMember {
  return {
    clientId: str(o['clientId']),
    nickname: str(o['nickname']),
    presence: o['mode'] === 'watching' ? 'watching' : 'idle',
    buffering: o['buffering'] === true,
  }
}

export function syncMemberToObj(m: SyncMember): Record<string, unknown> {
  return { clientId: m.clientId, nickname: m.nickname, mode: m.presence, buffering: m.buffering }
}

export function parseSyncBarrier(v: unknown): SyncBarrier | null {
  const o = obj(v)
  if (o === null) {
    return null
  }
  const id = str(o['barrierId'])
  if (id.length === 0) {
    return null
  }
  const members = ids(o['members'])
  const total = Math.max(num(o['total']), members.length)
  return {
    id,
    ready: ids(o['ready']),
    members,
    total,
    timeoutMs: o['timeoutMs'] === undefined ? 25000 : num(o['timeoutMs']),
  }
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

function obj(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function ids(v: unknown): string[] {
  const out: string[] = []
  if (Array.isArray(v)) {
    for (const x of v) {
      if (typeof x === 'string' && x.length > 0) {
        out.push(x)
      }
    }
  }
  return out
}

/** 媒体描述符 → 线格式 JSON 对象 */
export function syncMediaToJson(media: SyncMedia): Record<string, unknown> {
  if (media.kind === 'quark_share') {
    const o: Record<string, unknown> = {
      kind: 'quark_share', shareUrl: media.shareUrl, passcode: media.passcode, title: media.title,
      episodeName: media.episodeName, sourceShareFid: media.sourceShareFid, episodeIndex: media.episodeIndex,
    }
    if (media.pdirFid.trim().length > 0) {
      o['pdirFid'] = media.pdirFid
    }
    if (media.driveFid.trim().length > 0) {
      o['driveFid'] = media.driveFid
    }
    if (media.drivePdirFid.trim().length > 0) {
      o['drivePdirFid'] = media.drivePdirFid
    }
    if (media.ownerTag.trim().length > 0) {
      o['ownerTag'] = media.ownerTag
    }
    return o
  }
  if (media.kind === 'quark_drive') {
    const o: Record<string, unknown> = {
      kind: 'quark_drive', driveFid: media.driveFid, title: media.title, episodeName: media.episodeName, episodeIndex: media.episodeIndex,
    }
    if (media.drivePdirFid.trim().length > 0) {
      o['drivePdirFid'] = media.drivePdirFid
    }
    if (media.ownerTag.trim().length > 0) {
      o['ownerTag'] = media.ownerTag
    }
    if (media.shareError.trim().length > 0) {
      o['shareError'] = media.shareError
    }
    return o
  }
  if (media.kind === 'cms_vod') {
    return { kind: 'cms_vod', siteKey: media.siteKey, vodId: media.vodId, title: media.title, lineName: media.lineName, episodeIndex: media.episodeIndex }
  }
  return { kind: 'live_channel', channelId: media.channelId, channelName: media.channelName }
}

/** 线格式 JSON 对象 → 媒体描述符；kind 未知或关键字段缺失返回 null */
export function syncMediaFromJson(o: Record<string, unknown> | null): SyncMedia | null {
  if (o === null) {
    return null
  }
  const kind = str(o['kind'])
  if (kind === 'quark_share') {
    return {
      kind, shareUrl: str(o['shareUrl']), passcode: str(o['passcode']), title: str(o['title']),
      episodeName: str(o['episodeName']), sourceShareFid: str(o['sourceShareFid']), episodeIndex: Math.trunc(num(o['episodeIndex'])),
      pdirFid: str(o['pdirFid']), driveFid: str(o['driveFid']), drivePdirFid: str(o['drivePdirFid']), ownerTag: str(o['ownerTag']),
    }
  }
  if (kind === 'quark_drive') {
    const fid = str(o['driveFid']).trim()
    if (fid.length === 0) {
      return null
    }
    return {
      kind, driveFid: fid, drivePdirFid: str(o['drivePdirFid']), title: str(o['title']), episodeName: str(o['episodeName']),
      episodeIndex: Math.trunc(num(o['episodeIndex'])), ownerTag: str(o['ownerTag']), shareError: str(o['shareError']),
    }
  }
  if (kind === 'cms_vod') {
    return {
      kind, siteKey: str(o['siteKey']), vodId: str(o['vodId']), title: str(o['title']), lineName: str(o['lineName']),
      episodeIndex: Math.trunc(num(o['episodeIndex'])),
    }
  }
  if (kind === 'live_channel') {
    return { kind, channelId: str(o['channelId']), channelName: str(o['channelName']) }
  }
  return null
}

/** 跨端媒体同一性判断：防止电脑版与安卓版因片名/文件名细微差异误触发重新加载 */
export function isSameSyncMedia(a: SyncMedia | null, b: SyncMedia | null): boolean {
  if (a === null || b === null) {
    return false
  }
  if (a === b) {
    return true
  }
  const driveA = a.kind === 'quark_drive' || a.kind === 'quark_share' ? a.driveFid.trim() : ''
  const driveB = b.kind === 'quark_drive' || b.kind === 'quark_share' ? b.driveFid.trim() : ''
  if (driveA.length > 0 && driveB.length > 0) {
    return driveA === driveB
  }
  if (a.kind === 'quark_drive' && b.kind === 'quark_drive') {
    return a.driveFid.trim().length > 0 && a.driveFid === b.driveFid
  }
  if (a.kind === 'quark_share' && b.kind === 'quark_share') {
    const idA = quarkShareIdOf(a.shareUrl)
    const idB = quarkShareIdOf(b.shareUrl)
    if (idA.length === 0 || idA !== idB) {
      return false
    }
    if (a.sourceShareFid.trim().length > 0 && b.sourceShareFid.trim().length > 0) {
      return a.sourceShareFid === b.sourceShareFid
    }
    const dirA = a.pdirFid.trim()
    const dirB = b.pdirFid.trim()
    if (dirA.length > 0 && dirA !== '0' && dirB.length > 0 && dirB !== '0' && dirA !== dirB) {
      return false
    }
    const nameA = normalizeSyncEpisodeName(a.episodeName)
    const nameB = normalizeSyncEpisodeName(b.episodeName)
    if (nameA.length > 0 && nameB.length > 0) {
      return nameA === nameB
    }
    return a.episodeIndex === b.episodeIndex
  }
  if (a.kind === 'live_channel' && b.kind === 'live_channel') {
    if (a.channelId.length > 0 && a.channelId === b.channelId) {
      return true
    }
    const ka = normalizeLiveChannelKey(a.channelName.length > 0 ? a.channelName : a.channelId)
    const kb = normalizeLiveChannelKey(b.channelName.length > 0 ? b.channelName : b.channelId)
    return ka.length > 0 && ka === kb
  }
  return false
}

const QUARK_SHARE_ID_RE = /pan\.quark\.cn\/s\/([A-Za-z0-9]+)/i
const CCTV_KEY_RE = /cctv[\s\-:_]*(\d+\+?|5\+|4k|8k)/i

function quarkShareIdOf(url: string): string {
  const m = QUARK_SHARE_ID_RE.exec(url)
  return m === null || m[1] === undefined ? '' : m[1].trim()
}

/** 规范化直播频道台名/ID，便于电脑版 `cctv:cctv1` 与手机版 `CCTV-1 综合` 精确互认 */
export function normalizeLiveChannelKey(raw: string): string {
  const s = raw.trim().toLowerCase()
  if (s.length === 0) {
    return ''
  }
  const m = CCTV_KEY_RE.exec(s)
  if (m !== null && m[1] !== undefined) {
    return `cctv${m[1].toLowerCase()}`
  }
  return s.replace(/^cctv:/, '').replace(/[\s\-_·•()（）\[\]【】]/g, '').replace(/(高清|超清|标清|4k|hd)$/i, '')
}

/** 规范化剧集文件名（去扩展名、方括号标签、空白和标点后小写），用于跨端同一集兜底匹配 */
export function normalizeSyncEpisodeName(raw: string): string {
  const base = raw.trim().replace(/\.[A-Za-z0-9]{1,5}$/, '').toLowerCase()
  if (base.length === 0) {
    return ''
  }
  const stripped = base.replace(/\[[^\]]*\]|\([^)]*\)|【[^】]*】/g, ' ')
  return stripped.replace(/[\s._\-·]+/g, '') || base
}
