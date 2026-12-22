import { describe, it, expect } from 'vitest'
import {
  parseLiveList, parseLiveJson, isStaleLiveUrl, demoteStaleLines, liveSourceKindOf, liveFlipTarget, LIVE_MAX_LINES, type RawChannel,
} from '../core/src/main/ets/live/live-parser'
import {
  liveStableId, liveHeadersOf, toLiveChannels, liveGroupsFrom, liveVisibleIn, liveAllChannels, liveTotalVisible, liveFavoriteCount,
  liveTabNames, liveStep, liveChannelById, CCTV_CHANNELS, cctvLiveUrl, cctvNameOf, cctvSlugOf, isCctvPageUrl, cctvSlugFromPageUrl,
  validateSourceUrl, isValidSourceUrl, type LiveCatalog, type LiveChannel,
} from '../core/src/main/ets/live/live-models'

const TXT = [
  '央视频道,#genre#',
  'CCTV-1,http://a/cctv1.m3u8',
  'CCTV-1,http://b/cctv1-mirror.m3u8',
  'CCTV-2,http://a/cctv2.m3u8#http://b/cctv2-2.m3u8',
  'CCTV-2,http://b/cctv2-2.m3u8',
  '卫视,#genre#',
  '湖南卫视\thttp://a/hntv.m3u8',
  '浙江卫视,http://a/zjtv.flv$线路一',
  '裸地址行 http://a/nameless.m3u8',
  '定制,http://a/custom.m3u8|User-Agent=UA1&Referer=http://r1/',
  '定制,http://a/custom2.m3u8|Referer=http://r2/',
].join('\n')

const M3U = [
  '#EXTM3U',
  '#EXTINF:-1 tvg-id="cctv1" group-title="央视频道",CCTV-1 综合',
  'http://m/cctv1.m3u8',
  '#EXTINF:-1 group-title="央视频道",CCTV-1 综合',
  'http://m/cctv1-b.m3u8',
  '#EXTINF:-1 group-title="央视频道" http-user-agent="M3U-UA",CCTV-2',
  'http://m/cctv2.m3u8',
  '#EXTVLCOPT:http-referer=http://vlc-ref/',
  '#EXTINF:-1 tvg-name="x" ,只有 VLC 头的台',
  'http://m/vlc.m3u8',
  '#EXTINF:-1 ,下一条不该继承 VLC 头',
  'http://m/novlc.m3u8',
  '#EXTINF:-1 group-title="测试组",单条台',
  'http://m/solo.m3u8',
].join('\n')

const channel = (group: string, name: string, n = 1): LiveChannel => ({
  id: liveStableId(group, name), name, group,
  lines: Array.from({ length: n }, (_, i) => ({ url: `http://x/${name}-${i}.m3u8`, headers: {} })),
  logo: '', ksRoomId: '',
})

function catalog(groups: Array<{ name: string; channels: LiveChannel[] }>, favorites: string[] = [], hidden: string[] = []): LiveCatalog {
  return { groups, favorites: new Set(favorites), hidden: new Set(hidden) }
}

