import { describe, it, expect } from 'vitest'
import {
  quarkShareId, detectBadges, isNonVideoResource, extractPassword, cleanTitle, normalizeKeyword, simplifyKeyword,
  buildSearchUrl, buildPanSouGetUrl, buildPanSouPostBody, getUrlFor, sortByTime, makeResource, type PanResource, type PanSourceConfig,
} from '../core/src/main/ets/pan/pan-parser'
import {
  parsePanSouJson, parseSsePlain, parseSseHashes, parseSaveUrl, parseYunso, millisToIso, parsePanHtml,
  resourceFromDecryptedHash, hashScore,
} from '../core/src/main/ets/pan/pan-protocols'
import {
  PanSearchEngine, rankAndDedupe, DEFAULT_PAN_SOURCES, type PanTransport,
  PAN_COOLDOWN_MS, PAN_SOURCE_TIMEOUT_MS,
} from '../core/src/main/ets/pan/pan-search-engine'

/* ============================ 纯函数 ============================ */

describe('pan parser helpers', () => {
  it('extracts the share id case-insensitively on the host, preserving id case', () => {
    expect(quarkShareId('https://pan.quark.cn/s/AbC123def')).toBe('AbC123def')
    expect(quarkShareId('HTTPS://PAN.QUARK.CN/s/abc123')).toBe('abc123')
    expect(quarkShareId('https://drive.quark.cn/s/abc123')).toBe('abc123')
    expect(quarkShareId('https://example.com/s/abc123')).toBe('')
    expect(quarkShareId('https://pan.quark.cn/s/ab')).toBe('')
  })

  it('badges keep one per dimension in a fixed order', () => {
    expect(detectBadges('沙丘2 4K 2160p HDR 杜比视界 国语中字')).toEqual(['4K', '杜比视界', 'HDR', '国语中字'])
    expect(detectBadges('1080P 蓝光合集')).toEqual(['蓝光', '1080P', '合集'])
    expect(detectBadges('720p 1080p')).toEqual(['1080P'])
    expect(detectBadges('plain')).toEqual([])
  })

  it('non-video resources are filtered unless a video marker vouches for them', () => {
    expect(isNonVideoResource('《阿甘正传》（azw3+epub+mobi+pdf）')).toBe(true)
    expect(isNonVideoResource('阿甘正传 有声书')).toBe(true)
    expect(isNonVideoResource('阿甘正传 4K 修复版 附原著 epub')).toBe(false)
    expect(isNonVideoResource('阿甘正传')).toBe(false)
    expect(isNonVideoResource('')).toBe(false)
  })

  it('password and title cleaning', () => {
    expect(extractPassword('https://pan.quark.cn/s/x?pwd=B1LY')).toBe('B1LY')
    expect(extractPassword('链接 提取码：7x8y')).toBe('7X8Y')
    expect(extractPassword('nothing')).toBe('')
    expect(cleanTitle('🗄 庆余年(两季合集)【4K】')).toBe('庆余年(两季合集)【4K】')
    expect(cleanTitle('a\n b')).toBe('a b')
  })

  it('keyword normalisation and simplification', () => {
    expect(normalizeKeyword('庆余年第二季 (2024)')).toBe('庆余年')
    expect(normalizeKeyword('沙丘2：帝国崛起')).toBe('沙丘2 帝国崛起')
    expect(simplifyKeyword('指环王：王者无敌')).toBe('指环王')
    expect(simplifyKeyword('流浪地球3')).toBe('流浪地球')
    expect(simplifyKeyword('三体')).toBe('')
    expect(simplifyKeyword('沙丘2：帝国崛起')).toBe('沙丘2')
  })

  it('request urls follow the protocol-specific rules', () => {
    expect(buildSearchUrl('https://a/api?title={kw}&x=1', '流 浪')).toBe('https://a/api?title=%E6%B5%81%20%E6%B5%AA&x=1')
    expect(buildSearchUrl('https://a/api?kw=zzz', 'q')).toBe('https://a/api?kw=zzz')
    expect(buildSearchUrl('https://a/api', 'q')).toBe('https://a/api?kw=q')
    expect(buildSearchUrl('https://a/api?x=1', 'q')).toBe('https://a/api?x=1&kw=q')
    expect(buildPanSouPostBody('q')).toBe('{"kw":"q","res":"merge","cloud_types":["quark"]}')
    const sse: PanSourceConfig = { id: 's', name: 's', endpoint: 'https://a/w?title={kw}&limit=20', enabled: true, builtin: true, protocol: 'sse', method: 'GET' }
    // SSE 源一字不改
    expect(getUrlFor(sse, 'q')).toBe('https://a/w?title=q&limit=20')
    const json: PanSourceConfig = { ...sse, protocol: 'json', endpoint: 'https://a/api/search' }
    expect(getUrlFor(json, 'q')).toBe('https://a/api/search?kw=q&cloud_types=quark&res=merge')
  })

  it('sorting by time is stable and never overflows', () => {
    const items = [
      makeResource('https://pan.quark.cn/s/aaaa11', '', 'a', '', 's')!,
      makeResource('https://pan.quark.cn/s/bbbb22', '', 'b', '2025-01-02T00:00:00Z', 's')!,
      makeResource('https://pan.quark.cn/s/cccc33', '', 'c', '2025-01-02T00:00:00Z', 's')!,
      makeResource('https://pan.quark.cn/s/dddd44', '', 'd', '2024-12-31', 's')!,
    ]
    expect(sortByTime(items).map((i) => i.shareId)).toEqual(['bbbb22', 'cccc33', 'dddd44', 'aaaa11'])
    const many = Array.from({ length: 200 }, (_, i) => makeResource(`https://pan.quark.cn/s/xxxx${String(i).padStart(3, '0')}`, '', 't', `20${String(10 + (i % 80)).padStart(2, '0')}-01-01`, 's')!)
    expect(many.every((m) => m !== null)).toBe(true)
    expect(() => sortByTime(many)).not.toThrow()
  })

  it('makeResource normalises the url and never emits a bad id', () => {
    expect(makeResource('https://pan.quark.cn/s/abc12345?pwd=zzzz', '', 'T', '', 'src')).toMatchObject({ shareId: 'abc12345', url: 'https://pan.quark.cn/s/abc12345', password: 'ZZZZ' })
    expect(makeResource('https://example.com/x', '', 'T', '', 'src')).toBeNull()
  })
})

