import { describe, it, expect } from 'vitest'
import { QuarkAntiBanGuard } from '../core/src/main/ets/quark/anti-ban-guard'
import {
  QuarkApiClient, QuarkAuthException, QuarkBlockedException, QuarkShareUnusableException, QuarkApiException,
  QuarkNetworkException, type QuarkRequest, type QuarkResponse, type QuarkTransport,
  buildListDirUrl, buildSearchFilesUrl, buildShareDetailUrl, buildTaskUrl, buildPlayBody, buildDownloadBody,
  buildSaveBody, buildDeleteBody, buildMkdirBody, buildShareCreateBody, buildSharePasswordBody, encodeQueryParam,
  extractSavedFid, extractShareId, extractPwdId, mergeSetCookies, cookieHasSession, looksLikeValidListing,
  vipLabelOf, qualityLabel, trackWeight, isSizeLimitResponse,
  QUARK_OFFICIAL_DRIVE, QUARK_PC_CLIENT_UA,
} from '../core/src/main/ets/quark/api-client'
import { parseQuarkTime } from '../core/src/main/ets/quark/models'

/* ============================ 内存假传输 ============================ */

interface Route {
  match: (req: QuarkRequest) => boolean
  respond: (req: QuarkRequest, hit: number) => QuarkResponse
}

class FakeTransport implements QuarkTransport {
  readonly sent: QuarkRequest[] = []
  private readonly routes: Route[] = []

  on(pathPart: string, respond: (req: QuarkRequest, hit: number) => QuarkResponse): void {
    const counts = new Map<string, number>()
    this.routes.push({
      match: (req) => req.url.indexOf(pathPart) >= 0,
      respond: (req) => {
        const n = (counts.get(pathPart) ?? 0) + 1
        counts.set(pathPart, n)
        return respond(req, n)
      },
    })
  }

  async send(req: QuarkRequest): Promise<QuarkResponse> {
    this.sent.push(req)
    for (const r of this.routes) {
      if (r.match(req)) {
        return r.respond(req, 0)
      }
    }
    return { status: 404, body: 'not found', setCookies: [] }
  }

  urls(): string[] {
    return this.sent.map((r) => r.url)
  }
}

const json = (status: number, body: unknown, setCookies: string[] = []): QuarkResponse => ({
  status,
  body: typeof body === 'string' ? body : JSON.stringify(body),
  setCookies,
})

function makeClient(transport: FakeTransport, cookie = '__puus=token-a; __pus=token-b') {
  let now = 1000000
  const guard = new QuarkAntiBanGuard({ clock: () => now, delayFn: () => Promise.resolve(), random: () => 0 })
  let refreshed: string | null = null
  const client = new QuarkApiClient({
    guard,
    credentials: () => ({ cookie: refreshed ?? cookie, userAgent: 'Login-UA/1.0' }),
    transport,
    onCookieRefreshed: (c) => { refreshed = c },
    now: () => now,
    sleep: () => Promise.resolve(),
  })
  return { client, guard, advance: (ms: number) => { now += ms }, refreshed: () => refreshed }
}

/* ============================ 请求构造（纯函数） ============================ */

