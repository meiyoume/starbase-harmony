import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import {
  MAX_AUTO_DEPTH, decidePlayStep, depthBudget, sortedVideoNames, isBareEpisodeLabel, bareEpisodeNumber,
  stripSeasonPrefix, normalizeEpisodeName, isSameEpisode, findExactTarget, findTargetWithFallback,
  computeOwnerAccountTag, bytesToHex, isSameQuarkAccount, historyKeyOf, videoIdOfHistoryKey,
  sharePwdIdOfHistoryKey, pickTempFilesToDelete,
} from '../core/src/main/ets/quark/play-flow'

const item = (fid: string, fileName: string, isDir = false): { fid: string; fileName: string; isDir: boolean } => ({ fid, fileName, isDir })

describe('play step decision', () => {
  it('a single video with no folders plays directly', () => {
    expect(decidePlayStep([item('a', '沙丘2.mkv')], 0)).toEqual({ kind: 'single', fid: 'a' })
    expect(decidePlayStep([item('a', '沙丘2.mkv'), item('n', '说明.txt')], 0)).toEqual({ kind: 'single', fid: 'a' })
  })

  it('two or more videos go to the episode view, naturally sorted', () => {
    const r = decidePlayStep([item('x', '第10集.mkv'), item('y', '第2集.mkv'), item('z', '第1集.mkv')], 0)
    expect(r.kind).toBe('episodes')
    if (r.kind === 'episodes') {
      expect(r.videos).toEqual(['z', 'y', 'x'])
    }
  })

  it('videos mixed with folders still open the episode view', () => {
    const r = decidePlayStep([item('a', '正片.mkv'), item('d', '花絮', true)], 0)
    expect(r.kind).toBe('episodes')
    if (r.kind === 'episodes') {
      expect(r.videos).toEqual(['a'])
      expect(r.folders).toEqual(['d'])
    }
  })

  it('a lone folder is descended into, but only up to the depth limit', () => {
    expect(decidePlayStep([item('d', 'Season 1', true)], 0)).toEqual({ kind: 'descend', fid: 'd' })
    expect(decidePlayStep([item('d', 'Season 1', true)], MAX_AUTO_DEPTH).kind).toBe('episodes')
    expect(depthBudget(0)).toBe(2)
    expect(depthBudget(5)).toBe(0)
  })

  it('several folders are listed for the user instead of being called unplayable', () => {
    const r = decidePlayStep([item('a', '第一季', true), item('b', '第二季', true)], 0)
    expect(r).toEqual({ kind: 'episodes', videos: [], folders: ['a', 'b'] })
  })

  it('archives and empty shares explain why they cannot play', () => {
    expect(decidePlayStep([item('z', 'movie.zip')], 0)).toEqual({ kind: 'unplayable', reason: '这条分享里是压缩包，需要先下载解压' })
    expect(decidePlayStep([], 0)).toEqual({ kind: 'unplayable', reason: '这条分享里没有可播放的视频' })
    expect(decidePlayStep([item('t', 'readme.md')], 0).kind).toBe('unplayable')
  })

  it('non-video files never count as videos', () => {
    expect(sortedVideoNames([item('a', 'cover.jpg'), item('b', 'sub.ass'), item('c', 'e.mkv')]).map((e) => e.fid)).toEqual(['c'])
  })
})