describe('live list parser', () => {
  it('parses tvbox txt: genre groups, tab separators, mirrors and same-name merge', () => {
    const out = parseLiveList(TXT)
    const cctv1 = out.find((c) => c.name === 'CCTV-1')!
    expect(cctv1.group).toBe('央视频道')
    // 同名同组的三条线合成一个台
    expect(cctv1.url).toBe('http://a/cctv1.m3u8')
    expect(cctv1.alts.map((l) => l.url)).toEqual(['http://b/cctv1-mirror.m3u8'])
    const cctv2 = out.find((c) => c.name === 'CCTV-2')!
    expect([cctv2.url, ...cctv2.alts.map((l) => l.url)]).toEqual(['http://a/cctv2.m3u8', 'http://b/cctv2-2.m3u8'])
    // 制表符分隔
    expect(out.find((c) => c.name === '湖南卫视')).toMatchObject({ group: '卫视', url: 'http://a/hntv.m3u8' })
    // `$线路名` 后缀被剥掉
    expect(out.find((c) => c.name === '浙江卫视')?.url).toBe('http://a/zjtv.flv')
    // 裸地址行：名字从地址里猜
    expect(out.find((c) => c.name === 'nameless')?.group).toBe('卫视')
  })

  it('keeps per-line headers separate and strips them from the url', () => {
    const out = parseLiveList(TXT)
    const custom = out.filter((c) => c.name === '定制')
    expect(custom).toHaveLength(1)
    expect(custom[0].url).toBe('http://a/custom.m3u8')
    expect(custom[0].headers).toEqual({ 'User-Agent': 'UA1', Referer: 'http://r1/' })
    expect(custom[0].alts[0]).toEqual({ url: 'http://a/custom2.m3u8', headers: { Referer: 'http://r2/' } })
  })

  it('parses m3u with group-title, extinf ua and single-shot vlc options', () => {
    const out = parseLiveList(M3U)
    const cctv1 = out.find((c) => c.name === 'CCTV-1 综合')!
    expect(cctv1.group).toBe('央视频道')
    expect([cctv1.url, ...cctv1.alts.map((l) => l.url)]).toEqual(['http://m/cctv1.m3u8', 'http://m/cctv1-b.m3u8'])
    expect(out.find((c) => c.name === 'CCTV-2')?.headers['User-Agent']).toBe('M3U-UA')
    // #EXTVLCOPT 只作用于紧随其后的一条
    expect(out.find((c) => c.name === '只有 VLC 头的台')?.headers['Referer']).toBe('http://vlc-ref/')
    expect(out.find((c) => c.name === '下一条不该继承 VLC 头')?.headers).toEqual({})
    expect(out.find((c) => c.name === '单条台')?.group).toBe('测试组')
  })

  it('a txt list that starts with #EXTM3U is still treated as txt', () => {
    const out = parseLiveList(['#EXTM3U', '分组,#genre#', '台,http://a/tv.m3u8'].join('\n'))
    expect(out).toEqual([{ name: '台', group: '分组', url: 'http://a/tv.m3u8', alts: [], ua: '', referer: '', origin: '', headers: {} }])
  })

  it('setting lines are single-shot and are cleared at group boundaries', () => {
    // 与母本一致：设置行只作用于紧随其后的一条地址；分组行会清掉之前的设置行
    const out = parseLiveList([
      'ua=UA-ONE',
      '台一,http://a/1.m3u8',
      '台二,http://a/2.m3u8',
      '分组,#genre#',
      'referer=http://r/',
      '台三,http://a/3.m3u8',
      '台四,http://a/4.m3u8',
    ].join('\n'))
    expect(out.find((c) => c.name === '台一')?.headers).toEqual({ 'User-Agent': 'UA-ONE' })
    expect(out.find((c) => c.name === '台二')?.headers).toEqual({})
    expect(out.find((c) => c.name === '台三')?.headers).toEqual({ Referer: 'http://r/' })
    expect(out.find((c) => c.name === '台四')?.headers).toEqual({})
  })

  it('a setting line placed before a group line does not survive the boundary', () => {
    const out = parseLiveList([
      'ua=UA-LIST',
      'referer=http://list-ref/',
      'A组,#genre#',
      '台一,http://a/1.m3u8',
    ].join('\n'))
    expect(out.find((c) => c.name === '台一')?.headers).toEqual({})
  })

  it('caps lines per channel and rejects junk lines', () => {
    const many = Array.from({ length: 12 }, (_, i) => `台,http://a/${i}.m3u8`).join('\n')
    const c = parseLiveList(many)[0]
    expect([c.url, ...c.alts.map((l) => l.url)]).toHaveLength(LIVE_MAX_LINES)
    expect(parseLiveList('')).toEqual([])
    expect(parseLiveList('没有地址的行')).toEqual([])
    expect(parseLiveList('台,not-a-url')).toEqual([])
    expect(parseLiveList('台,http://a/x.m3u8', '后备组')[0].group).toBe('后备组')
  })

  it('parses json channel lists with alt objects carrying their own headers', () => {
    const root = {
      channels: [
        { name: '台', group: '组', url: 'http://a/1.m3u8', ua: 'UA', referer: 'http://r/', alts: ['http://a/2.m3u8', { url: 'http://a/3.m3u8', referer: 'http://r3/' }] },
        { title: '只有标题', url: 'http://a/4.m3u8' },
        { name: '没有地址' },
      ],
    }
    const out = parseLiveJson(root)
    expect(out).toHaveLength(2)
    expect(out[0].headers).toEqual({ 'User-Agent': 'UA', Referer: 'http://r/' })
    expect(out[0].alts[1]).toEqual({ url: 'http://a/3.m3u8', headers: { 'User-Agent': 'UA', Referer: 'http://r3/' } })
    expect(out[1]).toMatchObject({ name: '只有标题', group: '直播' })
    expect(parseLiveJson([{ url: 'http://a/x', group: 'G', name: 'N' }])[0].group).toBe('G')
    expect(parseLiveJson('junk')).toEqual([])
  })

  it('demotes stale lines to the end and keeps a fully stale channel untouched', () => {
    expect(isStaleLiveUrl('http://ls.qingting.fm/live/x.m3u8')).toBe(true)
    expect(isStaleLiveUrl('https://x.kwimgs.com/hls/a.m3u8')).toBe(true)
    expect(isStaleLiveUrl('http://a/x.m3u8?auth_key=abc')).toBe(true)
    expect(isStaleLiveUrl('')).toBe(true)
    expect(isStaleLiveUrl('http://a/ok.m3u8')).toBe(false)
    const ch: RawChannel = { name: '台', group: '组', url: 'http://a/auth.m3u8?auth_key=1', alts: [{ url: 'http://a/good.m3u8', headers: {} }, { url: 'http://ls.qingting.fm/a.m3u8', headers: {} }], ua: '', referer: '', origin: '', headers: {} }
    demoteStaleLines(ch)
    expect([ch.url, ...ch.alts.map((l) => l.url)]).toEqual(['http://a/good.m3u8', 'http://a/auth.m3u8?auth_key=1', 'http://ls.qingting.fm/a.m3u8'])
    const allBad: RawChannel = { name: '坏', group: '组', url: 'http://ls.qingting.fm/a.m3u8', alts: [], ua: '', referer: '', origin: '', headers: {} }
    demoteStaleLines(allBad)
    expect(allBad.url).toBe('http://ls.qingting.fm/a.m3u8')
  })

  it('classifies media source kinds from the url and only flips to progressive', () => {
    expect(liveSourceKindOf('http://a/x.m3u8?sign=1')).toBe('hls')
    expect(liveSourceKindOf('HTTP://A/LIVE/X.M3U8/seg')).toBe('hls')
    expect(liveSourceKindOf('http://a/x.mpd')).toBe('dash')
    expect(liveSourceKindOf('http://a/x.flv')).toBe('progressive')
    expect(liveSourceKindOf('http://a/live/stream')).toBe('auto')
    expect(liveFlipTarget('hls')).toBe('progressive')
    expect(liveFlipTarget('progressive')).toBeNull()
  })
})

