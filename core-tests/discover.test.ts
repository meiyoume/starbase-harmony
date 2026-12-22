import { describe, it, expect } from 'vitest'
import {
  DOUBAN_CATEGORIES, DOUBAN_PAGE_LIMIT, doubanUrlOf, doubanYearOf, doubanScoreBadge, doubanRefererFor, doubanFilterForHome,
  parseDouban, parseDoubanSubjects, parseDoubanChart, parseDoubanJson, serializeDoubanCache, parseDoubanCache,
} from '../core/src/main/ets/discover/douban-parser'
import {
  DoubanDiscoverRepository, DoubanError, doubanHttpMessage, doubanDiskFileOf,
  DOUBAN_MEM_TTL_MS, DOUBAN_DISK_TTL_MS,
} from '../core/src/main/ets/discover/douban-repository'

const SUBJECTS = JSON.stringify({
  subjects: [
    { id: '37154591', title: '浪浪山小妖怪', rate: '7.6', url: 'https://movie.douban.com/subject/37154591/', cover: 'https://img2.doubanio.com/a.jpg', cover_x: 6000, cover_y: 8888, is_new: false, playable: false, episodes_info: '' },
    { id: '36318608', title: '庆余年第二季', rate: 7.1, cover: 'https://img3.doubanio.com/b.jpg', episodes_info: '全36集' },
    { id: '37154591', title: '重复条目', rate: '9.9' },
    { id: '', title: '没有 id' },
    { title: '没有标题', rate: '8.0' },
  ],
})

const CHART = JSON.stringify([
  { id: '1292052', title: '肖申克的救赎', cover_url: 'https://img3.doubanio.com/c.jpg', url: 'https://movie.douban.com/subject/1292052/', actors: ['蒂姆·罗宾斯'], release_date: '1994-09-10', regions: ['美国'], types: ['犯罪', '剧情'], score: '9.7', vote_count: 3371885, rank: 1 },
  { id: 'new001', title: '未上映新片', cover_url: '', release_date: '', regions: [], types: [], score: '', vote_count: null, rank: 2 },
  { id: 42, title: 12345, score: 8, vote_count: '12', release_date: '2020' },
])

describe('douban parser', () => {
  it('exposes the eight public categories with the documented urls', () => {
    expect(DOUBAN_CATEGORIES.map((c) => c.id)).toEqual(['acclaim', 'movie', 'tv', 'anime', 'show', 'new_movie', 'us_tv', 'jp_kr'])
    expect(DOUBAN_PAGE_LIMIT).toBe(18)
    expect(doubanUrlOf('acclaim')).toBe('https://movie.douban.com/j/chart/top_list?type=11&interval_id=100:90&action=&start=0&limit=18')
    expect(doubanUrlOf('acclaim', 18)).toContain('start=18')
    expect(doubanUrlOf('acclaim', -5)).toContain('start=0')
    expect(doubanUrlOf('movie')).toBe('https://movie.douban.com/j/search_subjects?type=movie&tag=%E7%83%AD%E9%97%A8&page_limit=18&page_start=0')
    expect(doubanUrlOf('tv')).toContain('type=tv&tag=%E7%83%AD%E9%97%A8')
    expect(doubanUrlOf('anime')).toContain('tag=%E5%8A%A8%E7%94%BB')
    expect(doubanUrlOf('show')).toContain('type=tv&tag=%E7%BB%BC%E8%89%BA')
    expect(doubanUrlOf('new_movie')).toContain('tag=%E6%9C%80%E6%96%B0')
    expect(doubanUrlOf('us_tv')).toContain('tag=%E7%BE%8E%E5%89%A7')
    expect(doubanUrlOf('jp_kr')).toContain('tag=%E9%9F%A9%E5%89%A7')
    expect(doubanUrlOf('nope')).toBe('')
  })

  it('parses search_subjects with tolerant fields and de-duplicates by id', () => {
    const out = parseDouban('tv', SUBJECTS)
    expect(out.map((i) => i.id)).toEqual(['37154591', '36318608'])
    expect(out[0]).toEqual({
      id: '37154591', title: '浪浪山小妖怪', score: 7.6, votes: 0, year: '', region: '', genres: [],
      poster: 'https://img2.doubanio.com/a.jpg', url: 'https://movie.douban.com/subject/37154591/',
    })
    // 剧集没有年份字段：只能从 episodes_info / 标题里抠 4 位年份；「全36集」不够 4 位
    expect(out[1].year).toBe('')
    expect(out[1].poster).toBe('https://img3.doubanio.com/b.jpg')
  })

  it('parses the chart top list with full fields', () => {
    const out = parseDoubanChart(parseDoubanJson(CHART))
    expect(out[0]).toEqual({
      id: '1292052', title: '肖申克的救赎', score: 9.7, votes: 3371885, year: '1994', region: '美国',
      genres: ['犯罪', '剧情'], poster: 'https://img3.doubanio.com/c.jpg', url: 'https://movie.douban.com/subject/1292052/',
    })
    // 空评分 / null 票数 → 0
    expect(out[1].score).toBe(0)
    expect(out[1].votes).toBe(0)
    // 数字 id、数字标题、字符串票数
    expect(out[2]).toMatchObject({ id: '42', title: '12345', score: 8, votes: 12, year: '2020' })
  })

  it('falls back to an empty list on html / blank / malformed bodies', () => {
    for (const bad of ['', '   ', '<html>Blocked</html>', '{not json', 'null']) {
      expect(parseDouban('movie', bad)).toEqual([])
    }
    expect(parseDoubanJson('{"a":1}')).toEqual({ a: 1 })
    expect(parseDoubanSubjects({ subjects: 'nope' })).toEqual([])
    expect(parseDoubanSubjects([1, 2])).toEqual([])
  })

  it('acclaim filters unscored entries; other categories keep them', () => {
    const items = parseDoubanChart(parseDoubanJson(CHART))
    expect(doubanFilterForHome('acclaim', items).map((i) => i.id)).toEqual(['1292052', '42'])
    expect(doubanFilterForHome('top', items)).toHaveLength(2)
    expect(doubanFilterForHome('anime', items)).toHaveLength(3)
  })

  it('year, score badge and referer rules', () => {
    expect(doubanYearOf(['全36集', '庆余年 第二季 2024'])).toBe('2024')
    expect(doubanYearOf(['nothing'])).toBe('')
    expect(doubanYearOf([])).toBe('')
    expect(doubanScoreBadge(9.7)).toBe('9.7')
    expect(doubanScoreBadge(8)).toBe('8.0')
    expect(doubanScoreBadge(0)).toBeNull()
    expect(doubanScoreBadge(-1)).toBeNull()
    expect(doubanRefererFor('img3.doubanio.com')).toBe('https://movie.douban.com/')
    expect(doubanRefererFor('IMG1.DOUBANIO.COM')).toBe('https://movie.douban.com/')
    expect(doubanRefererFor('example.com')).toBeNull()
  })

  it('cache entries survive a serialize / parse round trip', () => {
    const items = parseDoubanChart(parseDoubanJson(CHART))
    const entry = { at: 1700000000000, items }
    const back = parseDoubanCache(serializeDoubanCache(entry))
    expect(back).toEqual(entry)
    expect(parseDoubanCache('broken')).toBeNull()
    expect(parseDoubanCache('{"at":1,"items":[]}')).toBeNull()
    expect(parseDoubanCache('{"at":1,"items":[{"title":"no id"}]}')).toBeNull()
  })
})

