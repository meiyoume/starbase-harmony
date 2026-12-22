import {
  QUARK_SAVED_DIR, QUARK_TEMP_DIR, findTargetWithFallback, historyKeyOf, isCctvPageUrl,
  isSameQuarkAccount, liveChannelById, parseQuarkShare, pickTrack, shareLinkOf, sortedVideoNames,
  syncMediaFromJson, syncMediaToJson, wantsOriginal, type LiveChannel, type QuarkEntry,
  type QuarkShareEntry, type SyncMedia,
} from 'starbase-core'
import { hilog } from '@kit.PerformanceAnalysisKit'
import {
  decodePlayPayload, emptyPlayPayload, pushPlayer, type EpisodeOption, type PlayPayload,
} from '../platform/PlayRoute'
import { appLive } from './LiveStore'
import { appQuarkAuth } from './QuarkAuthStore'
import { appSettings } from './SettingsStore'
import { appSync } from './SyncStore'
import { appHistory, type HistoryRow } from './HistoryStore'
import { appQuarkDrive } from './QuarkDriveStore'

const DOMAIN = 0x000B
const TAG = 'StarbasePlayback'

export interface ShareVideoLoad {
  readonly entries: QuarkShareEntry[]
  readonly episodes: EpisodeOption[]
}

/** 拉取分享目录视频；根目录只有一层文件夹时自动下钻（最多 2 层） */
export async function loadShareVideos(pwdId: string, passcode: string): Promise<ShareVideoLoad> {
  const client = appQuarkAuth().getClient()
  const passArg: string | null = passcode.length > 0 ? passcode : null
  let entries = await client.listShare(pwdId, passArg, '0', 1)
  let depth = 0
  while (episodesFromShare(entries).length === 0 && depth < 2) {
    let only: QuarkShareEntry | null = null
    let folders = 0
    for (const e of entries) {
      if (e.isDir) {
        folders++
        only = e
      }
    }
    if (folders !== 1 || only === null) {
      break
    }
    depth++
    entries = await client.listShare(pwdId, passArg, only.fid, 1)
  }
  const out: ShareVideoLoad = { entries: entries, episodes: episodesFromShare(entries) }
  return out
}

/** 分享目录里的视频 → 选集条目（自然排序） */
export function episodesFromShare(entries: readonly QuarkShareEntry[]): EpisodeOption[] {
  const out: EpisodeOption[] = []
  for (const e of sortedVideoNames(entries)) {
    const ep: EpisodeOption = {
      fid: e.fid, fileName: e.fileName, shareFidToken: e.shareFidToken, pdirFid: e.pdirFid,
    }
    out.push(ep)
  }
  return out
}

/** 网盘目录里的视频 → 选集条目（自然排序） */
export function episodesFromDrive(entries: readonly QuarkEntry[]): EpisodeOption[] {
  const out: EpisodeOption[] = []
  for (const e of sortedVideoNames(entries)) {
    const ep: EpisodeOption = { fid: e.fid, fileName: e.fileName }
    out.push(ep)
  }
  return out
}

function shareUrlOf(pwdId: string): string {
  return shareLinkOf(pwdId)
}

/** 一起看媒体描述符 → 存储文本；null → 空串 */
export function mediaJsonOf(media: SyncMedia | null): string {
  return media === null ? '' : JSON.stringify(syncMediaToJson(media))
}

/** 存储文本 → 媒体描述符 */
export function mediaFromJson(json: string): SyncMedia | null {
  if (json.length === 0) {
    return null
  }
  try {
    const o = JSON.parse(json) as Record<string, Object>
    return syncMediaFromJson(o)
  } catch (e) {
    return null
  }
}

/** 我的网盘文件播放时构造同步媒体：一起看已绑定时自动临时分享 + ownerTag；失败降级为 quark_drive */
async function driveSyncMedia(
  fid: string, pdirFid: string, title: string, episodeName: string, episodeIndex: number,
): Promise<SyncMedia | null> {
  const auth = appQuarkAuth()
  const ownerTag = auth.ownerTag()
  const sync = appSync()
  if (!sync.state.bound && sync.state.connection === 'disconnected') {
    return null
  }
  try {
    const share = await auth.getClient().createShare([fid], title)
    const media: SyncMedia = {
      kind: 'quark_share', shareUrl: share.shareUrl, passcode: share.passcode ?? '', title: title,
      episodeName: episodeName, sourceShareFid: '', episodeIndex: episodeIndex, pdirFid: '',
      driveFid: fid, drivePdirFid: pdirFid, ownerTag: ownerTag,
    }
    return media
  } catch (e) {
    const err = (e as Error).message
    hilog.warn(DOMAIN, TAG, 'auto temp share failed: %{public}s', err)
    const media: SyncMedia = {
      kind: 'quark_drive', driveFid: fid, drivePdirFid: pdirFid, title: title, episodeName: episodeName,
      episodeIndex: episodeIndex, ownerTag: ownerTag, shareError: err,
    }
    return media
  }
}

