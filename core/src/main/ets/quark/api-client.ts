/**
 * 夸克网盘 API 契约（对齐安卓 QuarkApiClient.kt）。
 * 本层只负责两件事：① 产出"发什么请求"（URL / 方法 / 头 / 体）；② 解析"回了什么"。
 * 真正收发由注入的 QuarkTransport 承担 —— 核心层零 Kit、零 HTTP 依赖，单测用内存假传输即可全链路验证。
 */
import { QuarkAntiBanGuard, QuarkBlockedException } from './anti-ban-guard'

/** 统一从本模块取用异常类型，避免调用方分别从两个文件导入 */
export { QuarkBlockedException } from './anti-ban-guard'
import { classifyQuarkRisk, isSizeLimit } from './risk'
import { describeErrorBody, humanizeError, redactText } from './error-body'
import {
  arrOf, entryFromJson, numOf, objOf, parseQuarkTime, shareEntryFromJson, strOf, type QuarkAccount,
  type QuarkCredential, type QuarkEntry, type QuarkPlayOptions, type QuarkPlayTrack, type QuarkShareEntry,
  QUARK_REFERER,
} from './models'

export const QUARK_OFFICIAL_DRIVE = 'https://drive-pc.quark.cn'
export const QUARK_OFFICIAL_WEB = 'https://pan.quark.cn'
/** 分享 API 基（与盘域同后端，链路更快，少一次 DNS/TLS） */
export const QUARK_OFFICIAL_SHARE = 'https://drive-pc.quark.cn'
/** `uc_param_str=` 是空值但必须出现，少了网关会当非法客户端打回 */
export const QUARK_COMMON_PARAMS = 'pr=ucpro&fr=pc&uc_param_str='
/** 夸克官方 PC 客户端 UA：签发直链与拉流必须成对使用同一个 UA，否则 CDN 判签名不匹配 403 */
export const QUARK_PC_CLIENT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/2.5.20 ' +
  'Chrome/100.0.4896.160 Electron/18.3.5.4-b478491100 Safari/537.36 Channel/pckk_other_ch'
export const QUARK_TEMP_DIR = '星幕临时影院'
export const QUARK_SAVED_DIR = '星幕收藏夹'
/** 分享 stoken 缓存有效期（原 30 分钟在连看两集后恰好过期导致换集失败） */
export const QUARK_STOKEN_TTL_MS = 15 * 60 * 1000

/** 一次 HTTP 请求的描述 */
export interface QuarkRequest {
  readonly url: string
  readonly method: 'GET' | 'POST'
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
}

/** 一次 HTTP 响应（已读完 body） */
export interface QuarkResponse {
  readonly status: number
  readonly body: string
  /** 响应里全部 Set-Cookie 头的原值 */
  readonly setCookies: readonly string[]
}

/** 平台传输层：只负责把请求发出去并把响应带回来 */
export interface QuarkTransport {
  send(req: QuarkRequest): Promise<QuarkResponse>
}

/** 未登录 / Cookie 失效 */
export class QuarkAuthException extends Error {
  constructor(message: string = '登录已失效，请重新登录夸克网盘') {
    super(message)
    this.name = 'QuarkAuthException'
  }
}

/** 网络层失败 */
export class QuarkNetworkException extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'QuarkNetworkException'
  }
}

/** 业务层失败 */
export class QuarkApiException extends Error {
  readonly detail: string
  constructor(message: string, detail: string = '') {
    super(message)
    this.name = 'QuarkApiException'
    this.detail = detail
  }
}

/** 这条分享本身不可用（失效 / 提取码错 / 受限）—— 换一条即可继续，不计入熔断 */
export class QuarkShareUnusableException extends Error {
  readonly detail: string
  constructor(message: string, detail: string = '') {
    super(message)
    this.name = 'QuarkShareUnusableException'
    this.detail = detail
  }
}

/** URL 查询参数编码：空格用 %20（不是 form 语义的 +） */
export function encodeQueryParam(s: string): string {
  return encodeURIComponent(s).replace(/[+'()]/g, (c: string): string => {
    const hex: Record<string, string> = { '+': '%20', "'": '%27', '(': '%28', ')': '%29' }
    return hex[c] ?? c
  })
}

/** 网盘接口的列表类请求地址 */
export function buildListDirUrl(driveBase: string, pdirFid: string, page: number, size: number, sort: string): string {
  return (
    `${driveBase}/1/clouddrive/file/sort?${QUARK_COMMON_PARAMS}` +
    `&pdir_fid=${encodeQueryParam(pdirFid)}&_page=${page}&_size=${size}` +
    `&_fetch_total=1&_fetch_sub_dirs=0&_sort=${encodeQueryParam(sort)}`
  )
}

export function buildSearchFilesUrl(driveBase: string, keyword: string, page: number, size: number): string {
  return (
    `${driveBase}/1/clouddrive/file/search?${QUARK_COMMON_PARAMS}` +
    `&q=${encodeQueryParam(keyword.trim())}&_page=${page}&_size=${size}` +
    `&_sort=${encodeQueryParam('file_type:asc,updated_at:desc')}`
  )
}

export function buildShareDetailUrl(shareBase: string, pwdId: string, stoken: string, pdirFid: string, page: number): string {
  return (
    `${shareBase}/1/clouddrive/share/sharepage/detail?${QUARK_COMMON_PARAMS}` +
    `&pwd_id=${encodeQueryParam(pwdId)}&stoken=${encodeQueryParam(stoken)}&pdir_fid=${encodeQueryParam(pdirFid)}` +
    `&force=0&_page=${Math.max(1, page)}&_size=100&_fetch_total=1` +
    `&_sort=${encodeQueryParam('file_type:asc,file_name:asc')}`
  )
}

export function buildTaskUrl(driveBase: string, taskId: string, retryIndex: number): string {
  return `${driveBase}/1/clouddrive/task?${QUARK_COMMON_PARAMS}&task_id=${encodeQueryParam(taskId)}&retry_index=${retryIndex}`
}