describe('episode matching', () => {
  it('recognises bare episode labels', () => {
    for (const ok of ['第 19 集', '第19集', 'EP05', 'E5', 'S02 · 第 5 集', 'S02E05']) {
      expect(isBareEpisodeLabel(ok), ok).toBe(true)
    }
    for (const no of ['庆余年 第19集', '19', 'a/b', '', '第十二话']) {
      expect(isBareEpisodeLabel(no), no).toBe(false)
    }
    // 与母本一致：本解析器只认阿拉伯数字集号；中文数字由 EpisodeTitles.parseEpisodeNumber 负责
    expect(bareEpisodeNumber('第十二话')).toBe(-1)
  })

  it('parses episode numbers from labels and file names; plain digits are not episodes', () => {
    expect(bareEpisodeNumber('第 19 集')).toBe(19)
    expect(bareEpisodeNumber('S02 · 第 5 集')).toBe(5)
    expect(bareEpisodeNumber('庆余年.第19集.1080p.mkv')).toBe(19)
    expect(bareEpisodeNumber('Show.S02E05.720p.mkv')).toBe(5)
    expect(bareEpisodeNumber('19')).toBe(-1)
    expect(bareEpisodeNumber('')).toBe(-1)
    expect(stripSeasonPrefix('S02 · 第 5 集')).toBe('第 5 集')
    expect(stripSeasonPrefix('第 5 集')).toBe('第 5 集')
  })

  it('normalises file names across platforms', () => {
    expect(normalizeEpisodeName('Show.S02E05.[2160p].mkv')).toBe(normalizeEpisodeName('show s02e05 (1080p)'))
    expect(normalizeEpisodeName('【4K】第1集.mp4')).toBe('第1集')
    expect(normalizeEpisodeName('')).toBe('')
    // 只去标点、不剥片名前缀：前缀不同的两个名字归一化后仍不相等（与电脑版一致）
    expect(normalizeEpisodeName('E02.mkv')).toBe('e02')
    expect(normalizeEpisodeName('show.e02.mkv')).toBe('showe02')
  })

  it('matches the same episode by fid, exact name, then episode number', () => {
    expect(isSameEpisode('f1', '', -1, { fid: 'f1', fileName: 'any.mkv' }, 0)).toBe(true)
    expect(isSameEpisode('', '第19集.mkv', -1, { fid: 'x', fileName: '第19集.mkv' }, 0)).toBe(true)
    expect(isSameEpisode('', '第 19 集', -1, { fid: 'x', fileName: '庆余年.第19集.mkv' }, 0)).toBe(true)
    expect(isSameEpisode('', '第 19 集', 4, { fid: 'x', fileName: 'Show.E05.mkv' }, 4)).toBe(true)
    expect(isSameEpisode('', '第 19 集', -1, { fid: 'x', fileName: 'Show.E20.mkv' }, 0)).toBe(false)
    expect(isSameEpisode('', '', -1, { fid: 'x', fileName: 'a.mkv' }, 0)).toBe(false)
  })

  it('exact target never falls back to the index', () => {
    const videos = [item('a', 'E01.mkv'), item('b', 'E02.mkv'), item('c', 'E03.mkv')]
    expect(findExactTarget(videos, { fid: 'c', episodeName: '' })?.fid).toBe('c')
    expect(findExactTarget(videos, { fid: '', episodeName: 'E02.MKV' })?.fid).toBe('b')
    expect(findExactTarget(videos, { fid: '', episodeName: '[4K] E02.mkv' })?.fid).toBe('b')
    // 名字主体不同就不是同一集（不会因为序号相近而误匹配）
    expect(findExactTarget(videos, { fid: '', episodeName: 'show.e02.mkv' })).toBeNull()
    expect(findExactTarget(videos, { fid: 'missing', episodeName: 'nope.mkv' })).toBeNull()
    expect(findTargetWithFallback(videos, { fid: 'missing', episodeName: 'nope.mkv', episodeIndex: 2 })?.fid).toBe('c')
    expect(findTargetWithFallback(videos, { fid: '', episodeName: '', episodeIndex: 9 })).toBeNull()
  })
})

describe('owner tag and history keys', () => {
  const sha256Hex = async (s: string): Promise<string> => createHash('sha256').update(s, 'utf8').digest('hex')

  it('owner tag is the first 12 hex chars of sha256("starbase-qk:<nick>")', async () => {
    const nick = '影友小明'
    const expected = createHash('sha256').update(`starbase-qk:${nick}`, 'utf8').digest('hex').substring(0, 12)
    expect(await computeOwnerAccountTag(`  ${nick}  `, sha256Hex)).toBe(expected)
    expect(await computeOwnerAccountTag('   ', sha256Hex)).toBe('')
    expect(bytesToHex([0, 15, 255, 16])).toBe('000fff10')
    expect(bytesToHex(new Uint8Array([]))).toBe('')
  })

  it('same-account detection requires both tags', () => {
    expect(isSameQuarkAccount('abc', 'abc')).toBe(true)
    expect(isSameQuarkAccount('abc', 'abd')).toBe(false)
    expect(isSameQuarkAccount('', '')).toBe(false)
    expect(isSameQuarkAccount('abc', '')).toBe(false)
  })

  it('one share yields one history row regardless of the episode', () => {
    expect(historyKeyOf('f-ignored', 'pwd123')).toBe('quark:share:pwd123')
    expect(historyKeyOf('file-9', '')).toBe('quark:file-9')
    expect(videoIdOfHistoryKey('quark:share:pwd123')).toBe('pwd123')
    expect(videoIdOfHistoryKey('quark:file-9')).toBe('file-9')
    expect(sharePwdIdOfHistoryKey('quark:share:pwd123')).toBe('pwd123')
    expect(sharePwdIdOfHistoryKey('quark:file-9')).toBe('')
  })

  it('temp cleanup keeps the files still in use', () => {
    expect(pickTempFilesToDelete(['a', 'b', 'c'], ['b'])).toEqual(['a', 'c'])
    expect(pickTempFilesToDelete([], ['b'])).toEqual([])
  })
})