function liveSyncMedia(channel: LiveChannel): SyncMedia {
  return { kind: 'live_channel', channelId: channel.id, channelName: channel.name }
}

export interface PreparedPayload {
  readonly payload: PlayPayload | null
  readonly error: string
}

function failed(error: string): PreparedPayload {
  return { payload: null, error: error }
}

/** 准备分享第 index 集的播放载荷：单集温和转存到 /星幕临时影院 → 解析直链 */
export async function buildShareEntryPayload(
  pwdId: string, passcode: string, title: string,
  episodes: readonly EpisodeOption[], index: number, poster: string,
): Promise<PreparedPayload> {
  if (index < 0 || index >= episodes.length) {
    return failed('没有可播放的集数')
  }
  const ep = episodes[index]
  const auth = appQuarkAuth()
  try {
    const client = auth.getClient()
    const tempDir = await client.ensureDir(QUARK_TEMP_DIR)
    const savedFid = await client.transferOne(
      pwdId, passcode.length > 0 ? passcode : null, ep.fid, tempDir,
      ep.shareFidToken ?? '', ep.pdirFid || '0',
    )
    if (savedFid.length === 0) {
      return failed('转存失败：没有拿到新文件 fid')
    }
    appQuarkDrive().rememberTempFid(savedFid)
    const pref = appSettings().playerTrackPref
    const opts = await client.resolvePlayOptions(savedFid, wantsOriginal(pref))
    const track = pickTrack(pref, opts)
    if (track === null) {
      return failed('这条视频没有可用清晰度')
    }
    const ownerTag = auth.ownerTag()
    const media: SyncMedia = {
      kind: 'quark_share', shareUrl: shareUrlOf(pwdId), passcode: passcode, title: title,
      episodeName: ep.fileName, sourceShareFid: ep.fid, episodeIndex: index, pdirFid: ep.pdirFid ?? '',
      driveFid: '', drivePdirFid: '', ownerTag: ownerTag,
    }
    const payload = emptyPlayPayload()
    payload.url = track.url
    payload.headers = auth.playbackHeaders()
    payload.title = title
    payload.episodeName = ep.fileName
    payload.episodeIndex = index
    payload.poster = poster
    payload.historyKey = historyKeyOf(savedFid, pwdId)
    payload.savedFid = savedFid
    payload.sharePwdId = pwdId
    payload.sharePasscode = passcode
    payload.shareTitle = title
    const eps: EpisodeOption[] = []
    for (const e of episodes) {
      eps.push(e)
    }
    payload.shareEpisodes = eps
    payload.ownerTag = ownerTag
    payload.mediaJson = mediaJsonOf(media)
    return { payload: payload, error: '' }
  } catch (e) {
    const msg = (e as Error).message
    hilog.warn(DOMAIN, TAG, 'buildShareEntryPayload failed: %{public}s', msg)
    return failed(msg)
  }
}

/** 播放分享里的第 index 集：单集温和转存到 /星幕临时影院 → 解析直链 → 进入播放页 */
export async function playShareEntry(
  ui: UIContext, pwdId: string, passcode: string, title: string,
  episodes: readonly EpisodeOption[], index: number, poster: string, joinedFromPeer: boolean = false,
): Promise<string> {
  const prepared = await buildShareEntryPayload(pwdId, passcode, title, episodes, index, poster)
  if (prepared.payload === null) {
    return prepared.error
  }
  prepared.payload.joinedFromPeer = joinedFromPeer
  const ok = await pushPlayer(ui, prepared.payload)
  return ok ? '' : '打开播放页失败'
}