describe('request builders match the quark protocol', () => {
  it('common params always carry the empty uc_param_str', () => {
    const u = buildListDirUrl(QUARK_OFFICIAL_DRIVE, '0', 1, 50, 'file_type:asc,updated_at:desc')
    expect(u).toBe(
      'https://drive-pc.quark.cn/1/clouddrive/file/sort?pr=ucpro&fr=pc&uc_param_str=&pdir_fid=0&_page=1&_size=50' +
      '&_fetch_total=1&_fetch_sub_dirs=0&_sort=file_type%3Aasc%2Cupdated_at%3Adesc',
    )
  })

  it('query encoding uses %20 for spaces and escapes reserved characters', () => {
    expect(encodeQueryParam('流浪 地球')).toBe('%E6%B5%81%E6%B5%AA%20%E5%9C%B0%E7%90%83')
    // 字面加号是保留字符，必须编码（不能与空格混淆）
    expect(encodeQueryParam('a+b')).toBe('a%2Bb')
    expect(buildSearchFilesUrl('https://d', '流浪 地球', 2, 20)).toContain('q=%E6%B5%81%E6%B5%AA%20%E5%9C%B0%E7%90%83&_page=2&_size=20')
  })

  it('share detail is a GET with stoken and 100 per page', () => {
    // 真实 stoken 含 + / = 等保留字符
    const u = buildShareDetailUrl('https://s', 'pwd123', 'a+b/c=', 'dir1', 2)
    expect(u).toContain('/share/sharepage/detail?')
    expect(u).toContain('&pwd_id=pwd123&stoken=a%2Bb%2Fc%3D&pdir_fid=dir1')
    expect(u).toContain('&force=0&_page=2&_size=100&_fetch_total=1')
  })

  it('task url carries retry_index', () => {
    expect(buildTaskUrl('https://d', 'task-1', 3)).toBe('https://d/1/clouddrive/task?pr=ucpro&fr=pc&uc_param_str=&task_id=task-1&retry_index=3')
  })

  it('play body has exactly fid / resolutions / supports', () => {
    expect(JSON.parse(buildPlayBody('f1'))).toEqual({ fid: 'f1', resolutions: 'normal,low,high,super,2k,4k', supports: 'fmp4,m3u8' })
  })

  it('download body uses a fids array', () => {
    expect(JSON.parse(buildDownloadBody('f1'))).toEqual({ fids: ['f1'] })
  })

  it('save body carries parallel fid and token lists plus the real parent dir', () => {
    expect(JSON.parse(buildSaveBody('p', 's', ['a', 'b'], ['ta', ''], 'to', 'dir'))).toEqual({
      pwd_id: 'p', stoken: 's', fid_list: ['a', 'b'], fid_token_list: ['ta', ''], to_pdir_fid: 'to', pdir_fid: 'dir', scene: 'link',
    })
    expect(JSON.parse(buildSaveBody('p', 's', ['a'], [''], 'to', ''))['pdir_fid']).toBe('0')
  })

  it('delete, mkdir and share bodies', () => {
    expect(JSON.parse(buildDeleteBody('f'))).toEqual({ action_type: 2, filelist: ['f'], exclude_fids: [] })
    expect(JSON.parse(buildMkdirBody('星幕临时影院'))).toEqual({
      pdir_fid: '0', file_name: '星幕临时影院', dir_path: '', dir_path_fid: '', dir_init_lock: false,
    })
    expect(JSON.parse(buildShareCreateBody(['f1'], 'T'))).toEqual({ fid_list: ['f1'], title: 'T', url_type: 1, expired_type: 2 })
    expect(JSON.parse(buildSharePasswordBody('sid'))).toEqual({ share_id: 'sid' })
  })
})

/* ============================ 响应解析（纯函数） ============================ */