/** 转码播放请求体（真实请求体就这三个字段） */
export function buildPlayBody(fid: string): string {
  return JSON.stringify({ fid, resolutions: 'normal,low,high,super,2k,4k', supports: 'fmp4,m3u8' })
}

/** 原画直链请求体：字段是 fids 数组，不是单个 fid */
export function buildDownloadBody(fid: string): string {
  return JSON.stringify({ fids: [fid] })
}

/** 转存请求体 */
export function buildSaveBody(
  pwdId: string, stoken: string, fids: readonly string[], fidTokens: readonly string[], toPdirFid: string, parentPdirFid: string,
): string {
  return JSON.stringify({
    pwd_id: pwdId,
    stoken,
    fid_list: fids.slice(),
    fid_token_list: fidTokens.slice(),
    to_pdir_fid: toPdirFid,
    pdir_fid: parentPdirFid.length > 0 ? parentPdirFid : '0',
    scene: 'link',
  })
}

/** 删除请求体：action_type + filelist（放 fid）+ 必填的空 exclude_fids */
export function buildDeleteBody(fid: string): string {
  return JSON.stringify({ action_type: 2, filelist: [fid], exclude_fids: [] })
}

/** 新建目录请求体 */
export function buildMkdirBody(dirName: string): string {
  return JSON.stringify({ pdir_fid: '0', file_name: dirName, dir_path: '', dir_path_fid: '', dir_init_lock: false })
}

/** 发起分享请求体（url_type=1 免提取码，expired_type=2 短期自动过期） */
export function buildShareCreateBody(fids: readonly string[], title: string): string {
  return JSON.stringify({ fid_list: fids.slice(), title, url_type: 1, expired_type: 2 })
}

export function buildSharePasswordBody(shareId: string): string {
  return JSON.stringify({ share_id: shareId })
}

/** `member_type` 文本 → 展示用会员名 */
export function vipLabelOf(raw: string): string {
  const m = raw.toUpperCase()
  if (m.indexOf('SVIP') >= 0 || m.indexOf('SUPER') >= 0) {
    return '超级会员'
  }
  if (m.indexOf('VIP') >= 0) {
    return '会员'
  }
  return ''
}

/** `file/sort` 的响应是否证明"这个会话真的能列目录" */
export function looksLikeValidListing(o: Record<string, unknown> | null): boolean {
  if (o === null) {
    return false
  }
  const code = numOf(o['code'])
  const status = numOf(o['status'])
  const okCode = code === 0 || status === 200 || status === 0
  const data = objOf(o['data'])
  return okCode && data !== null && Array.isArray(data['list'])
}

/** 服务端清晰度代码 → 中文展示名 */
export function qualityLabel(raw: string): string {
  const r = raw.trim().toLowerCase()
  if (r === '4k') {
    return '4K'
  }
  if (r === '2k') {
    return '2K'
  }
  if (r === 'super') {
    return '超清'
  }
  if (r === 'high') {
    return '高清'
  }
  if (r === 'low' || r === 'normal') {
    return '流畅'
  }
  return raw.trim()
}

/** 清晰度排序权重：原画 > 超清 > 高清 > 流畅 */
export function trackWeight(name: string): number {
  const n = name.toUpperCase()
  if (n.indexOf('原画') >= 0 || n.indexOf('ORIGINAL') >= 0 || n.indexOf('4K') >= 0) {
    return 400
  }
  if (n.indexOf('2K') >= 0) {
    return 350
  }
  if (n.indexOf('超清') >= 0 || n.indexOf('SUPER') >= 0 || n.indexOf('1080') >= 0) {
    return 300
  }
  if (n.indexOf('高清') >= 0 || n.indexOf('HIGH') >= 0 || n.indexOf('720') >= 0) {
    return 200
  }
  if (n.indexOf('流畅') >= 0 || n.indexOf('LOW') >= 0 || n.indexOf('480') >= 0) {
    return 100
  }
  return 50
}

/**
 * 从转存任务 status==2 的 data 里取出新文件的 fid。
 * 优先级：save_as_top_fids[0] → first_video.fid → save_as.fid → select_top_fids[0] → 顶层 → save_as 数组。
 * 任何候选只要等于源分享 fid 就拒收（拿它去播放必然 404）。
 */
export function extractSavedFid(data: Record<string, unknown> | null, sourceShareFid: string = ''): string {
  if (data === null) {
    return ''
  }
  const source = sourceShareFid.trim()
  const take = (v: string): string => {
    const t = v.trim()
    return t.length > 0 && t !== source ? t : ''
  }
  const firstOf = (arr: unknown): string => {
    const list = arrOf(arr)
    for (const item of list) {
      const got = take(strOf(item))
      if (got.length > 0) {
        return got
      }
    }
    return ''
  }
  const saveAs = objOf(data['save_as'])
  if (saveAs !== null) {
    const top = firstOf(saveAs['save_as_top_fids'])
    if (top.length > 0) {
      return top
    }
    const fv = objOf(saveAs['first_video'])
    if (fv !== null) {
      const got = take(strOf(fv['fid']).length > 0 ? strOf(fv['fid']) : strOf(fv['file_id']))
      if (got.length > 0) {
        return got
      }
    }
    const flat = take(strOf(saveAs['fid']))
    if (flat.length > 0) {
      return flat
    }
    const sel = firstOf(saveAs['save_as_select_top_fids'])
    if (sel.length > 0) {
      return sel
    }
  }
  const top2 = firstOf(data['save_as_top_fids'])
  if (top2.length > 0) {
    return top2
  }
  const sel2 = firstOf(data['save_as_select_top_fids'])
  if (sel2.length > 0) {
    return sel2
  }
  const saveArr = arrOf(data['save_as'])
  if (saveArr.length > 0) {
    const o = objOf(saveArr[0])
    if (o !== null) {
      const got = take(strOf(o['fid']).length > 0 ? strOf(o['fid']) : strOf(o['file_id']))
      if (got.length > 0) {
        return got
      }
    }
  }
  return take(strOf(data['fid']))
}