/** 准备我的网盘视频播放载荷（同目录带选集；一起看绑定时自动临时分享上报） */
export async function buildDriveEntryPayload(
  entry: QuarkEntry, allEntries: readonly QuarkEntry[],
  title: string, pdirFid: string, poster: string,
): Promise<PreparedPayload> {
  const auth = appQuarkAuth()
  try {
    const client = auth.getClient()
    const pref = appSettings().playerTrackPref
    const opts = await client.resolvePlayOptions(entry.fid, wantsOriginal(pref))
    const track = pickTrack(pref, opts)
    if (track === null) {
      return failed('这条视频没有可用清晰度')
    }
    const episodes = episodesFromDrive(allEntries)
    let index = 0
    for (let i = 0; i < episodes.length; i++) {
      if (episodes[i].fid === entry.fid) {
        index = i
        break
      }
    }
    const media = await driveSyncMedia(entry.fid, pdirFid, title, entry.fileName, index)
    const payload = emptyPlayPayload()
    payload.url = track.url
    payload.headers = auth.playbackHeaders()
    payload.title = title
    payload.episodeName = entry.fileName
    payload.episodeIndex = index
    payload.poster = poster
    payload.historyKey = historyKeyOf(entry.fid, '')
    payload.driveFid = entry.fid
    payload.drivePdirFid = pdirFid
    payload.driveEpisodes = episodes
    payload.ownerTag = auth.ownerTag()
    payload.mediaJson = mediaJsonOf(media)
    return { payload: payload, error: '' }
  } catch (e) {
    const msg = (e as Error).message
    hilog.warn(DOMAIN, TAG, 'buildDriveEntryPayload failed: %{public}s', msg)
    return failed(msg)
  }
}

/** 直接播放我的网盘里的一个视频（同目录带选集） */
export async function playDriveEntry(
  ui: UIContext, entry: QuarkEntry, allEntries: readonly QuarkEntry[],
  title: string, pdirFid: string, poster: string,
): Promise<string> {
  const prepared = await buildDriveEntryPayload(entry, allEntries, title, pdirFid, poster)
  if (prepared.payload === null) {
    return prepared.error
  }
  const ok = await pushPlayer(ui, prepared.payload)
  return ok ? '' : '打开播放页失败'
}

export async function buildDriveEpisodePayload(base: PlayPayload, index: number): Promise<PreparedPayload> {
  if (index < 0 || index >= base.driveEpisodes.length) {
    return failed('没有可播放的集数')
  }
  const eps = base.driveEpisodes
  const entries: QuarkEntry[] = []
  for (const e of eps) {
    const q: QuarkEntry = {
      fid: e.fid, pdirFid: base.drivePdirFid, fileName: e.fileName, isDir: false,
      size: 0, updatedAt: 0, tags: [],
    }
    entries.push(q)
  }
  return buildDriveEntryPayload(entries[index], entries, base.title, base.drivePdirFid, base.poster)
}

/** 按 fid 直接播放网盘文件（同账号 ownerTag 直连 / 历史续播用；不转存） */
export async function playDriveFid(
  ui: UIContext, fid: string, title: string, episodeName: string, episodeIndex: number,
  pdirFid: string, episodes: readonly EpisodeOption[], poster: string, sharePwdId: string = '',
  sharePasscode: string = '', joinedFromPeer: boolean = false,
): Promise<string> {
  const auth = appQuarkAuth()
  try {
    const client = auth.getClient()
    const pref = appSettings().playerTrackPref
    const opts = await client.resolvePlayOptions(fid, wantsOriginal(pref))
    const track = pickTrack(pref, opts)
    if (track === null) {
      return '这条视频没有可用清晰度'
    }
    const media = await driveSyncMedia(fid, pdirFid, title, episodeName, episodeIndex)
    const payload = emptyPlayPayload()
    payload.url = track.url
    payload.headers = auth.playbackHeaders()
    payload.title = title
    payload.episodeName = episodeName
    payload.episodeIndex = episodeIndex
    payload.poster = poster
    payload.historyKey = historyKeyOf(fid, sharePwdId)
    payload.driveFid = fid
    payload.drivePdirFid = pdirFid
    const eps: EpisodeOption[] = []
    for (const e of episodes) {
      eps.push(e)
    }
    payload.driveEpisodes = eps
    payload.sharePwdId = sharePwdId
    payload.sharePasscode = sharePasscode
    if (sharePwdId.length > 0) {
      payload.shareEpisodes = eps
    }
    payload.ownerTag = auth.ownerTag()
    payload.mediaJson = mediaJsonOf(media)
    payload.joinedFromPeer = joinedFromPeer
    const ok = await pushPlayer(ui, payload)
    return ok ? '' : '打开播放页失败'
  } catch (e) {
    const msg = (e as Error).message
    hilog.warn(DOMAIN, TAG, 'playDriveFid failed: %{public}s', msg)
    return msg
  }
}