describe('protocol parsers', () => {
  it('parses both PanSou JSON shapes and de-duplicates', () => {
    const root = {
      code: 0,
      data: {
        merged_by_type: {
          quark: [
            { url: 'https://pan.quark.cn/s/3a39a26d9e88?pwd=B1LY', password: 'B1LY', note: '🗄 庆余年(两季合集)【4K.高码率】', datetime: '2025-11-26T09:18:08Z' },
            { url: 'https://pan.quark.cn/s/3a39a26d9e88', note: 'duplicate' },
            { url: 'https://example.com/nope' },
          ],
        },
        results: [{ title: '旧版标题', datetime: '2025-01-01T00:00:00Z', links: [{ url: 'https://pan.quark.cn/s/deadbeef01', password: 'wxyz' }, { url: '' }] }],
      },
    }
    const out = parsePanSouJson(root, 'PanSou')
    // 新版 merged_by_type 先、旧版 results[] 后；跨形状按 shareId 去重
    expect(out.map((r) => r.shareId)).toEqual(['3a39a26d9e88', 'deadbeef01'])
    expect(out.find((r) => r.shareId === '3a39a26d9e88')).toMatchObject({ password: 'B1LY', title: '庆余年(两季合集)【4K.高码率】', source: 'PanSou', publishedAt: '2025-11-26T09:18:08Z' })
    expect(out.find((r) => r.shareId === 'deadbeef01')?.title).toBe('旧版标题')
    expect(parsePanSouJson('not json', 'x')).toEqual([])
    expect(parsePanSouJson({ data: 'string' }, 'x')).toEqual([])
  })

  it('parses SSE line json, skipping prompts, [DONE] and escaped slashes', () => {
    const raw = [
      'data: 线路：夸克',
      '',
      'data: {"title":"【电影】霸王别姬.1993","url":"https:\\/\\/pan.quark.cn\\/s\\/24b871794f5d","datetime":"2024-01-03T00:00:00Z","is_type":"quark"}',
      '',
      ': keep-alive comment',
      'data: [DONE]',
      'data: not json at all',
    ].join('\n')
    const out = parseSsePlain(raw, '盘搜 IM')
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ shareId: '24b871794f5d', url: 'https://pan.quark.cn/s/24b871794f5d', title: '【电影】霸王别姬.1993' })
    expect(parseSsePlain('', 'x')).toEqual([])
  })

  it('separates hash entries from plain links', () => {
    const raw = [
      'data: {"title":"a","url":"2K1+xDWukEoK5zT6HE84ymQGfs+Lroi"}',
      'data: {"title":"b","url":"https:\\/\\/pan.quark.cn\\/s\\/plain12345"}',
      'data: {"title":"c","url":""}',
    ].join('\n')
    expect(parseSseHashes(raw)).toEqual([{ hash: '2K1+xDWukEoK5zT6HE84ymQGfs+Lroi', title: 'a', datetime: '' }])
    expect(parseSaveUrl('{"code":200,"data":{"url":"https:\\/\\/pan.quark.cn\\/s\\/abc12345"}}')).toBe('https://pan.quark.cn/s/abc12345')
    expect(parseSaveUrl('bad')).toBe('')
  })

  it('parses yunso Data[] keeping only quark rows', () => {
    const raw = JSON.stringify({
      Data: [
        { ScrName: '霸王别姬(1993)', Scrurl: 'https://pan.xunlei.com/s/VP1jXUjumnppv4yy43DAHI0HA1?pwd=vsnn&', Scrurlname: '迅雷', Scrpass: '' },
        { ScrName: '002.霸王别姬', Scrurl: 'https://pan.quark.cn/s/fe21cad39746?', Scrpass: '', addtime: '1796956306000', Scrurlname: '夸克' },
        { ScrName: 'untyped', Scrurl: 'https://pan.quark.cn/s/abcd5678', Scrurlname: '' },
      ],
    })
    const out = parseYunso(raw, 'yunso')
    expect(out.map((r) => r.shareId)).toEqual(['fe21cad39746', 'abcd5678'])
    expect(out[0].publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/)
  })

  it('millisToIso is pure arithmetic (independent of host timezone)', () => {
    expect(millisToIso('0')).toBe('')
    expect(millisToIso('1796956306000')).toBe('2026-12-11T02:31:46')
    expect(millisToIso('1000')).toBe('1970-01-01T00:00:01')
    expect(millisToIso('not-a-number')).toBe('')
  })

  it('parses server-rendered HTML anchored on share links', () => {
    const html = [
      '<html><script>var x = "https://pan.quark.cn/s/aaaaaaaaaa";</script>',
      '<body><div>首页 | 搜索结果</div>',
      '<div class="t">沙丘2 4K 杜比视界 国语中字 高码率</div>',
      '<a href="https://pan.quark.cn/s/bbbbbbbbbb?pwd=1234">下载</a> 提取码: 9abc',
      '<div>另一部很长的电影标题来这里凑足八个以上的字符长度用来通过最短长度限制</div>',
      '<a href="https://pan.quark.cn/s/cccccccccc">下载</a>',
      '<a href="https://pan.quark.cn/s/bbbbbbbbbb">重复</a>',
      '</body></html>',
    ].join('')
    const out = parsePanHtml(html, '直出站')
    // 与母本一致：链接正则扫全文，<script> 里出现的分享链同样会被收进来
    expect(out.map((r) => r.shareId)).toEqual(['aaaaaaaaaa', 'bbbbbbbbbb', 'cccccccccc'])
    // 链接自带的 pwd 优先于正文提取码
    expect(out[1].password).toBe('1234')
    // 与母本一致：标题取链接前 240 字符的可见文本，按分隔符切段后挑长度适中的一段
    expect(out[1].title).toBe('搜索结果 沙丘2 4K 杜比视界 国语中字 高码率 <a href="')
    expect(out[1].badges).toEqual(['4K', '杜比视界', '国语中字'])
    // <script> 里的链：窗口里只有脚本残片，标题回落为这段残片（与母本取法一致）
    expect(out[0].title).toBe('var x = "')
    expect(parsePanHtml('<html>nothing here</html>', 'x')).toEqual([])
  })

  it('hash candidates are scored so decrypt slots go to likely real films', () => {
    expect(hashScore('沙丘2 4K 蓝光 中字')).toBeGreaterThan(hashScore('有声书合集'))
    expect(resourceFromDecryptedHash({ hash: 'h', title: '沙丘2', datetime: '' }, 'https://pan.quark.cn/s/abcd1234', 's')?.shareId).toBe('abcd1234')
    expect(resourceFromDecryptedHash({ hash: 'h', title: '电子书', datetime: '' }, 'https://pan.quark.cn/s/abcd1234', 's')).toBeNull()
    expect(resourceFromDecryptedHash({ hash: 'h', title: 'x', datetime: '' }, '', 's')).toBeNull()
  })
})