/** 从分享任务的返回里取 share_id */
export function extractShareId(d: Record<string, unknown> | null): string {
  if (d === null) {
    return ''
  }
  const direct = strOf(d['share_id']).trim()
  if (direct.length > 0) {
    return direct
  }
  const share = objOf(d['share'])
  if (share !== null) {
    const sid = strOf(share['share_id']).trim()
    if (sid.length > 0) {
      return sid
    }
  }
  const saveAs = objOf(d['save_as'])
  return saveAs === null ? '' : strOf(saveAs['share_id']).trim()
}

/** 从返回里取 pwd_id（直接给或藏在 share_url 里） */
export function extractPwdId(d: Record<string, unknown> | null): string {
  if (d === null) {
    return ''
  }
  const direct = strOf(d['pwd_id']).trim()
  if (direct.length > 0) {
    return direct
  }
  return strictPwdIdOfShareUrl(strOf(d['share_url']).trim())
}

function strictPwdIdOfShareUrl(url: string): string {
  const m = /pan\.quark\.cn\/s\/([A-Za-z0-9_-]{4,})/i.exec(url)
  return m !== null && m[1] !== undefined ? m[1] : ''
}

/**
 * 把 Set-Cookie 吸收进现有 Cookie：同名覆盖、新键追加；空值也照收（服务端用 name=; Max-Age=0 表达删除）。
 * 返回 (新 Cookie 串, 是否有变更)。
 */
export function mergeSetCookies(currentCookie: string, setCookies: readonly string[]): { cookie: string; changed: boolean } {
  if (setCookies.length === 0) {
    return { cookie: currentCookie, changed: false }
  }
  const jar = new Map<string, string>()
  const order: string[] = []
  const parts = currentCookie.split(';')
  for (const part of parts) {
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
      order.push(name)
    }
    jar.set(name, piece.substring(eq + 1).trim())
  }
  let changed = false
  for (const raw of setCookies) {
    if (raw.trim().length === 0) {
      continue
    }
    const first = raw.substring(0, raw.indexOf(';') >= 0 ? raw.indexOf(';') : raw.length).trim()
    const eq = first.indexOf('=')
    if (eq <= 0) {
      continue
    }
    const name = first.substring(0, eq).trim()
    if (name.length === 0) {
      continue
    }
    const value = first.substring(eq + 1).trim()
    if (!jar.has(name)) {
      order.push(name)
    }
    if (jar.get(name) !== value) {
      jar.set(name, value)
      changed = true
    }
  }
  if (!changed) {
    return { cookie: currentCookie, changed: false }
  }
  const out: string[] = []
  for (const name of order) {
    out.push(`${name}=${jar.get(name) ?? ''}`)
  }
  return { cookie: out.join('; '), changed: true }
}

/** Cookie 里是否已具备会话键 */
export function cookieHasSession(cookie: string): boolean {
  const s = cookie.toLowerCase()
  return s.indexOf('__puus') >= 0 || s.indexOf('__pus') >= 0
}

interface StokenEntry {
  token: string
  at: number
}

export interface QuarkApiDeps {
  readonly guard: QuarkAntiBanGuard
  /** 读取当前凭据；null = 未登录 */
  readonly credentials: () => QuarkCredential | null
  readonly transport: QuarkTransport
  /** Set-Cookie 刷新后回写（null = 只更新内存） */
  readonly onCookieRefreshed?: ((cookie: string) => void) | null
  /** 时钟（默认 Date.now） */
  readonly now?: () => number
  /** 等待（默认由平台注入；null = 不等待） */
  readonly sleep?: ((ms: number) => Promise<void>) | null
  /** 测试用：覆盖 drive / web / share 基址 */
  readonly driveBase?: string
  readonly webBase?: string
  readonly shareBase?: string
}

/**
 * 夸克协议客户端。所有网络调用必须包在 guard.run 里；本类不暴露任何"裸发请求"的方法。
 */
/** 创建分享的结果：shareUrl/passcode 供一起看对端接收，title 为清洗后的标题 */
export interface QuarkCreatedShare {
  readonly shareId: string
  readonly pwdId: string
  readonly shareUrl: string
  readonly passcode: string | null
  readonly title: string
}

export class QuarkApiClient {
  private readonly guard: QuarkAntiBanGuard
  private readonly credentials: () => QuarkCredential | null
  private readonly transport: QuarkTransport
  private readonly onCookieRefreshed: ((cookie: string) => void) | null
  private readonly now: () => number
  private readonly sleep: ((ms: number) => Promise<void>) | null
  private readonly driveBase: string
  private readonly webBase: string
  private readonly shareBase: string
  private liveCookie: string | null = null
  private readonly stokenCache: Map<string, StokenEntry> = new Map()

  constructor(deps: QuarkApiDeps) {
    this.guard = deps.guard
    this.credentials = deps.credentials
    this.transport = deps.transport
    this.onCookieRefreshed = deps.onCookieRefreshed ?? null
    this.now = deps.now ?? ((): number => Date.now())
    this.sleep = deps.sleep ?? null
    this.driveBase = (deps.driveBase ?? QUARK_OFFICIAL_DRIVE).replace(/\/+$/, '')
    this.webBase = (deps.webBase ?? QUARK_OFFICIAL_WEB).replace(/\/+$/, '')
    this.shareBase = (deps.shareBase ?? QUARK_OFFICIAL_SHARE).replace(/\/+$/, '')
  }

  /** 退出登录 / 切换账号：清空内存会话缓存 */
  resetSession(): void {
    this.liveCookie = null
    this.stokenCache.clear()
  }

  /** 主动失效指定分享的 stoken（转存失败重试前刷新） */
  invalidateStoken(pwdId: string, passcode: string | null): void {
    this.stokenCache.delete(stokenKeyOf(pwdId, passcode))
  }