describe('live catalog', () => {
  const groups = [
    { name: '央视', channels: [channel('央视', 'CCTV-1'), channel('央视', 'CCTV-2'), channel('央视', '隐藏台')] },
    { name: '卫视', channels: [channel('卫视', '湖南卫视'), channel('卫视', '浙江卫视')] },
  ]

  it('builds channels with stable ids and groups from raw rows', () => {
    const raw: RawChannel[] = [
      { name: '台', group: 'A', url: 'http://a/1', alts: [], ua: '', referer: '', origin: '', headers: {} },
      { name: '台', group: 'A', url: 'http://a/dup', alts: [], ua: '', referer: '', origin: '', headers: {} },
      { name: '台', group: 'B', url: 'http://a/2', alts: [], ua: '', referer: '', origin: '', headers: {} },
      { name: '  ', group: 'A', url: 'http://a/3', alts: [], ua: '', referer: '', origin: '', headers: {} },
      { name: '没线', group: 'A', url: '', alts: [], ua: '', referer: '', origin: '', headers: {} },
    ]
    const chs = toLiveChannels(raw)
    expect(chs.map((c) => c.id)).toEqual([liveStableId('A', '台'), liveStableId('B', '台')])
    expect(chs[0].lines).toEqual([{ url: 'http://a/1', headers: {} }])
    const gs = liveGroupsFrom(raw)
    expect(gs.map((g) => g.name)).toEqual(['A', 'B'])
    expect(gs[0].channels).toHaveLength(1)
  })

  it('collects headers from ua / referer / origin / headers', () => {
    expect(liveHeadersOf({ ua: 'U', referer: 'R', origin: 'O', headers: { 'X-Custom': 'c', bad: '', k: 'v' } })).toEqual({ 'User-Agent': 'U', Referer: 'R', Origin: 'O', 'X-Custom': 'c', k: 'v' })
    expect(liveHeadersOf({})).toEqual({})
  })

  it('filters by LiveGroup membership, not by the channel group field', () => {
    const cat = catalog([{ name: '自定义直播源', channels: [{ ...channel('m3u里的组', '台'), group: '测试分组' }] }])
    expect(liveVisibleIn(cat, '自定义直播源')).toHaveLength(1)
    expect(liveVisibleIn(cat, '测试分组')).toEqual([])
  })

  it('pins favorites, hides hidden channels and counts only visible favorites', () => {
    const fav = liveStableId('卫视', '浙江卫视')
    const hid = liveStableId('央视', '隐藏台')
    const hidFav = liveStableId('央视', 'CCTV-2')
    const cat = catalog(groups, [fav, hidFav], [hid, hidFav])
    const all = liveVisibleIn(cat, null).map((c) => c.name)
    expect(all[0]).toBe('浙江卫视')
    expect(all).not.toContain('隐藏台')
    expect(all).not.toContain('CCTV-2')
    expect(liveTotalVisible(cat)).toBe(3)
    expect(liveFavoriteCount(cat)).toBe(1)
    expect(liveVisibleIn(cat, '收藏').map((c) => c.name)).toEqual(['浙江卫视'])
    expect(liveTabNames(cat)).toEqual(['收藏', '全部', '央视', '卫视'])
    expect(liveTabNames(catalog(groups))).toEqual(['全部', '央视', '卫视'])
    expect(liveChannelById(cat, fav)?.name).toBe('浙江卫视')
    expect(liveChannelById(cat, 'nope')).toBeNull()
    expect(liveAllChannels(cat)).toHaveLength(5)
  })

  it('steps through the visible list in a loop', () => {
    const cat = catalog(groups)
    const c1 = liveStableId('央视', 'CCTV-1')
    expect(liveStep(cat, c1, 1)?.name).toBe('CCTV-2')
    expect(liveStep(cat, c1, -1)?.name).toBe('浙江卫视')
    expect(liveStep(cat, liveStableId('卫视', '浙江卫视'), 1)?.name).toBe('CCTV-1')
    expect(liveStep(cat, 'nope', 1)?.name).toBe('CCTV-1')
    expect(liveStep(catalog([]), c1, 1)).toBeNull()
    expect(liveStep(cat, c1, 1, '央视')?.name).toBe('CCTV-2')
  })
})