/* ============================ 聚合排序 ============================ */

describe('rankAndDedupe', () => {
  const res = (id: string, title: string, badges: string[] = [], password = ''): PanResource => {
    const r = makeResource(`https://pan.quark.cn/s/${id}`, '', title, '', 's')
    if (r === null) {
      throw new Error(`bad test id: ${id}`)
    }
    return { ...r, badges, password }
  }

  it('slow source results are merged, not dropped', () => {
    const fast = Array.from({ length: 5 }, (_, i) => res(`fast${String(i).padStart(4, '0')}`, `沙丘 资源${i}`))
    const slow = Array.from({ length: 20 }, (_, i) => res(`slow${String(i).padStart(4, '0')}`, `沙丘 慢源${i}`))
    expect(rankAndDedupe('沙丘', [fast, slow])).toHaveLength(25)
  })

  it('prefers high definition, then title fit; penalises compilations; stable on ties', () => {
    const plain = res('plain0001', '沙丘')
    const uhd = res('uhd000002', '沙丘 合集', ['4K', '合集'])
    const pack = res('pack00003', '二十部电影合集含沙丘', ['合集'])
    const out = rankAndDedupe('沙丘', [[plain, uhd, pack]])
    expect(out[0].shareId).toBe('uhd000002')
    expect(out[out.length - 1].shareId).toBe('pack00003')
  })

  it('de-duplicates across sources and filters non-video again', () => {
    const dup = res('dup000001', '沙丘')
    const ebook = res('ebook00002', '沙丘 电子书 pdf')
    const out = rankAndDedupe('沙丘', [[dup], [dup, ebook]])
    expect(out.map((r) => r.shareId)).toEqual(['dup000001'])
  })

  it('caps the total at 60', () => {
    const many = Array.from({ length: 100 }, (_, i) => res(`item${String(i).padStart(4, '0')}`, `片${i}`))
    expect(rankAndDedupe('片', [many])).toHaveLength(60)
  })
})

