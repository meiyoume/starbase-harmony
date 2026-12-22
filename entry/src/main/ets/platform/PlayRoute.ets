import { Navigator } from './Navigator'

/** 选集里的一个条目：fid 用于网盘直链 / 分享转存，fileName 用于显示与匹配 */
export interface EpisodeOption {
  readonly fid: string
  readonly fileName: string
  readonly shareFidToken?: string
  readonly pdirFid?: string
}

/**
 * 播放页完整入参（序列化成 JSON 经路由 payload 传给 PlayerPage）。
 * 所有字段都显式给默认值，解码时逐项宽容读取，缺字段不影响旧记录续播。
 */
export interface PlayPayload {
  url: string
  headers: Record<string, string>
  title: string
  live: boolean
  historyKey: string
  episodeName: string
  episodeIndex: number
  poster: string
  /** 一起看媒体描述符 JSON（SyncMedia）；空串 = 不上报 */
  mediaJson: string
  startMs: number
  /** 分享单集转存后的新 fid（临时清理与清晰度切换用） */
  savedFid: string
  /** 我的网盘直接播放时的原始文件 fid（清晰度切换用） */
  driveFid: string
  sharePwdId: string
  sharePasscode: string
  shareTitle: string
  shareEpisodes: EpisodeOption[]
  drivePdirFid: string
  driveEpisodes: EpisodeOption[]
  ownerTag: string
  /** 央视官方页地址（非空时播放页显示 ArkWeb 隔离播放器，不走 AVPlayer） */
  cctvUrl: string
  channelId: string
  /** 播放中的直播线路下标（多线路切换用） */
  lineIndex: number
  /** 由一起看远端媒体自动拉起：不反弹 media_change / play，不抢先起播 */
  joinedFromPeer: boolean
}

export function emptyPlayPayload(): PlayPayload {
  const p: PlayPayload = {
    url: '', headers: {}, title: '', live: false, historyKey: '', episodeName: '', episodeIndex: 0,
    poster: '', mediaJson: '', startMs: 0, savedFid: '', driveFid: '', sharePwdId: '', sharePasscode: '', shareTitle: '',
    shareEpisodes: [], drivePdirFid: '', driveEpisodes: [], ownerTag: '', cctvUrl: '', channelId: '', lineIndex: 0,
    joinedFromPeer: false,
  }
  return p
}

function strOf(v: Object | undefined, fallback: string = ''): string {
  return typeof v === 'string' ? v as string : fallback
}

function numOf(v: Object | undefined, fallback: number = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v as number : fallback
}

function boolOf(v: Object | undefined, fallback: boolean = false): boolean {
  return typeof v === 'boolean' ? v as boolean : fallback
}

function episodesOf(v: Object | undefined): EpisodeOption[] {
  const out: EpisodeOption[] = []
  if (v === undefined || !Array.isArray(v)) {
    return out
  }
  const arr = v as Object[]
  for (const raw of arr) {
    if (raw === null || typeof raw !== 'object') {
      continue
    }
    const rec = raw as Record<string, Object>
    const fid = strOf(rec['fid'])
    const fileName = strOf(rec['fileName'])
    if (fid.length > 0) {
      const ep: EpisodeOption = {
        fid: fid, fileName: fileName,
        shareFidToken: strOf(rec['shareFidToken']),
        pdirFid: strOf(rec['pdirFid']),
      }
      out.push(ep)
    }
  }
  return out
}

function headersOf(v: Object | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (v === undefined || v === null || typeof v !== 'object') {
    return out
  }
  const rec = v as Record<string, Object>
  for (const k of Object.keys(rec)) {
    const val = rec[k]
    if (typeof val === 'string') {
      out[k] = val as string
    }
  }
  return out
}

export function encodePlayPayload(p: PlayPayload): string {
  return JSON.stringify(p)
}

/** 解析播放页入参 JSON；损坏或缺少 url/cctvUrl 返回 null */
export function decodePlayPayload(raw: string): PlayPayload | null {
  if (raw.length === 0) {
    return null
  }
  try {
    const rec = JSON.parse(raw) as Record<string, Object>
    if (rec === null || typeof rec !== 'object') {
      return null
    }
    const p = emptyPlayPayload()
    p.url = strOf(rec['url'])
    p.headers = headersOf(rec['headers'])
    p.title = strOf(rec['title'])
    p.live = boolOf(rec['live'], false)
    p.historyKey = strOf(rec['historyKey'])
    p.episodeName = strOf(rec['episodeName'])
    p.episodeIndex = numOf(rec['episodeIndex'], 0)
    p.poster = strOf(rec['poster'])
    p.mediaJson = strOf(rec['mediaJson'])
    p.startMs = numOf(rec['startMs'], 0)
    p.savedFid = strOf(rec['savedFid'])
    p.driveFid = strOf(rec['driveFid'])
    p.sharePwdId = strOf(rec['sharePwdId'])
    p.sharePasscode = strOf(rec['sharePasscode'])
    p.shareTitle = strOf(rec['shareTitle'])
    p.shareEpisodes = episodesOf(rec['shareEpisodes'])
    p.drivePdirFid = strOf(rec['drivePdirFid'])
    p.driveEpisodes = episodesOf(rec['driveEpisodes'])
    p.ownerTag = strOf(rec['ownerTag'])
    p.cctvUrl = strOf(rec['cctvUrl'])
    p.channelId = strOf(rec['channelId'])
    p.lineIndex = numOf(rec['lineIndex'], 0)
    p.joinedFromPeer = boolOf(rec['joinedFromPeer'], false)
    if (p.url.length === 0 && p.cctvUrl.length === 0) {
      return null
    }
    return p
  } catch (e) {
    return null
  }
}

/** 从路由参数读取载荷 */
export function payloadFromParams(params: Object): PlayPayload | null {
  if (params === null || params === undefined || typeof params !== 'object') {
    return null
  }
  const obj = params as Record<string, Object>
  const raw = obj['payload']
  if (typeof raw !== 'string') {
    return null
  }
  return decodePlayPayload(raw as string)
}

/** 跳转播放页：统一走这里，路由参数固定为一个 payload JSON 字符串 */
export async function pushPlayer(ui: UIContext, payload: PlayPayload): Promise<boolean> {
  const params: Record<string, Object> = {}
  params['payload'] = encodePlayPayload(payload)
  return Navigator.push(ui, 'pages/PlayerPage', params)
}