describe('cctv official channels', () => {
  it('lists the 18 official slugs exactly as the website serves them', () => {
    expect(CCTV_CHANNELS).toHaveLength(18)
    const slugs = CCTV_CHANNELS.map((c) => c.slug)
    expect(slugs).toContain('cctv5plus')
    expect(slugs).toContain('cctvjilu')
    expect(slugs).toContain('cctvchild')
    expect(slugs).toContain('cctv4k')
    for (const no of ['cctv9', 'cctv14', 'cctv16']) {
      expect(slugs).not.toContain(no)
    }
    expect(cctvLiveUrl('cctv1')).toBe('https://tv.cctv.com/live/cctv1/')
    expect(cctvNameOf('cctv4k')).toBe('CCTV-16 奥林匹克')
    expect(cctvNameOf('unknown')).toBe('unknown')
  })

  it('maps channel names to slugs tolerantly', () => {
    expect(cctvSlugOf('CCTV-1 综合')).toBe('cctv1')
    expect(cctvSlugOf('CCTV1')).toBe('cctv1')
    expect(cctvSlugOf('cctv-1')).toBe('cctv1')
    expect(cctvSlugOf('CCTV-5+ 体育赛事')).toBe('cctv5plus')
    expect(cctvSlugOf('CCTV-16 奥林匹克')).toBe('cctv4k')
    expect(cctvSlugOf('')).toBe('')
    expect(cctvSlugOf('不存在')).toBe('')
  })

  it('only accepts real cctv.com live pages', () => {
    expect(isCctvPageUrl('https://tv.cctv.com/live/cctv1/')).toBe(true)
    expect(isCctvPageUrl('https://cctv.com/live/cctv5/')).toBe(true)
    expect(isCctvPageUrl('https://fakecctv.com/live/cctv1/')).toBe(false)
    expect(isCctvPageUrl('https://notcctv.com/live/cctv1/')).toBe(false)
    expect(isCctvPageUrl('https://tv.cctv.com/other/cctv1/')).toBe(false)
    expect(isCctvPageUrl('ftp://tv.cctv.com/live/cctv1/')).toBe(false)
    expect(isCctvPageUrl('')).toBe(false)
    expect(cctvSlugFromPageUrl('https://tv.cctv.com/live/cctvjilu/?x=1')).toBe('cctvjilu')
    expect(cctvSlugFromPageUrl('https://example.com/live/cctv1/')).toBe('')
  })
})

describe('source url validator', () => {
  it('accepts http/https with a host and normalises the scheme to lowercase', () => {
    expect(validateSourceUrl('HTTPS://Example.com/a?b=1')).toEqual({ ok: true, normalized: 'https://Example.com/a?b=1' })
    expect(validateSourceUrl('  http://a.cn:8080/x  ')).toEqual({ ok: true, normalized: 'http://a.cn:8080/x' })
    expect(isValidSourceUrl('http://a.cn')).toBe(true)
  })

  it('rejects empty, whitespace, other schemes and hostless urls', () => {
    const bad: Array<[string, string]> = [
      ['', '地址不能为空'],
      ['   ', '地址不能为空'],
      ['http://a b.cn', '地址里不能有空格或换行'],
      ['http://a\t.cn', '地址里不能有空格或换行'],
      ['a.cn/list', '缺少 http:// 或 https://'],
      ['file:///etc/passwd', '只支持 http/https，不支持 file://'],
      ['javascript:alert(1)', '缺少 http:// 或 https://'],
      ['http://', '地址缺少主机名'],
      ['http:///path', '地址缺少主机名'],
      ['http://:8080', '地址缺少主机名'],
    ]
    for (const [input, reason] of bad) {
      expect(validateSourceUrl(input), JSON.stringify(input)).toEqual({ ok: false, reason })
    }
    expect(isValidSourceUrl('file:///x')).toBe(false)
  })
})