/* ============================ 引擎（虚拟时钟 + 假传输） ============================ */

interface Script {
  host: string
  respond: (hit: number) => { status: number; body: string }
  /** 该请求在虚拟时钟里要经过多少毫秒才返回 */
  delayMs?: number
}

function rig(scripts: Script[], sources: PanSourceConfig[] = [...DEFAULT_PAN_SOURCES]) {
  let now = 500000
  const sleeps: number[] = []
  const hits = new Map<string, number>()
  const timers: Array<{ id: number; at: number; fn: () => void }> = []
  let nextTimerId = 1
  const setTimer = (fn: () => void, ms: number): number => {
    const id = nextTimerId
    nextTimerId++
    timers.push({ id, at: now + Math.max(0, ms), fn })
    return id
  }
  const clearTimer = (id: number): void => {
    const i = timers.findIndex((t) => t.id === id)
    if (i >= 0) {
      timers.splice(i, 1)
    }
  }
  /** 推进虚拟时间，按到期顺序触发定时器 */
  const fire = async (ms: number): Promise<void> => {
    const target = now + ms
    for (;;) {
      timers.sort((a, b) => a.at - b.at)
      const t = timers[0]
      if (t === undefined || t.at > target) {
        now = target
        return
      }
      timers.shift()
      now = Math.max(now, t.at)
      t.fn()
      // 让定时器回调引发的 promise 链先跑一步
      for (let i = 0; i < 5; i++) {
        await Promise.resolve()
      }
    }
  }
  const transport: PanTransport = {
    send: async (req) => {
      // 脚本 host 可以带路径（如解密接口），按"请求 URL 以脚本 host 开头"匹配
      const s = scripts.find((x) => req.url.indexOf(x.host) === 0) ?? scripts.find((x) => req.url.indexOf(`https://${x.host}`) === 0)
      const key = s === undefined ? req.url : s.host
      const n = (hits.get(key) ?? 0) + 1
      hits.set(key, n)
      if (s === undefined) {
        return { status: 404, body: 'no route' }
      }
      if (s.delayMs !== undefined) {
        await new Promise<void>((resolve) => {
          setTimer(resolve, s.delayMs)
        })
      }
      return s.respond(n)
    },
  }
  const engine = new PanSearchEngine({
    transport,
    sources: () => sources,
    clock: () => now,
    random: () => 0,
    delayFn: (ms) => new Promise<void>((resolve) => {
      sleeps.push(ms)
      setTimer(resolve, ms)
    }),
    setTimer,
    clearTimer,
  })
  return { engine, clock: () => now, fire, sleeps, hits, timers }
}