  /* ==================== 账号 ==================== */

  /**
   * 校验 Cookie 并拿账号信息 + 配额（登录成功与否的唯一判据）。
   * 三步逐级放宽：account/info → file/sort 兜底 → 都失败才判死；容量拿不到不阻断。
   */
  async fetchAccountAndQuota(): Promise<QuarkAccount> {
    let nick = ''
    let vipLabel = ''
    let accountInfoStatus = ''
    const accountInfo = await this.tryStep('账号信息', () => this.getJson(`${this.webBase}/account/info?fr=pc&platform=pc`))
    if (accountInfo.ok) {
      const o = accountInfo.value
      accountInfoStatus = describeStatus(o)
      const data = objOf(o['data']) ?? objOf(o['user']) ?? objOf(o['result'])
      if (data !== null) {
        const nested = objOf(data['user'])
        nick = firstNonEmpty(strOf(data['nickname']), strOf(data['nick_name']), strOf(data['nick']), nested === null ? '' : strOf(nested['nickname']))
        vipLabel = vipLabelOf(strOf(data['member_type']))
      }
    } else {
      accountInfoStatus = accountInfo.cancelled ? '' : accountInfo.error
    }

    let listedOk = false
    let listStatus = ''
    if (nick.length === 0) {
      const listing = await this.tryStep('目录兜底', () => this.getJson(buildListDirUrl(this.driveBase, '0', 1, 1, 'file_type:asc,updated_at:desc')))
      if (listing.ok) {
        listStatus = describeStatus(listing.value)
        listedOk = looksLikeValidListing(listing.value)
      } else {
        listStatus = listing.cancelled ? '' : listing.error
      }
    }

    if (nick.length === 0 && !listedOk) {
      let detail = '登录校验失败：'
      detail += accountInfoStatus.length > 0 ? `account/info ${accountInfoStatus}` : 'account/info 无响应'
      if (listStatus.length > 0) {
        detail += ` / file/sort ${listStatus}`
      }
      throw new QuarkApiException(detail)
    }
    if (nick.length === 0) {
      nick = '夸克用户'
    }

    let total = 0
    let used = 0
    const member = await this.tryStep('容量', () =>
      this.getJson(`${this.driveBase}/1/clouddrive/member?${QUARK_COMMON_PARAMS}&fetch_subscribe=true&_ch=home&fetch_identity=true`))
    if (member.ok) {
      const d = objOf(member.value['data'])
      if (d !== null) {
        total = firstLong(d, 'total_capacity')
        used = firstLong(d, 'use_capacity', 'used_capacity')
        if (vipLabel.length === 0) {
          vipLabel = vipLabelOf(strOf(d['member_type']))
        }
      }
    }
    return { nickName: nick, vipLabel, totalBytes: total, usedBytes: used }
  }

  /* ==================== 目录 ==================== */

  /** 拉一页目录（铁律 3：目录缓存） */
  async listDir(
    pdirFid: string = '0', page: number = 1, size: number = 50,
    sort: string = 'file_type:asc,updated_at:desc', forceRefresh: boolean = false,
  ): Promise<QuarkEntry[]> {
    if (!forceRefresh) {
      const hit = this.guard.cacheDirGet<QuarkEntry[]>(pdirFid, sort, page)
      if (hit !== null) {
        return hit
      }
    }
    const out = await this.guard.run(async () => this.listDirUncached(pdirFid, page, size, sort))
    this.guard.cacheDirPut(pdirFid, sort, page, out)
    return out
  }

  private async listDirUncached(pdirFid: string, page: number, size: number, sort: string): Promise<QuarkEntry[]> {
    const o = await this.getJson(buildListDirUrl(this.driveBase, pdirFid, page, size, sort))
    const data = objOf(o['data'])
    if (data === null) {
      throw new QuarkApiException('目录数据为空')
    }
    const out: QuarkEntry[] = []
    for (const raw of arrOf(data['list'])) {
      const it = objOf(raw)
      if (it === null) {
        continue
      }
      const e = entryFromJson(it, pdirFid)
      if (e !== null) {
        out.push(e)
      }
    }
    return out
  }

  /** 搜索文件：只在用户显式点搜索时调用，输入框每打一个字就发请求是最短封号路径 */
  async searchFiles(keyword: string, page: number = 1, size: number = 50): Promise<QuarkEntry[]> {
    if (keyword.trim().length === 0) {
      throw new QuarkApiException('请输入要搜索的文件名')
    }
    return this.guard.run(async () => {
      const o = await this.getJson(buildSearchFilesUrl(this.driveBase, keyword, page, size))
      const data = objOf(o['data'])
      if (data === null) {
        throw new QuarkApiException('搜索结果为空')
      }
      const out: QuarkEntry[] = []
      for (const raw of arrOf(data['list'])) {
        const it = objOf(raw)
        if (it === null) {
          continue
        }
        const e = entryFromJson(it, strOf(it['pdir_fid']))
        if (e !== null) {
          out.push(e)
        }
      }
      return out
    })
  }

  /* ==================== 双轨播放 ==================== */

  /** 解析播放选项，按 fid 缓存 20 分钟；要原画但缓存里没有时必须真去申请 */
  async resolvePlayOptions(fid: string, wantOriginal: boolean = false): Promise<QuarkPlayOptions> {
    const cached = this.guard.cacheLinkGet<QuarkPlayOptions>(fid)
    if (cached !== null && (!wantOriginal || cached.original !== null)) {
      return cached
    }
    if (wantOriginal) {
      return this.fetchOriginalAndMerge(fid)
    }
    return this.guard.run(async () => {
      const opts: QuarkPlayOptions = {
        transcodeTracks: await this.fetchTranscodeTracks(fid),
        original: null,
        originalError: '',
        resolvedAt: this.now(),
      }
      this.guard.cacheLinkPut(fid, opts)
      return opts
    })
  }