/** 直播频道 → 播放页载荷（央视页 fill cctvUrl，由播放页走 ArkWeb 隔离播放器，绝不给 AVPlayer） */
export function buildLivePayload(channel: LiveChannel, lineIndex: number = 0, joinedFromPeer: boolean = false): PlayPayload {
  const p = emptyPlayPayload()
  const idx = lineIndex >= 0 && lineIndex < channel.lines.length ? lineIndex : 0
  const line = channel.lines.length > 0 ? channel.lines[idx] : null
  p.title = channel.name
  p.episodeName = channel.group
  p.live = true
  p.historyKey = `live:${channel.id}`
  p.channelId = channel.id
  p.lineIndex = idx
  if (line !== null) {
    p.url = line.url
    p.headers = line.headers
    if (isCctvPageUrl(line.url)) {
      p.cctvUrl = line.url
    }
  }
  if (appSync().state.bound || appSync().state.connection !== 'disconnected') {
    p.mediaJson = mediaJsonOf(liveSyncMedia(channel))
  }
  p.joinedFromPeer = joinedFromPeer
  return p
}

export async function playLiveChannel(ui: UIContext, channel: LiveChannel, lineIndex: number = 0, joinedFromPeer: boolean = false): Promise<string> {
  const ok = await pushPlayer(ui, buildLivePayload(channel, lineIndex, joinedFromPeer))
  return ok ? '' : '打开播放页失败'
}

/** 从一起看媒体描述符打开对应播放页（自动拉片；joinedFromPeer 默认 true，绝不回声） */
export async function openMediaFromSync(
  ui: UIContext, media: SyncMedia, joinedFromPeer: boolean = true,
): Promise<string> {
  const auth = appQuarkAuth()
  if (media.kind === 'live_channel') {
    const ch = liveChannelById(appLive().catalog, media.channelId)
    if (ch === null) {
      return '找不到对方正在看的直播频道'
    }
    return playLiveChannel(ui, ch, 0, joinedFromPeer)
  }
  if (media.kind === 'cms_vod') {
    return '鸿蒙版暂未接入 CMS 点播源'
  }
  if (media.kind === 'quark_drive') {
    const mine = auth.ownerTag()
    if (!isSameQuarkAccount(mine, media.ownerTag)) {
      return '对方在播放自己的网盘文件，仅同账号可直接观看'
    }
    let episodes: EpisodeOption[] = []
    if (media.drivePdirFid.length > 0) {
      try {
        const entries = await auth.getClient().listDir(media.drivePdirFid, 1, 100)
        episodes = episodesFromDrive(entries)
      } catch (e) {
        episodes = []
      }
    }
    return playDriveFid(ui, media.driveFid, media.title, media.episodeName, media.episodeIndex, media.drivePdirFid, episodes, '', '', '', joinedFromPeer)
  }
  // quark_share：用 core 解析，防止 ?pwd= 等查询参数污染 pwdId
  const parsed = parseQuarkShare(media.shareUrl)
  const pwdId = parsed === null ? '' : parsed.pwdId
  if (pwdId.length < 4) {
    return '分享链接无法识别'
  }
  const urlPass = parsed === null || parsed.passcode === null ? '' : parsed.passcode
  const passcode = media.passcode.length > 0 ? media.passcode : urlPass
  try {
    const loaded = await loadShareVideos(pwdId, passcode)
    const episodes = loaded.episodes
    const target = findTargetWithFallback(episodes, {
      fid: media.sourceShareFid, episodeName: media.episodeName, episodeIndex: media.episodeIndex,
    })
    let index = media.episodeIndex
    if (target !== null) {
      for (let i = 0; i < episodes.length; i++) {
        if (episodes[i].fid === target.fid) {
          index = i
          break
        }
      }
    }
    if (index < 0) {
      index = 0
    }
    const mine = auth.ownerTag()
    // 旧版记录兼容：同账号且带过 driveFid 的分享记录仍可直连
    if (isSameQuarkAccount(mine, media.ownerTag) && media.driveFid.length > 0) {
      return playDriveFid(ui, media.driveFid, media.title, media.episodeName, index, media.drivePdirFid, episodes, '', pwdId, passcode, joinedFromPeer)
    }
    if (episodes.length === 0) {
      return '这条分享里没有可播放的视频'
    }
    return playShareEntry(ui, pwdId, passcode, media.title, episodes, index, '', joinedFromPeer)
  } catch (e) {
    return (e as Error).message
  }
}