/* ============================ 仓库：双层缓存 ============================ */

function rigDisk() {
  const disk = new Map<string, string>()
  const writes: string[] = []
  const removes: string[] = []
  return {
    disk, writes, removes,
    readDisk: async (key: string): Promise<string> => disk.get(key) ?? '',
    writeDisk: async (key: string, text: string): Promise<void> => {
      writes.push(key)
      disk.set(key, text)
    },
    removeDisk: async (key: string): Promise<void> => {
      removes.push(key)
      disk.delete(key)
    },
  }
}

function rig() {
  let now = 1_700_000_000_000
  const d = rigDisk()
  let body = SUBJECTS
  let status = 200
  const calls: string[] = []
  const headers: Array<Record<string, string>> = []
  const repo = new DoubanDiscoverRepository({
    fetch: async (url, h) => {
      calls.push(url)
      headers.push({ ...h })
      return { status, body }
    },
    readDisk: d.readDisk,
    writeDisk: d.writeDisk,
    removeDisk: d.removeDisk,
    clock: () => now,
  })
  return {
    repo, calls, headers, ...d,
    setBody: (b: string) => { body = b },
    setStatus: (s: number) => { status = s },
    advance: (ms: number) => { now += ms },
    now: () => now,
  }
}

describe('douban repository', () => {
  it('sends the referer rule on every request and caches both layers', async () => {
    const r = rig()
    const first = await r.repo.load('tv')
    expect(first.cached).toBe(false)
    expect(first.items).toHaveLength(2)
    // 是否还有下一页看"原始条数是否满页"（18 条），不是看过滤后的条数
    expect(first.hasMore).toBe(false)
    expect(r.headers[0]['Referer']).toBe('https://movie.douban.com/')
    expect(r.headers[0]['Accept']).toBe('application/json, text/plain, */*')
    expect(r.writes).toEqual([doubanDiskFileOf('tv')])
    expect(r.disk.has('douban_discover_tv.json')).toBe(true)
    // 第二次：内存命中，0 请求
    const second = await r.repo.load('tv')
    expect(second.cached).toBe(true)
    expect(r.calls).toHaveLength(1)
    expect(r.repo.stats()).toBe(1)
  })

  it('a full page reports that there is more to load', async () => {
    const r = rig()
    const rows = Array.from({ length: DOUBAN_PAGE_LIMIT }, (_, i) => ({ id: `id${i}`, title: `片${i}`, rate: '8.0' }))
    r.setBody(JSON.stringify({ subjects: rows }))
    const load = await r.repo.load('movie')
    expect(load.hasMore).toBe(true)
    expect(load.items).toHaveLength(DOUBAN_PAGE_LIMIT)
    // 缓存命中后按"半页以上"推断还有下一页
    expect((await r.repo.load('movie')).hasMore).toBe(true)
  })

  it('a memory hit expires after 30 minutes and refetches', async () => {
    const r = rig()
    await r.repo.load('tv')
    r.advance(DOUBAN_MEM_TTL_MS - 1)
    expect((await r.repo.load('tv')).cached).toBe(true)
    r.advance(2)
    expect((await r.repo.load('tv')).cached).toBe(false)
    expect(r.calls).toHaveLength(2)
  })

  it('a disk hit (second cold start) is returned and back-fills memory', async () => {
    const r = rig()
    await r.repo.load('tv')
    // 新进程：只剩磁盘
    const fresh = new DoubanDiscoverRepository({
      fetch: async () => { throw new Error('should not fetch') },
      readDisk: r.readDisk, writeDisk: r.writeDisk, removeDisk: r.removeDisk, clock: r.now,
    })
    const load = await fresh.load('tv')
    expect(load.cached).toBe(true)
    expect(load.items).toHaveLength(2)
    expect(fresh.stats()).toBe(1)
    expect(doubanDiskFileOf('tv_p18')).toBe('douban_discover_tv_p18.json')
  })

  it('an expired disk entry is refetched; pages use their own cache key', async () => {
    const r = rig()
    await r.repo.loadPage('tv', 18)
    expect(r.calls[0]).toContain('page_start=18')
    r.advance(DOUBAN_DISK_TTL_MS + 1)
    const load = await r.repo.loadPage('tv', 18)
    expect(load.cached).toBe(false)
    expect(r.calls).toHaveLength(2)
    await r.repo.loadPage('tv', 18)
    expect(r.calls).toHaveLength(2)
  })

  it('a network failure falls back to the stale disk entry', async () => {
    const r = rig()
    await r.repo.load('tv')
    r.advance(DOUBAN_DISK_TTL_MS + 1)
    r.setStatus(418)
    const load = await r.repo.load('tv')
    expect(load).toMatchObject({ cached: true, stale: true, failed: false })
    expect(load.items).toHaveLength(2)
  })

  it('without any cache a failure throws a DoubanError carrying the friendly message', async () => {
    const r = rig()
    r.setStatus(403)
    await expect(r.repo.load('tv')).rejects.toBeInstanceOf(DoubanError)
    try {
      await r.repo.load('tv', true)
    } catch (e) {
      expect((e as DoubanError).message).toBe('豆瓣暂时限制访问（HTTP 403）')
      expect((e as DoubanError).status).toBe(403)
    }
    expect(doubanHttpMessage(429)).toBe('请求太频繁（HTTP 429）')
    expect(doubanHttpMessage(503)).toBe('豆瓣服务异常（HTTP 503）')
    expect(doubanHttpMessage(404)).toBe('豆瓣返回 HTTP 404')
  })

  it('an empty body marks the first page as failed and is never cached', async () => {
    const r = rig()
    r.setBody('<html>rate limited</html>')
    const load = await r.repo.load('tv')
    expect(load).toEqual({ items: [], cached: false, stale: false, failed: true, hasMore: false })
    expect(r.writes).toEqual([])
    expect((await r.repo.loadPage('tv', 18)).failed).toBe(false)
  })

  it('force skips both layers', async () => {
    const r = rig()
    await r.repo.load('tv')
    const load = await r.repo.load('tv', true)
    expect(load.cached).toBe(false)
    expect(r.calls).toHaveLength(2)
  })

  it('a corrupt disk cache is removed instead of failing', async () => {
    const r = rig()
    r.disk.set(doubanDiskFileOf('tv'), '{broken')
    const load = await r.repo.load('tv')
    expect(load.cached).toBe(false)
    expect(load.items).toHaveLength(2)
    expect(r.removes).toEqual([doubanDiskFileOf('tv')])
  })

  it('blank categories and unknown ids do nothing harmful', async () => {
    const r = rig()
    expect(await r.repo.load('  ')).toEqual({ items: [], cached: false, stale: false, failed: false, hasMore: false })
    expect(await r.repo.load('nope')).toEqual({ items: [], cached: false, stale: false, failed: true, hasMore: false })
    expect(r.calls).toEqual([])
  })

  it('acclaim entries are filtered before caching', async () => {
    const r = rig()
    r.setBody(CHART)
    const load = await r.repo.load('acclaim')
    expect(load.items.map((i) => i.id)).toEqual(['1292052', '42'])
    const cached = parseDoubanCache(r.disk.get(doubanDiskFileOf('acclaim')) ?? '')
    expect(cached?.items).toHaveLength(2)
  })
})