  private async fetchOriginalAndMerge(fid: string): Promise<QuarkPlayOptions> {
    const existing = this.guard.cacheLinkGet<QuarkPlayOptions>(fid)
    const tracks = existing !== null ? existing.transcodeTracks : await this.guard.run(() => this.fetchTranscodeTracks(fid))
    let original: QuarkPlayTrack | null = null
    let err = ''
    try {
      original = await this.guard.run(() => this.fetchDownloadUrl(fid))
    } catch (e) {
      if (e instanceof QuarkBlockedException || e instanceof QuarkAuthException) {
        throw e
      }
      err = redactText(e instanceof Error ? e.message : String(e))
    }
    const opts: QuarkPlayOptions = { transcodeTracks: tracks, original, originalError: err, resolvedAt: this.now() }
    this.guard.cacheLinkPut(fid, opts)
    return opts
  }

  private async fetchTranscodeTracks(fid: string): Promise<QuarkPlayTrack[]> {
    const o = await this.postJsonPcUa(`${this.driveBase}/1/clouddrive/file/v2/play?${QUARK_COMMON_PARAMS}`, buildPlayBody(fid))
    const data = objOf(o['data'])
    if (data === null) {
      return []
    }
    const list = Array.isArray(data['video_list']) ? data['video_list'] : data['list']
    const out: QuarkPlayTrack[] = []
    const arr = arrOf(list)
    for (let i = 0; i < arr.length; i++) {
      const it = objOf(arr[i])
      if (it === null) {
        continue
      }
      // 地址在三个地方出现过：video_info.url / play_url / url
      const info = objOf(it['video_info'])
      let url = info === null ? '' : strOf(info['url'])
      if (url.length === 0) {
        url = strOf(it['play_url'])
      }
      if (url.length === 0) {
        url = strOf(it['url'])
      }
      if (url.length === 0) {
        continue
      }
      const raw = firstNonEmpty(strOf(it['resolution']), strOf(it['name']), strOf(it['quality']))
      const name = qualityLabel(raw)
      out.push({ name: name.length > 0 ? name : `清晰度 ${i + 1}`, url })
    }
    return sortByWeight(out)
  }

  private async fetchDownloadUrl(fid: string): Promise<QuarkPlayTrack> {
    const o = await this.postJsonPcUa(`${this.driveBase}/1/clouddrive/file/download?${QUARK_COMMON_PARAMS}`, buildDownloadBody(fid))
    // 响应三种形态：data 是数组 / data.list[0] / data.download_url
    let url = ''
    const data: unknown = o['data']
    if (Array.isArray(data)) {
      const first = objOf(data[0])
      url = first === null ? '' : strOf(first['download_url'])
    } else {
      const d = objOf(data)
      if (d !== null) {
        url = strOf(d['download_url'])
        if (url.length === 0) {
          const inner = arrOf(d['list'])
          const first = inner.length > 0 ? objOf(inner[0]) : null
          url = first === null ? '' : strOf(first['download_url'])
        }
        if (url.length === 0) {
          url = strOf(d['url'])
        }
      }
    }
    if (url.length === 0) {
      throw new QuarkApiException('没有拿到下载地址')
    }
    return { name: '原画', url }
  }

  /* ==================== 分享 ==================== */

  /** 解析分享，返回分享页里的一层文件树；stoken 缓存失效时自动重换一次 */
  async listShare(pwdId: string, passcode: string | null, pdirFid: string = '0', page: number = 1): Promise<QuarkShareEntry[]> {
    const hadCached = this.hasCachedStoken(pwdId, passcode)
    const first = await this.tryListShareOnce(pwdId, passcode, pdirFid, page)
    if (first.ok || !hadCached) {
      if (first.ok) {
        return first.value
      }
      throw first.error
    }
    const err = first.error
    if (err instanceof QuarkBlockedException || err instanceof QuarkAuthException) {
      throw err
    }
    this.invalidateStoken(pwdId, passcode)
    return this.listShareUncached(pwdId, passcode, pdirFid, page)
  }

  private async tryListShareOnce(
    pwdId: string, passcode: string | null, pdirFid: string, page: number,
  ): Promise<{ ok: boolean; value: QuarkShareEntry[]; error: Error }> {
    try {
      return { ok: true, value: await this.listShareUncached(pwdId, passcode, pdirFid, page), error: new Error('') }
    } catch (e) {
      return { ok: false, value: [], error: e instanceof Error ? e : new Error(String(e)) }
    }
  }

  private async listShareUncached(pwdId: string, passcode: string | null, pdirFid: string, page: number): Promise<QuarkShareEntry[]> {
    return this.guard.run(async () => {
      const stoken = await this.obtainStoken(pwdId, passcode)
      const o = await this.getJson(buildShareDetailUrl(this.shareBase, pwdId, stoken, pdirFid, page), true)
      const data = objOf(o['data'])
      if (data === null) {
        throw new QuarkApiException('分享内容是空的')
      }
      const out: QuarkShareEntry[] = []
      for (const raw of arrOf(data['list'])) {
        const it = objOf(raw)
        if (it === null) {
          continue
        }
        const e = shareEntryFromJson(it, pdirFid)
        if (e !== null) {
          out.push(e)
        }
      }
      return out
    })
  }