const sseBody = (rows: Array<{ id: string; title: string }>): string =>
  rows.map((r) => `data: {"title":"${r.title}","url":"https://pan.quark.cn/s/${r.id}","datetime":"2025-01-01T00:00:00Z"}\n`).join('\n')
const jsonBody = (rows: Array<{ id: string; title: string }>): string =>
  JSON.stringify({ code: 0, data: { merged_by_type: { quark: rows.map((r) => ({ url: `https://pan.quark.cn/s/${r.id}`, note: r.title, datetime: '2025-01-02T00:00:00Z' })) } } })

const only = (id: string): PanSourceConfig[] => DEFAULT_PAN_SOURCES.filter((s) => s.id === id).map((s) => ({ ...s, enabled: true }))

type Rig = ReturnType<typeof rig>

/** 让一个依赖虚拟定时器的 promise 跑完：没有进展就推进到下一个到期定时器 */
async function run<T>(r: Rig, p: Promise<T>): Promise<T> {
  let settled = false
  let value: T | undefined = undefined
  let error: unknown = undefined
  p.then(
    (v) => {
      settled = true
      value = v
    },
    (e) => {
      settled = true
      error = e
    },
  )
  for (let guard = 0; guard < 100000; guard++) {
    // 让微任务队列彻底排空（真实宏任务让出），再去看有没有定时器到期
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0)
    })
    if (settled) {
      if (error !== undefined) {
        throw error
      }
      return value as T
    }
    r.timers.sort((a, b) => a.at - b.at)
    const next = r.timers[0]
    if (next !== undefined) {
      await r.fire(next.at - r.clock())
    }
  }
  throw new Error('run() did not settle')
}

async function collect(r: Rig, q: string, force = false): Promise<Array<{ count: number; items: number; stats: string[] }>> {
  const frames: Array<{ count: number; items: number; stats: string[] }> = []
  await run(r, (async (): Promise<void> => {
    for await (const f of r.engine.searchFlow(q, force)) {
      frames.push({ count: f.searchingCount, items: f.items.length, stats: f.sources.map((s) => `${s.id}:${s.ok ? s.count : 'x'}`) })
    }
  })())
  return frames
}

async function searchAll(r: Rig, q: string, force = false): Promise<Awaited<ReturnType<PanSearchEngine['search']>>> {
  return run(r, r.engine.search(q, force))
}