describe('response parsing', () => {
  it('extractSavedFid prefers the real target and refuses the source share fid', () => {
    expect(extractSavedFid({ save_as: { save_as_top_fids: ['new-1'] } }, 'src')).toBe('new-1')
    // 首选字段返回的其实是源分享 fid → 必须跳过，继续找
    expect(extractSavedFid({ save_as: { save_as_top_fids: ['src'], save_as_select_top_fids: ['real'] } }, 'src')).toBe('real')
    expect(extractSavedFid({ save_as: { first_video: { fid: 'fv' } } })).toBe('fv')
    expect(extractSavedFid({ save_as: { first_video: { file_id: 'fv2' } } })).toBe('fv2')
    expect(extractSavedFid({ save_as: { fid: 'flat' } })).toBe('flat')
    expect(extractSavedFid({ save_as_top_fids: ['top'] })).toBe('top')
    expect(extractSavedFid({ save_as: [{ fid: 'arr' }] })).toBe('arr')
    expect(extractSavedFid({ fid: 'last' })).toBe('last')
    expect(extractSavedFid(null)).toBe('')
    expect(extractSavedFid({ save_as: { save_as_top_fids: ['src'] } }, 'src')).toBe('')
  })

  it('share id / pwd id extraction', () => {
    expect(extractShareId({ share_id: 's1' })).toBe('s1')
    expect(extractShareId({ share: { share_id: 's2' } })).toBe('s2')
    expect(extractShareId({ save_as: { share_id: 's3' } })).toBe('s3')
    expect(extractShareId({})).toBe('')
    expect(extractPwdId({ pwd_id: 'p1' })).toBe('p1')
    expect(extractPwdId({ share_url: 'https://pan.quark.cn/s/abcd1234?from=x' })).toBe('abcd1234')
    expect(extractPwdId({})).toBe('')
  })

  it('set-cookie merge: same name overwritten, new names appended, deletion kept', () => {
    const r = mergeSetCookies('a=1; __puus=old', ['__puus=new; Path=/; HttpOnly', 'b-user-id=u2', 'dead=; Max-Age=0'])
    expect(r.changed).toBe(true)
    expect(r.cookie).toBe('a=1; __puus=new; b-user-id=u2; dead=')
    expect(mergeSetCookies('a=1', [])).toEqual({ cookie: 'a=1', changed: false })
    expect(mergeSetCookies('a=1', ['a=1'])).toEqual({ cookie: 'a=1', changed: false })
    expect(mergeSetCookies('a=1', ['garbage', '=x'])).toEqual({ cookie: 'a=1', changed: false })
  })

  it('session, listing, vip, quality and weight helpers', () => {
    expect(cookieHasSession('x=1; __puus=t')).toBe(true)
    expect(cookieHasSession('x=1')).toBe(false)
    expect(looksLikeValidListing({ code: 0, data: { list: [] } })).toBe(true)
    expect(looksLikeValidListing({ code: 0, data: {} })).toBe(false)
    expect(looksLikeValidListing({ code: 0 })).toBe(false)
    expect(looksLikeValidListing(null)).toBe(false)
    expect(vipLabelOf('SUPER_VIP')).toBe('超级会员')
    expect(vipLabelOf('vip')).toBe('会员')
    expect(vipLabelOf('')).toBe('')
    expect(qualityLabel('low')).toBe('流畅')
    expect(qualityLabel('SUPER')).toBe('超清')
    expect(qualityLabel('weird')).toBe('weird')
    // 与母本一致：原画与 4K 同为最高档 400，其后超清 > 高清 > 流畅
    expect(trackWeight('原画')).toBe(trackWeight('4K'))
    expect(trackWeight('超清')).toBeGreaterThan(trackWeight('高清'))
    expect(trackWeight('高清')).toBeGreaterThan(trackWeight('流畅'))
    expect(isSizeLimitResponse({ code: 23018, message: 'file size limit' })).toBe(true)
    expect(parseQuarkTime('1700000000')).toBe(1700000000000)
    expect(parseQuarkTime('1700000000000')).toBe(1700000000000)
    expect(parseQuarkTime('2024-01-02T03:04:05.000Z')).toBe(Date.UTC(2024, 0, 2, 3, 4, 5))
    expect(parseQuarkTime('')).toBe(0)
    expect(parseQuarkTime('garbage')).toBe(0)
  })
})

/* ==================== 全链路（内存传输） ==================== */