  /**
   * 单集温和转存：只转存一个文件到目标目录。
   * 提交转存与轮询任务状态拆为独立受保护请求，等待在锁外进行。
   */
  async transferOne(
    pwdId: string, passcode: string | null, shareFid: string, targetDirFid: string,
    shareFidToken: string = '', parentPdirFid: string = '0',
  ): Promise<string> {
    const hadCached = this.hasCachedStoken(pwdId, passcode)
    let taskId = ''
    let submitError: Error | null = null
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt === 1) {
        this.invalidateStoken(pwdId, passcode)
      }
      try {
        taskId = await this.submitSave(pwdId, passcode, [shareFid], [shareFidToken], targetDirFid, parentPdirFid)
        submitError = null
        break
      } catch (e) {
        const err = e instanceof Error ? e : new Error(String(e))
        submitError = err
        if (!hadCached || err instanceof QuarkBlockedException || err instanceof QuarkAuthException) {
          break
        }
      }
    }
    if (submitError !== null) {
      throw submitError
    }
    if (taskId.length === 0) {
      return ''
    }
    const saved = await this.pollTask(taskId, '转存')
    return extractSavedFid(saved, shareFid)
  }

  /** 批量保存到我的网盘（每批最多 50 项，串行） */
  async transferBatch(
    pwdId: string, passcode: string | null, entries: readonly QuarkShareEntry[], targetDirFid: string, parentPdirFid: string = '0',
  ): Promise<number> {
    const valid = entries.filter((e) => e.fid.length > 0)
    if (valid.length === 0) {
      throw new QuarkApiException('没有可保存的文件')
    }
    let totalSaved = 0
    for (let start = 0; start < valid.length; start += 50) {
      const batch = valid.slice(start, start + 50)
      const realParent = parentPdirFid.length > 0 ? parentPdirFid : batch[0].pdirFid.length > 0 ? batch[0].pdirFid : '0'
      const taskId = await this.submitSave(
        pwdId, passcode, batch.map((e) => e.fid), batch.map((e) => e.shareFidToken), targetDirFid, realParent,
      )
      if (taskId.length === 0) {
        totalSaved += batch.length
        continue
      }
      const d = await this.pollTask(taskId, '保存')
      const saveAs = objOf(d['save_as'])
      const n = saveAs === null ? batch.length : numOf(saveAs['save_as_sum_num'])
      totalSaved += n > 0 ? n : batch.length
    }
    this.guard.invalidateDir('0')
    this.guard.invalidateDir(targetDirFid)
    return totalSaved
  }

  private async submitSave(
    pwdId: string, passcode: string | null, fids: readonly string[], fidTokens: readonly string[], toPdirFid: string, parentPdirFid: string,
  ): Promise<string> {
    return this.guard.run(async () => {
      const stoken = await this.obtainStoken(pwdId, passcode)
      const o = await this.postJson(
        `${this.shareBase}/1/clouddrive/share/sharepage/save?${QUARK_COMMON_PARAMS}`,
        buildSaveBody(pwdId, stoken, fids, fidTokens, toPdirFid, parentPdirFid), true,
      )
      if (numOf(o['code']) !== 0 || objOf(o['data']) === null) {
        const human = humanizeError(200, JSON.stringify(o))
        const rawMsg = strOf(o['message']).trim()
        const msg = rawMsg.length > 0 ? rawMsg : human.message.length > 0 ? human.message : '转存失败（没有返回数据）'
        if (human.resourceScoped) {
          throw new QuarkShareUnusableException(msg, describeErrorBody(200, JSON.stringify(o)))
        }
        throw new QuarkApiException(msg)
      }
      const taskData = objOf(o['data'])
      return taskData === null ? '' : strOf(taskData['task_id'])
    })
  }

  /** 轮询转存任务：锁外等待，每次查询是独立受保护请求；未完成时返回空对象 */
  private async pollTask(taskId: string, what: string): Promise<Record<string, unknown>> {
    await this.wait(600)
    for (let idx = 0; idx < 12; idx++) {
      const d = await this.guard.run(async () => objOf((await this.getJson(buildTaskUrl(this.driveBase, taskId, idx)))['data']))
      const status = d === null ? 0 : numOf(d['status'])
      if (status === 2) {
        return d ?? {}
      }
      if (status === 3) {
        const msg = d === null ? '' : strOf(d['message'])
        throw new QuarkApiException(
          /space|容量|不足/i.test(msg) ? `你的夸克网盘空间不足，${what}失败` : `${what}失败：${msg.length > 0 ? msg : '未知原因'}`,
        )
      }
      await this.wait(900)
    }
    throw new QuarkApiException(`${what}超时（任务仍在处理中，请稍后重试）`)
  }

  /* ==================== 文件操作 ==================== */

  /**
   * 找到或创建目录。读目录与建目录是两次独立进锁 ——
   * 把两步包进同一个 guard.run 会二次进入同一把不可重入的串行锁而自死锁。
   */
  async ensureDir(dirName: string): Promise<string> {
    const page = await this.listDir('0', 1, 100)
    for (const e of page) {
      if (e.isDir && e.fileName === dirName) {
        return e.fid
      }
    }
    return this.guard.run(async () => {
      const o = await this.postJson(`${this.driveBase}/1/clouddrive/file?${QUARK_COMMON_PARAMS}`, buildMkdirBody(dirName))
      const mkdirData = objOf(o['data'])
      const fid = mkdirData === null ? '' : strOf(mkdirData['fid'])
      if (fid.length === 0) {
        throw new QuarkApiException(`创建「${dirName}」失败`)
      }
      this.guard.invalidateDir('0')
      return fid
    })
  }

  /** 温和单次删除 */
  async deleteOne(fid: string): Promise<void> {
    await this.guard.run(async () => {
      await this.postJson(`${this.driveBase}/1/clouddrive/file/delete?${QUARK_COMMON_PARAMS}`, buildDeleteBody(fid))
      this.guard.invalidateLink(fid)
    })
  }

  /** 为网盘中的视频创建临时分享（跨账号同步用）：发起 → 轮询 share_id → 取最终链接/pwd_id */
  async createShare(fids: readonly string[], title: string): Promise<QuarkCreatedShare> {
    const cleanFids = fids.map((f) => f.trim()).filter((f) => f.length > 0)
    if (cleanFids.length === 0) {
      throw new QuarkApiException('没有可分享的网盘文件')
    }
    const cleanTitle = title.trim().substring(0, 60).length > 0 ? title.trim().substring(0, 60) : '星幕一起看'
    const init = await this.guard.run(async () => {
      const o = await this.postJson(`${this.driveBase}/1/clouddrive/share?${QUARK_COMMON_PARAMS}`, buildShareCreateBody(cleanFids, cleanTitle))
      const d = objOf(o['data'])
      if (numOf(o['code']) !== 0 || d === null) {
        const rawMsg = strOf(o['message']).trim()
        throw new QuarkApiException(rawMsg.length > 0 ? rawMsg : `创建临时分享失败（code=${numOf(o['code'])}）`)
      }
      return d
    })

    let shareId = extractShareId(init)
    const directPwd = extractPwdId(init)
    if (shareId.length === 0 && directPwd.length > 0) {
      const directUrl = strOf(init['share_url']).trim()
      return {
        shareId: directPwd, pwdId: directPwd,
        shareUrl: directUrl.length > 0 ? directUrl : `https://pan.quark.cn/s/${directPwd}`,
        passcode: nonEmptyOrNull(strOf(init['passcode']).trim()), title: cleanTitle,
      }
    }
    const taskId = strOf(init['task_id']).trim()
    if (shareId.length === 0 && taskId.length > 0) {
      await this.wait(500)
      let found = ''
      for (let idx = 0; idx < 15; idx++) {
        const d = await this.guard.run(async () => objOf((await this.getJson(buildTaskUrl(this.driveBase, taskId, idx)))['data']))
        const status = d === null ? -1 : numOf(d['status'])
        if (status === 2) {
          found = extractShareId(d)
          break
        }
        if (status === 3) {
          const msg = d === null ? '' : strOf(d['message']).trim()
          throw new QuarkApiException(`该网盘文件无法创建分享：${msg.length > 0 ? msg : '可能受版权或内容限制'}`)
        }
        await this.wait(800)
      }
      shareId = found
    }
    if (shareId.length === 0) {
      throw new QuarkApiException('创建临时分享超时或未返回 share_id')
    }
    return this.guard.run(async () => {
      const o = await this.postJson(`${this.driveBase}/1/clouddrive/share/password?${QUARK_COMMON_PARAMS}`, buildSharePasswordBody(shareId))
      const pd = objOf(o['data'])
      if (numOf(o['code']) !== 0 || pd === null) {
        const rawMsg = strOf(o['message']).trim()
        throw new QuarkApiException(rawMsg.length > 0 ? rawMsg : `获取临时分享链接失败（code=${numOf(o['code'])}）`)
      }
      const pwdId = extractPwdId(pd)
      if (pwdId.length === 0) {
        throw new QuarkApiException('夸克未返回有效的临时分享链接')
      }
      const shareUrl = strOf(pd['share_url']).trim()
      return {
        shareId, pwdId,
        shareUrl: shareUrl.length > 0 ? shareUrl : `https://pan.quark.cn/s/${pwdId}`,
        passcode: nonEmptyOrNull(strOf(pd['passcode']).trim()), title: cleanTitle,
      }
    })
  }

  /** 旧调用方兼容：只返回 pwdId / passcode / title */
  async createTempShare(fids: readonly string[], title: string): Promise<{ pwdId: string; passcode: string | null; title: string }> {
    const r = await this.createShare(fids, title)
    return { pwdId: r.pwdId, passcode: r.passcode, title: r.title }
  }

  /* ==================== 内部：请求基建 ==================== */

  private async getJson(url: string, shareScoped: boolean = false): Promise<Record<string, unknown>> {
    return this.send(url, 'GET', '', shareScoped, null)
  }

  private async postJson(url: string, body: string, shareScoped: boolean = false): Promise<Record<string, unknown>> {
    return this.send(url, 'POST', body, shareScoped, null)
  }

  /** 播放 / 下载专用 POST：带 PC 客户端 UA（直链签名把 UA 算进去了） */
  private async postJsonPcUa(url: string, body: string): Promise<Record<string, unknown>> {
    return this.send(url, 'POST', body, false, QUARK_PC_CLIENT_UA)
  }

  /**
   * 所有请求的唯一通道：检查凭据 → 发请求 → 吸收 Set-Cookie → 熔断判定 → 解析业务码。
   * 必须在 guard.run 内调用。
   */
  private async send(
    url: string, method: 'GET' | 'POST', body: string, shareScoped: boolean, uaOverride: string | null,
  ): Promise<Record<string, unknown>> {
    const cred = this.credentials()
    if (cred === null) {
      throw new QuarkAuthException()
    }
    const cookie = this.currentCookie(cred)
    // 不发 Origin：服务端只在 Origin 存在时才跑 CORS 精确匹配，带错必 403；不带 100% 通过
    const headers: Record<string, string> = {
      'User-Agent': uaOverride ?? cred.userAgent,
      'Cookie': cookie,
      'Referer': QUARK_REFERER,
      'Accept': 'application/json, text/plain, */*',
    }
    let resp: QuarkResponse
    try {
      resp = await this.transport.send({ url, method, headers, body })
    } catch (e) {
      throw new QuarkNetworkException(networkMessage(e))
    }

    // 先吸收 Set-Cookie 再读 body：后续 CDN 拉流要用新令牌
    this.absorbSetCookies(cred, resp.setCookies)
    const text = resp.body

    if (this.guard.noteHttpStatus(resp.status, shareScoped)) {
      throw new QuarkBlockedException(this.guard.remainingCooldownMs(), this.guard.lastBlockReason())
    }
    if (resp.status === 401) {
      throw new QuarkAuthException()
    }
    if (resp.status < 200 || resp.status > 299) {
      const human = humanizeError(resp.status, text)
      const detail = describeErrorBody(resp.status, text)
      if (human.resourceScoped) {
        throw new QuarkShareUnusableException(human.message, detail)
      }
      throw new QuarkApiException(human.message, detail)
    }

    let json: Record<string, unknown> | null = null
    try {
      const parsed: unknown = JSON.parse(text)
      json = objOf(parsed)
    } catch {
      json = null
    }
    if (json === null) {
      throw new QuarkApiException('服务端返回的不是有效数据')
    }
    const risk = classifyQuarkRisk(json)
    if (risk !== null) {
      this.guard.noteRiskSignal(risk)
      throw new QuarkBlockedException(this.guard.remainingCooldownMs(), risk)
    }
    const code = numOf(json['code'])
    if (code === 31001 || code === 31002 || code === 31004) {
      throw new QuarkAuthException()
    }
    return json
  }

  private absorbSetCookies(cred: QuarkCredential, setCookies: readonly string[]): void {
    if (setCookies.length === 0) {
      return
    }
    const merged = mergeSetCookies(this.currentCookie(cred), setCookies)
    if (!merged.changed) {
      return
    }
    this.liveCookie = merged.cookie
    if (this.onCookieRefreshed !== null) {
      this.onCookieRefreshed(merged.cookie)
    }
  }

  private currentCookie(cred: QuarkCredential): string {
    return this.liveCookie ?? cred.cookie
  }

  private stokenCacheKey(pwdId: string, passcode: string | null): string {
    return stokenKeyOf(pwdId, passcode)
  }

  private hasCachedStoken(pwdId: string, passcode: string | null): boolean {
    const e = this.stokenCache.get(this.stokenCacheKey(pwdId, passcode))
    return e !== undefined && this.now() - e.at < QUARK_STOKEN_TTL_MS && e.token.length > 0
  }

  /** 取（或换）stoken：15 分钟内复用缓存 */
  private async obtainStoken(pwdId: string, passcode: string | null): Promise<string> {
    const key = this.stokenCacheKey(pwdId, passcode)
    const cached = this.stokenCache.get(key)
    if (cached !== undefined && this.now() - cached.at < QUARK_STOKEN_TTL_MS && cached.token.length > 0) {
      return cached.token
    }
    const res = await this.postJson(
      `${this.shareBase}/1/clouddrive/share/sharepage/token?${QUARK_COMMON_PARAMS}`,
      JSON.stringify({ pwd_id: pwdId, passcode: passcode ?? '' }), true,
    )
    const st = objOf(res['data'])
    const token = st === null ? '' : strOf(st['stoken'])
    if (token.length === 0) {
      throw new QuarkShareUnusableException('提取码不对或分享已失效')
    }
    this.stokenCache.set(key, { token, at: this.now() })
    return token
  }

  private async wait(ms: number): Promise<void> {
    if (this.sleep === null) {
      return
    }
    await this.sleep(ms)
  }

  /** 非阻断步骤：失败只记录状态，不抛出；熔断 / 鉴权异常仍向上抛 */
  private async tryStep<T>(
    what: string, fn: () => Promise<T>,
  ): Promise<{ ok: true; value: T; error?: undefined; cancelled: boolean } | { ok: false; value?: undefined; error: string; cancelled: boolean }> {
    try {
      const v = await this.guard.run(fn)
      return { ok: true, value: v, cancelled: false }
    } catch (e) {
      if (e instanceof QuarkBlockedException || e instanceof QuarkAuthException) {
        throw e
      }
      return { ok: false, error: describeApiError(e), cancelled: false }
    }
  }
}