/** 按 savedFid || driveFid 刷新夸克最新直链与请求头；失败返回错误文本 */
async function refreshQuarkPayload(payload: PlayPayload): Promise<string> {
  const auth = appQuarkAuth()
  const pref = appSettings().playerTrackPref
  const candidates: string[] = []
  if (payload.savedFid.length > 0) {
    candidates.push(payload.savedFid)
  }
  if (payload.driveFid.length > 0 && payload.driveFid !== payload.savedFid) {
    candidates.push(payload.driveFid)
  }
  if (candidates.length === 0) {
    return '缺少可刷新的夸克文件信息'
  }
  let err = ''
  for (const fid of candidates) {
    try {
      const opts = await auth.getClient().resolvePlayOptions(fid, wantsOriginal(pref))
      const track = pickTrack(pref, opts)
      if (track === null) {
        err = '这条视频没有可用清晰度'
        continue
      }
      payload.url = track.url
      payload.headers = auth.playbackHeaders()
      return ''
    } catch (e) {
      err = (e as Error).message
    }
  }
  return err.length > 0 ? err : '这条视频没有可用清晰度'
}

/** 历史分享记录续播：临时文件失效后重新拉动分享目录并单集转存 */
async function resumeSharePayload(ui: UIContext, payload: PlayPayload, startMs: number): Promise<string> {
  let episodes: EpisodeOption[] = []
  try {
    const loaded = await loadShareVideos(payload.sharePwdId, payload.sharePasscode)
    episodes = loaded.episodes
  } catch (e) {
    episodes = []
  }
  if (episodes.length === 0) {
    episodes = payload.shareEpisodes
  }
  if (episodes.length === 0) {
    return '这条分享里没有可播放的视频'
  }
  let idx = payload.episodeIndex >= 0 && payload.episodeIndex < episodes.length ? payload.episodeIndex : 0
  if (payload.episodeName.length > 0) {
    for (let i = 0; i < episodes.length; i++) {
      if (episodes[i].fileName === payload.episodeName) {
        idx = i
        break
      }
    }
  }
  const title = payload.shareTitle.length > 0 ? payload.shareTitle : payload.title
  const prepared = await buildShareEntryPayload(
    payload.sharePwdId, payload.sharePasscode, title, episodes, idx, payload.poster,
  )
  if (prepared.payload === null) {
    return prepared.error
  }
  prepared.payload.startMs = startMs
  prepared.payload.joinedFromPeer = false
  const ok = await pushPlayer(ui, prepared.payload)
  return ok ? '' : '打开播放页失败'
}

async function resumeQuarkHistory(ui: UIContext, payload: PlayPayload, startMs: number): Promise<string> {
  const refreshErr = await refreshQuarkPayload(payload)
  if (refreshErr.length === 0) {
    payload.startMs = startMs
    payload.joinedFromPeer = false
    const ok = await pushPlayer(ui, payload)
    return ok ? '' : '打开播放页失败'
  }
  if (payload.sharePwdId.length > 0) {
    return resumeSharePayload(ui, payload, startMs)
  }
  return refreshErr
}

/** 点击观看记录恢复播放：夸克记录先刷新直链，失效分享自动重新转存 */
export async function resumeHistoryRow(ui: UIContext, row: HistoryRow, startMs: number = -1): Promise<string> {
  const from = startMs >= 0 ? startMs : row.positionMs
  const startAt = from > 0 ? from : 0
  if (row.payloadJson.length > 0) {
    const payload = decodePlayPayload(row.payloadJson)
    if (payload !== null) {
      const quark = !payload.live && payload.cctvUrl.length === 0 &&
        (payload.savedFid.length > 0 || payload.driveFid.length > 0 || payload.sharePwdId.length > 0)
      if (quark) {
        return resumeQuarkHistory(ui, payload, startAt)
      }
      payload.startMs = startAt
      payload.joinedFromPeer = false
      const ok = await pushPlayer(ui, payload)
      return ok ? '' : '打开播放页失败'
    }
  }
  const media = mediaFromJson(row.mediaJson)
  if (media !== null) {
    return openMediaFromSync(ui, media, false)
  }
  return '这条记录缺少可恢复的播放信息'
}

/** 搜索/弹层资源存到「星幕收藏夹」 */
export async function saveShareToDrive(pwdId: string, passcode: string, entries: readonly QuarkShareEntry[]): Promise<string> {
  if (entries.length === 0) {
    return '没有可保存的内容'
  }
  try {
    const client = appQuarkAuth().getClient()
    const dir = await client.ensureDir(QUARK_SAVED_DIR)
    const n = await client.transferBatch(pwdId, passcode.length > 0 ? passcode : null, entries, dir, '0')
    return `已保存 ${n} 项到「${QUARK_SAVED_DIR}」`
  } catch (e) {
    return (e as Error).message
  }
}