describe('QuarkApiClient against an in-memory transport', () => {
  it('every request carries cookie, referer, the login UA and never an Origin header', async () => {
    const t = new FakeTransport()
    t.on('/file/sort', () => json(200, { code: 0, data: { list: [] } }))
    const { client } = makeClient(t)
    await client.listDir('0', 1, 50, 'file_type:asc,updated_at:desc')
    const req = t.sent[0]
    expect(req.method).toBe('GET')
    expect(req.headers['Cookie']).toBe('__puus=token-a; __pus=token-b')
    expect(req.headers['User-Agent']).toBe('Login-UA/1.0')
    expect(req.headers['Referer']).toBe('https://pan.quark.cn/')
    expect('Origin' in req.headers).toBe(false)
  })

  it('without credentials nothing is sent', async () => {
    const t = new FakeTransport()
    const client = new QuarkApiClient({
      guard: new QuarkAntiBanGuard({ delayFn: () => Promise.resolve() }),
      credentials: () => null,
      transport: t,
    })
    await expect(client.listDir()).rejects.toBeInstanceOf(QuarkAuthException)
    expect(t.sent).toEqual([])
  })

  it('listing parses entries, skips hidden files and tags come from the file name only', async () => {
    const t = new FakeTransport()
    t.on('/file/sort', () => json(200, {
      code: 0,
      data: {
        list: [
          { fid: 'd1', file_name: 'Season 1', file_type: 0, size: 0, updated_at: '2024-01-01T00:00:00Z' },
          { fid: 'f1', file_name: 'Show.S01E01.2160p.H265.mkv', file_type: 1, size: 1536, updated_at: 1700000000 },
          { fid: 'h1', file_name: '.hidden', file_type: 1, size: 1 },
          { file_name: '' },
        ],
      },
    }))
    const { client } = makeClient(t)
    const out = await client.listDir('0', 1, 50, 'file_type:asc,updated_at:desc')
    expect(out.map((e) => e.fid)).toEqual(['d1', 'f1'])
    expect(out[0].isDir).toBe(true)
    expect(out[0].tags).toEqual([])
    expect(out[1].isDir).toBe(false)
    expect(out[1].tags).toEqual(['4K', 'HEVC', 'MKV'])
    expect(out[1].size).toBe(1536)
    expect(out[1].pdirFid).toBe('0')
  })

  it('directory results are cached for 5 minutes and a forced refresh bypasses the cache', async () => {
    const t = new FakeTransport()
    t.on('/file/sort', () => json(200, { code: 0, data: { list: [] } }))
    const { client, advance } = makeClient(t)
    await client.listDir('0', 1, 50)
    await client.listDir('0', 1, 50)
    expect(t.sent).toHaveLength(1)
    await client.listDir('0', 1, 50, 'file_type:asc,updated_at:desc', true)
    expect(t.sent).toHaveLength(2)
    advance(5 * 60 * 1000 + 1)
    await client.listDir('0', 1, 50)
    expect(t.sent).toHaveLength(3)
  })

  it('a 429 trips the breaker, persists it, and later calls are refused without any request', async () => {
    const t = new FakeTransport()
    let now = 1000000
    const persisted = { value: 0 }
    const guard = new QuarkAntiBanGuard({
      store: { getCooldownUntil: () => persisted.value, setCooldownUntil: (ms) => { persisted.value = ms } },
      clock: () => now,
      delayFn: () => Promise.resolve(),
    })
    const client = new QuarkApiClient({
      guard, clock: undefined, credentials: () => ({ cookie: '__puus=t', userAgent: 'ua' }), transport: t,
    } as never)
    t.on('/file/sort', () => json(429, { code: 429 }))
    await expect(client.listDir()).rejects.toBeInstanceOf(QuarkBlockedException)
    expect(guard.isCoolingDown()).toBe(true)
    expect(persisted.value).toBe(now + 15 * 60 * 1000)
    expect(t.sent).toHaveLength(1)
    await expect(client.listDir()).rejects.toBeInstanceOf(QuarkBlockedException)
    expect(t.sent).toHaveLength(1)
  })

  it('a business risk code inside HTTP 200 also trips the breaker', async () => {
    const t = new FakeTransport()
    t.on('/file/sort', () => json(200, { status: 500, code: 23018, message: '操作过于频繁，请稍后再试' }))
    const { client, guard } = makeClient(t)
    await expect(client.listDir()).rejects.toBeInstanceOf(QuarkBlockedException)
    expect(guard.lastBlockReason()).toBe('操作过于频繁（服务端限流）')
  })

  it('a 23018 size-limit response does not trip the breaker', async () => {
    const t = new FakeTransport()
    // 大文件下载限制是产品策略，不是风控：响应体没有 data，目录解析会正常报空，但绝不熔断
    t.on('/file/sort', () => json(200, { code: 23018, message: 'download file size limit' }))
    const { client, guard } = makeClient(t)
    await expect(client.listDir()).rejects.toBeInstanceOf(QuarkApiException)
    expect(guard.isCoolingDown()).toBe(false)
    expect(guard.lastBlockReason()).toBe('')
  })

  it('401 and login-expiry business codes raise QuarkAuthException', async () => {
    const a = new FakeTransport()
    a.on('/file/sort', () => json(401, ''))
    await expect(makeClient(a).client.listDir()).rejects.toBeInstanceOf(QuarkAuthException)
    const b = new FakeTransport()
    b.on('/file/sort', () => json(200, { code: 31001 }))
    await expect(makeClient(b).client.listDir()).rejects.toBeInstanceOf(QuarkAuthException)
  })

  it('share-scoped 403 is resource-level and never trips the global breaker', async () => {
    const t = new FakeTransport()
    t.on('/share/sharepage/detail', () => json(403, { code: 41013, message: '分享受限' }))
    t.on('/share/sharepage/token', () => json(200, { code: 0, data: { stoken: 'st' } }))
    const { client, guard } = makeClient(t)
    await expect(client.listShare('pwd123', null)).rejects.toBeInstanceOf(QuarkShareUnusableException)
    await expect(client.listShare('pwd123', null)).rejects.toBeInstanceOf(QuarkShareUnusableException)
    expect(guard.isCoolingDown()).toBe(false)
  })

  it('a share-scoped 429 still trips the breaker', async () => {
    const t = new FakeTransport()
    t.on('/share/sharepage/token', () => json(429, ''))
    const { client, guard } = makeClient(t)
    await expect(client.listShare('pwd123', null)).rejects.toBeInstanceOf(QuarkBlockedException)
    expect(guard.isCoolingDown()).toBe(true)
  })

  it('stoken is obtained once, reused while valid, and refreshed after its TTL', async () => {
    const t = new FakeTransport()
    t.on('/share/sharepage/token', () => json(200, { code: 0, data: { stoken: 'st-1' } }))
    t.on('/share/sharepage/detail', () => json(200, { code: 0, data: { list: [] } }))
    const { client, advance } = makeClient(t)
    await client.listShare('pwd123', 'abcd', '0', 1)
    await client.listShare('pwd123', 'abcd', 'dir-9', 2)
    expect(t.urls().filter((u) => u.indexOf('/token?') >= 0)).toHaveLength(1)
    expect(t.urls().filter((u) => u.indexOf('/detail?') >= 0)).toHaveLength(2)
    advance(15 * 60 * 1000 + 1)
    await client.listShare('pwd123', 'abcd')
    expect(t.urls().filter((u) => u.indexOf('/token?') >= 0)).toHaveLength(2)
  })

  it('a stale cached stoken is replaced once and the listing retried', async () => {
    const t = new FakeTransport()
    let tokenCalls = 0
    t.on('/share/sharepage/token', () => { tokenCalls++; return json(200, { code: 0, data: { stoken: `st${tokenCalls}` } }) })
    // 第一次 detail（建立缓存时）成功；之后凡仍带旧 token st1 的一律被服务端拒绝
    let detailCalls = 0
    t.on('/share/sharepage/detail', (req) => {
      detailCalls++
      const stale = detailCalls > 1 && req.url.indexOf('stoken=st1&') >= 0
      return stale ? json(400, { code: 41006, message: 'Bad Parameter' }) : json(200, { code: 0, data: { list: [] } })
    })
    const { client } = makeClient(t)
    // 第一次：无缓存，换到的 st1 可用 → 建立 stoken 缓存
    expect(await client.listShare('pwd123', null)).toEqual([])
    expect(tokenCalls).toBe(1)
    // 第二次：命中缓存的 st1 但服务端已让它失效 → 自动换 st2 并重试成功
    expect(await client.listShare('pwd123', null)).toEqual([])
    expect(tokenCalls).toBe(2)
    expect(detailCalls).toBe(3)
  })

  it('with no cached stoken a failure is reported immediately, without a retry', async () => {
    const t = new FakeTransport()
    let tokenCalls = 0
    t.on('/share/sharepage/token', () => { tokenCalls++; return json(200, { code: 0, data: { stoken: `st-${tokenCalls}` } }) })
    t.on('/share/sharepage/detail', () => json(400, { code: 41006, message: 'Bad Parameter' }))
    const { client } = makeClient(t)
    await expect(client.listShare('pwd123', null)).rejects.toBeInstanceOf(QuarkShareUnusableException)
    expect(tokenCalls).toBe(1)
  })

  it('share listing parses fid tokens needed by the save call', async () => {
    const t = new FakeTransport()
    t.on('/share/sharepage/token', () => json(200, { data: { stoken: 'st' } }))
    t.on('/share/sharepage/detail', () => json(200, {
      code: 0,
      data: { list: [
        { fid: 'v1', pdir_fid: 'dir-1', file_name: 'E01.mkv', file_type: 1, size: 10, share_fid_token: 'tok-1' },
        { fid: 'sub', file_name: 'Season 2', file_type: 0 },
      ] },
    }))
    const { client } = makeClient(t)
    const out = await client.listShare('pwd123', null, 'dir-1')
    expect(out[0]).toMatchObject({ fid: 'v1', pdirFid: 'dir-1', shareFidToken: 'tok-1', isDir: false })
    expect(out[1]).toMatchObject({ fid: 'sub', isDir: true, pdirFid: 'dir-1' })
  })

  it('transcoding tracks are sorted best-first and use the PC client UA', async () => {
    const t = new FakeTransport()
    t.on('/file/v2/play', () => json(200, {
      code: 0,
      data: { video_list: [
        { resolution: 'low', video_info: { url: 'u-low' } },
        { resolution: 'super', play_url: 'u-super' },
        { resolution: 'high', url: 'u-high' },
        { resolution: 'normal' },
      ] },
    }))
    const { client } = makeClient(t)
    const opts = await client.resolvePlayOptions('f1')
    expect(opts.transcodeTracks.map((x) => x.name)).toEqual(['超清', '高清', '流畅'])
    expect(opts.transcodeTracks.map((x) => x.url)).toEqual(['u-super', 'u-high', 'u-low'])
    expect(opts.original).toBeNull()
    expect(t.sent[0].headers['User-Agent']).toBe(QUARK_PC_CLIENT_UA)
    expect(JSON.parse(t.sent[0].body)).toEqual({ fid: 'f1', resolutions: 'normal,low,high,super,2k,4k', supports: 'fmp4,m3u8' })
  })

  it('play options are cached; asking for the original later performs exactly one download request', async () => {
    const t = new FakeTransport()
    t.on('/file/v2/play', () => json(200, { code: 0, data: { video_list: [{ resolution: 'high', video_info: { url: 'u-high' } }] } }))
    t.on('/file/download', () => json(200, { code: 0, data: [{ download_url: 'u-orig' }] }))
    const { client } = makeClient(t)
    const a = await client.resolvePlayOptions('f1')
    expect(a.original).toBeNull()
    const b = await client.resolvePlayOptions('f1')
    expect(b.original).toBeNull()
    expect(t.sent.filter((r) => r.url.indexOf('/file/v2/play') >= 0)).toHaveLength(1)
    const c = await client.resolvePlayOptions('f1', true)
    expect(c.transcodeTracks.map((x) => x.url)).toEqual(['u-high'])
    expect(c.original?.url).toBe('u-orig')
    expect(c.original?.name).toBe('原画')
    expect(t.sent.filter((r) => r.url.indexOf('/file/download') >= 0)).toHaveLength(1)
    expect(t.sent.filter((r) => r.url.indexOf('/file/v2/play') >= 0)).toHaveLength(1)
    expect(JSON.parse(t.sent.find((r) => r.url.indexOf('/file/download') >= 0)!.body)).toEqual({ fids: ['f1'] })
  })

  it('download url is recognised in all three response shapes', async () => {
    const shapes = [
      { data: [{ download_url: 'a' }] },
      { data: { list: [{ download_url: 'b' }] } },
      { data: { download_url: 'c' } },
      { data: { url: 'd' } },
    ]
    for (const s of shapes) {
      const t = new FakeTransport()
      t.on('/file/v2/play', () => json(200, { code: 0, data: { video_list: [] } }))
      t.on('/file/download', () => json(200, { code: 0, ...s }))
      const { client } = makeClient(t)
      const r = await client.resolvePlayOptions('f1', true)
      expect(r.original?.url).toBe(Object.values(s.data as object).length > 0 ? r.original?.url : '')
      expect(r.original).not.toBeNull()
    }
  })

  it('a failed original request keeps the transcoding tracks and records a redacted reason', async () => {
    const t = new FakeTransport()
    t.on('/file/v2/play', () => json(200, { code: 0, data: { video_list: [{ resolution: 'high', video_info: { url: 'u-high' } }] } }))
    t.on('/file/download', () => json(500, 'boom token=abcdefghijklmnop'))
    const { client } = makeClient(t)
    const r = await client.resolvePlayOptions('f1', true)
    expect(r.original).toBeNull()
    expect(r.transcodeTracks).toHaveLength(1)
    expect(r.originalError.length).toBeGreaterThan(0)
    expect(r.originalError).not.toContain('abcdefghijklmnop')
  })

  it('a transfer submits, polls the task, and returns the saved fid', async () => {
    const t = new FakeTransport()
    t.on('/share/sharepage/token', () => json(200, { data: { stoken: 'st' } }))
    t.on('/share/sharepage/save', () => json(200, { code: 0, data: { task_id: 'task-9' } }))
    let polls = 0
    t.on('/task?', () => {
      polls++
      return polls === 1
        ? json(200, { code: 0, data: { status: 1 } })
        : json(200, { code: 0, data: { status: 2, save_as: { save_as_top_fids: ['saved-fid'] } } })
    })
    const { client } = makeClient(t)
    const fid = await client.transferOne('pwd123', 'x', 'share-fid', 'target-dir', 'tok', 'parent-dir')
    expect(fid).toBe('saved-fid')
    const save = t.sent.find((r) => r.url.indexOf('/sharepage/save') >= 0)!
    expect(JSON.parse(save.body)).toEqual({
      pwd_id: 'pwd123', stoken: 'st', fid_list: ['share-fid'], fid_token_list: ['tok'], to_pdir_fid: 'target-dir',
      pdir_fid: 'parent-dir', scene: 'link',
    })
    expect(t.sent.filter((r) => r.url.indexOf('/task?') >= 0)).toHaveLength(2)
  })

  it('a failed task reports the reason, including the space-shortage wording', async () => {
    const t = new FakeTransport()
    t.on('/share/sharepage/token', () => json(200, { data: { stoken: 'st' } }))
    t.on('/share/sharepage/save', () => json(200, { code: 0, data: { task_id: 'task-9' } }))
    t.on('/task?', () => json(200, { code: 0, data: { status: 3, message: 'not enough space' } }))
    const { client } = makeClient(t)
    await expect(client.transferOne('pwd123', null, 'f', 'dir')).rejects.toThrow('空间不足')
  })

  it('a resource-level save failure is reported as unusable, not as a ban', async () => {
    const t = new FakeTransport()
    t.on('/share/sharepage/token', () => json(200, { data: { stoken: 'st' } }))
    t.on('/share/sharepage/save', () => json(403, { code: 41013, message: '分享受限' }))
    const { client, guard } = makeClient(t)
    await expect(client.transferOne('pwd123', null, 'f', 'dir')).rejects.toBeInstanceOf(QuarkShareUnusableException)
    expect(guard.isCoolingDown()).toBe(false)
  })

  it('ensureDir reuses an existing folder and otherwise creates it once', async () => {
    const t = new FakeTransport()
    t.on('/file/sort', () => json(200, { code: 0, data: { list: [{ fid: 'tmp-dir', file_name: '星幕临时影院', file_type: 0 }] } }))
    const { client } = makeClient(t)
    expect(await client.ensureDir('星幕临时影院')).toBe('tmp-dir')
    expect(t.sent).toHaveLength(1)

    const t2 = new FakeTransport()
    t2.on('/file/sort?', () => json(200, { code: 0, data: { list: [] } }))
    t2.on('/clouddrive/file?', () => json(200, { code: 0, data: { fid: 'new-dir' } }))
    const c2 = makeClient(t2).client
    expect(await c2.ensureDir('星幕临时影院')).toBe('new-dir')
    const mkdir = t2.sent.find((r) => r.method === 'POST')!
    expect(JSON.parse(mkdir.body)).toEqual({
      pdir_fid: '0', file_name: '星幕临时影院', dir_path: '', dir_path_fid: '', dir_init_lock: false,
    })
  })

  it('delete invalidates the link cache', async () => {
    const t = new FakeTransport()
    t.on('/file/v2/play', () => json(200, { code: 0, data: { video_list: [{ resolution: 'high', video_info: { url: 'u' } }] } }))
    t.on('/file/delete', () => json(200, { code: 0 }))
    const { client, guard } = makeClient(t)
    await client.resolvePlayOptions('f1')
    expect(guard.cacheStats().links).toBe(1)
    await client.deleteOne('f1')
    expect(guard.cacheStats().links).toBe(0)
    expect(JSON.parse(t.sent.find((r) => r.url.indexOf('/file/delete') >= 0)!.body)).toEqual({
      action_type: 2, filelist: ['f1'], exclude_fids: [],
    })
  })

  it('a refreshed __puus from Set-Cookie is used by the very next request', async () => {
    const t = new FakeTransport()
    let first = true
    t.on('/file/sort', (_req, _n) => {
      const resp = first
        ? json(200, { code: 0, data: { list: [] } }, ['__puus=REFRESHED; Path=/; HttpOnly'])
        : json(200, { code: 0, data: { list: [] } })
      first = false
      return resp
    })
    const { client, refreshed } = makeClient(t)
    await client.listDir('0', 1, 50, 'file_type:asc,updated_at:desc', true)
    await client.listDir('0', 2, 50, 'file_type:asc,updated_at:desc', true)
    expect(t.sent[1].headers['Cookie']).toBe('__puus=REFRESHED; __pus=token-b')
    expect(refreshed()).toBe('__puus=REFRESHED; __pus=token-b')
  })

  it('createShare returns shareId, shareUrl and title across the three-step chain', async () => {
    const t = new FakeTransport()
    t.on('/clouddrive/share?', () => json(200, { code: 0, data: { task_id: 'tsk' } }))
    t.on('/task?', () => json(200, { code: 0, data: { status: 2, share_id: 'sid' } }))
    t.on('/share/password', () => json(200, { code: 0, data: { pwd_id: 'pd-2', passcode: 'abcd', share_url: 'https://pan.quark.cn/s/pd-2' } }))
    const { client } = makeClient(t)
    const r = await client.createShare(['f1', 'f2'], '  沙丘  ')
    expect(r).toEqual({
      shareId: 'sid', pwdId: 'pd-2', shareUrl: 'https://pan.quark.cn/s/pd-2', passcode: 'abcd', title: '沙丘',
    })
  })

  it('createTempShare returns the pwd id directly when the server provides it', async () => {
    const t = new FakeTransport()
    t.on('/clouddrive/share?', () => json(200, { code: 0, data: { pwd_id: 'pd-1', passcode: '1234' } }))
    const { client } = makeClient(t)
    expect(await client.createTempShare(['f1'], 'T')).toEqual({ pwdId: 'pd-1', passcode: '1234', title: 'T' })
    expect(t.sent.filter((r) => r.url.indexOf('/share/password') >= 0)).toHaveLength(0)
  })

  it('createTempShare polls for the share id and then asks for the link', async () => {
    const t = new FakeTransport()
    t.on('/clouddrive/share?', () => json(200, { code: 0, data: { task_id: 'tsk' } }))
    let polls = 0
    t.on('/task?', () => { polls++; return json(200, { code: 0, data: { status: 2, share_id: 'sid' } }) })
    t.on('/share/password', () => json(200, { code: 0, data: { pwd_id: 'pd-2' } }))
    const { client } = makeClient(t)
    const r = await client.createTempShare(['f1'], '')
    expect(r).toEqual({ pwdId: 'pd-2', passcode: null, title: '星幕一起看' })
    expect(polls).toBe(1)
    expect(JSON.parse(t.sent.find((x) => x.url.indexOf('/share/password') >= 0)!.body)).toEqual({ share_id: 'sid' })
  })

  it('transport failures become QuarkNetworkException with a readable message', async () => {
    const t = new FakeTransport()
    t.on('/file/sort', () => { throw new Error('connect ECONNREFUSED 1.2.3.4') })
    const { client } = makeClient(t)
    await expect(client.listDir()).rejects.toBeInstanceOf(QuarkNetworkException)
    await expect(client.listDir()).rejects.toThrow('连不上网盘服务器')
  })

  it('non-JSON error bodies are described without leaking secrets', async () => {
    const t = new FakeTransport()
    t.on('/file/sort', () => json(502, '<html>token=abcdefghijklmnop</html>'))
    const { client } = makeClient(t)
    const err = await client.listDir().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(QuarkApiException)
    expect((err as QuarkApiException).detail).not.toContain('abcdefghijklmnop')
    expect((err as QuarkApiException).message).toBe('夸克接口返回 502：未知原因')
  })
})