describe('streaming aggregation engine', () => {
  it('emits a starting frame, intermediate frames as sources land, then one final frame', async () => {
    const r = rig([
      { host: 'api.pansou.io', respond: () => ({ status: 200, body: jsonBody([{ id: 'json01', title: '霸王别姬 4K' }]) }) },
      { host: 'www.pansou.im', respond: () => ({ status: 200, body: sseBody([{ id: 'sse01', title: '霸王别姬' }, { id: 'sse02', title: '霸王别姬 2' }]) }), delayMs: 50 },
    ], [...only('pansou-io'), ...only('pansou-im')])
    const frames = await collect(r, '霸王别姬')
    expect(frames[0]).toEqual({ count: 2, items: 0, stats: [] })
    expect(frames.map((f) => f.items)).toEqual([0, 1, 3])
    expect(frames[frames.length - 1].count).toBe(0)
  })

  it('a slow source is never cut as long as it answers within the deadline', async () => {
    const r = rig([
      { host: 'api.pansou.io', respond: () => ({ status: 200, body: jsonBody([{ id: 'json01', title: '霸王别姬' }]) }) },
      { host: 'www.pansou.im', respond: () => ({ status: 200, body: sseBody(Array.from({ length: 20 }, (_, i) => ({ id: `slow${String(i).padStart(4, '0')}`, title: `霸王别姬 ${i}` }))) }), delayMs: 8000 },
    ], [...only('pansou-io'), ...only('pansou-im')])
    const frames = await collect(r, '霸王别姬')
    expect(frames[frames.length - 1].items).toBe(21)
  })

  it('a source that exceeds the deadline is reported as timed out and the others still show', async () => {
    const r = rig([
      { host: 'api.pansou.io', respond: () => ({ status: 200, body: jsonBody([{ id: 'json01', title: '霸王别姬' }]) }) },
      { host: 'www.pansou.im', respond: () => ({ status: 200, body: sseBody([{ id: 'late0001', title: 'too late' }]) }), delayMs: PAN_SOURCE_TIMEOUT_MS + 5000 },
    ], [...only('pansou-io'), ...only('pansou-im')])
    const frames = await collect(r, '霸王别姬')
    const last = frames[frames.length - 1]
    expect(last.items).toBe(1)
    expect(last.stats).toContain('pansou-im:x')
  })

  it('only results are cached; an empty outcome is not', async () => {
    let empty = true
    const r = rig([{ host: 'api.pansou.io', respond: () => ({ status: 200, body: empty ? JSON.stringify({ code: 0, data: { merged_by_type: { quark: [] } } }) : jsonBody([{ id: 'json01', title: '霸王别姬' }]) }) }], only('pansou-io'))
    expect((await collect(r, '霸王别姬'))[1].items).toBe(0)
    empty = false
    expect((await collect(r, '霸王别姬'))[1].items).toBe(1)
    const frames = await collect(r, '霸王别姬')
    expect(frames).toHaveLength(1)
    expect(frames[0].items).toBe(1)
    expect(r.hits.get('api.pansou.io')).toBe(2)
  })

  it('a 403 cools only that source while the others keep answering', async () => {
    const r = rig([
      { host: 'api.pansou.io', respond: () => ({ status: 403, body: 'forbidden' }) },
      { host: 'www.pansou.im', respond: () => ({ status: 200, body: sseBody([{ id: 'sse01', title: '霸王别姬' }]) }) },
    ], [...only('pansou-io'), ...only('pansou-im')])
    const first = await collect(r, '霸王别姬', true)
    expect(first[first.length - 1].stats).toContain('pansou-io:x')
    expect(first[first.length - 1].items).toBe(1)
    expect(r.engine.coolingCount()).toBe(1)
    // 冷却期间：该源不发请求，并在 stats 里标 cooled
    const hitsBefore = r.hits.get('api.pansou.io') ?? 0
    const second = await searchAll(r,'霸王别姬', true)
    expect(r.hits.get('api.pansou.io')).toBe(hitsBefore)
    expect(second.sources.find((s) => s.id === 'pansou-io')?.cooled).toBe(true)
    // 冷却到期后恢复
    await r.fire(PAN_COOLDOWN_MS + 1)
    expect(r.engine.coolingCount()).toBe(0)
    const third = await searchAll(r,'霸王别姬', true)
    expect(third.sources.find((s) => s.id === 'pansou-io')?.cooled).toBe(false)
  })

  it('a transient 502 is retried once before being treated as a failure', async () => {
    const r = rig([{ host: 'api.pansou.io', respond: (hit) => (hit === 1 ? { status: 502, body: 'bad gateway' } : { status: 200, body: jsonBody([{ id: 'json01', title: '霸王别姬' }]) }) }], only('pansou-io'))
    const last = (await collect(r, '霸王别姬'))[1]
    expect(last.items).toBe(1)
    expect(r.hits.get('api.pansou.io')).toBe(2)
    expect(r.sleeps).toContain(800)
  })

  it('a POST source falling back to GET is serial, never parallel', async () => {
    const r = rig([{ host: 'so.252035.xyz', respond: (hit) => (hit === 1 ? { status: 405, body: '' } : { status: 200, body: jsonBody([{ id: 'json01', title: '霸王别姬' }]) }) }], only('pansou'))
    const last = (await collect(r, '霸王别姬'))[1]
    expect(last.items).toBe(1)
    expect(r.hits.get('so.252035.xyz')).toBe(2)
  })

  it('when the full keyword yields nothing a simplified keyword is retried', async () => {
    // 第一次（完整词）返回空，第二次（精简词）返回结果
    let call = 0
    const t2 = rig([{
      host: 'api.pansou.io',
      respond: () => {
        call++
        return { status: 200, body: call === 1 ? JSON.stringify({ code: 0, data: { merged_by_type: { quark: [] } } }) : jsonBody([{ id: 'json01', title: '指环王' }]) }
      },
    }], only('pansou-io'))
    const last = (await collect(t2, '指环王：王者无敌'))[1]
    expect(last.items).toBe(1)
    expect(call).toBe(2)
  })

  it('an all-cooled search returns immediately with cooled stats', async () => {
    const r = rig([{ host: 'api.pansou.io', respond: () => ({ status: 429, body: '' }) }], only('pansou-io'))
    await searchAll(r,'霸王别姬', true)
    const hits = r.hits.get('api.pansou.io') ?? 0
    const res = await searchAll(r,'霸王别姬', true)
    expect(res.items).toEqual([])
    expect(res.sources[0].cooled).toBe(true)
    expect(r.hits.get('api.pansou.io')).toBe(hits)
  })

  it('sse_hash decrypts at most the top candidates through the save_url endpoint', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ title: `沙丘 ${i} ${i % 2 === 0 ? '4K' : ''}`, url: `hash-${i}` }))
    const body = rows.map((x) => `data: ${JSON.stringify({ title: x.title, url: x.url, datetime: '2025-01-01T00:00:00Z' })}\n`).join('\n')
    const r = rig([
      { host: 'pansou.top/api/other/web_search', respond: () => ({ status: 200, body }) },
      { host: 'pansou.top/api/other/save_url', respond: (hit) => ({ status: 200, body: JSON.stringify({ data: { url: `https://pan.quark.cn/s/dec${String(hit).padStart(4, '0')}` } }) }) },
    ], only('pansou-top'))
    const last = (await collect(r, '沙丘'))[1]
    expect(last.items).toBe(15)
    expect(r.hits.get('pansou.top/api/other/save_url')).toBe(15)
    // 4K 候选优先占用解密名额
    const res = await searchAll(r,'沙丘', true)
    expect(res.items.slice(0, 15).every((i) => /dec/.test(i.shareId))).toBe(true)
  })

  it('a network failure is folded into a failed stat, never thrown', async () => {
    const engine = new PanSearchEngine({
      transport: { send: async () => { throw new Error('ECONNRESET') } },
      sources: () => only('pansou-io'),
      clock: () => 1,
    })
    const res = await engine.search('霸王别姬')
    expect(res.items).toEqual([])
    expect(res.sources[0].ok).toBe(false)
    expect(res.sources[0].error).toBe('网络连接异常')
    expect(engine.stats()).toEqual({ all: 1, enabled: 1, cached: 0 })
  })

  it('an empty keyword does nothing', async () => {
    const r = rig([])
    const res = await searchAll(r,'   ')
    expect(res.query).toBe('')
    expect(res.items).toEqual([])
  })
})