function stokenKeyOf(pwdId: string, passcode: string | null): string {
  return `${pwdId}#${passcode ?? ''}`
}

function nonEmptyOrNull(s: string): string | null {
  return s.length > 0 ? s : null
}

function firstNonEmpty(...vals: string[]): string {
  for (const v of vals) {
    if (v.length > 0) {
      return v
    }
  }
  return ''
}

function firstLong(o: Record<string, unknown>, ...keys: string[]): number {
  for (const k of keys) {
    if (Object.prototype.hasOwnProperty.call(o, k)) {
      return numOf(o[k])
    }
  }
  return 0
}

function sortByWeight(tracks: QuarkPlayTrack[]): QuarkPlayTrack[] {
  return tracks
    .map((t, i) => ({ t, i }))
    .sort((a, b) => {
      const d = trackWeight(b.t.name) - trackWeight(a.t.name)
      return d !== 0 ? d : a.i - b.i
    })
    .map((x) => x.t)
}

/** 响应对象 → 脱敏状态摘要（只取 status / code / message） */
function describeStatus(o: Record<string, unknown>): string {
  const status = numOf(o['status'])
  const code = numOf(o['code'])
  const msg = strOf(o['message']).substring(0, 24)
  let out = `HTTP ${status >= 100 ? status : '?'}`
  if (code !== 0) {
    out += ` / code=${code}`
  }
  if (msg.length > 0) {
    out += ` / "${msg}"`
  }
  return out
}

/** 异常 → 同口径的摘要（不含任何请求细节） */
function describeApiError(e: unknown): string {
  const m = e instanceof Error ? e.message : ''
  const codeMatch = /(?:HTTP|code)[=\s:]*([0-9]{3,})/.exec(m)
  return codeMatch !== null && codeMatch[1] !== undefined ? `HTTP/code=${codeMatch[1]}` : m.substring(0, 48)
}

function networkMessage(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e)
  const low = m.toLowerCase()
  if (low.indexOf('unknownhost') >= 0 || low.indexOf('unable to resolve') >= 0) {
    return '域名解析失败，检查网络'
  }
  if (low.indexOf('timeout') >= 0 || low.indexOf('timed out') >= 0) {
    return '连接超时，网盘没响应'
  }
  if (low.indexOf('ssl') >= 0 || low.indexOf('handshake') >= 0) {
    return '安全连接失败'
  }
  if (low.indexOf('refused') >= 0) {
    return '连不上网盘服务器'
  }
  if (low.indexOf('reset') >= 0) {
    return '连接被重置'
  }
  if (low.indexOf('eof') >= 0 || low.indexOf('unexpected end') >= 0) {
    return '连接提前关闭'
  }
  return '网络异常'
}

/** 这个响应是不是"大文件下载限制"（调用方据此降级走转码流） */
export function isSizeLimitResponse(o: Record<string, unknown>): boolean {
  return isSizeLimit(o)
}
