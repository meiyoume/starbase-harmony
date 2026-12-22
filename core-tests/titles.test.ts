import { describe, it, expect } from 'vitest'
import {
  tidyText, isNoiseToken, isWeakTitle, stripExt, parseEpisodeNumber, formatEpisodeLabel,
  titleFromFileName, pickRealTitle, splitCrumbs,
} from '../core/src/main/ets/titles/episode-titles'
import { naturalCompare, naturalSort } from '../core/src/main/ets/titles/natural-sort'

describe('tidyText', () => {
  it('strips invisible chars, pipes and repeated spaces', () => {
    expect(tidyText('沙丘\u200b|第二部')).toBe('沙丘 第二部')
    expect(tidyText('  a   b  ')).toBe('a b')
    expect(tidyText(null)).toBe('')
    expect(tidyText(undefined)).toBe('')
  })
})

describe('weak titles', () => {
  it('pure season / range / quality labels are weak', () => {
    for (const w of ['Season 1', 'S01', '第1季', '第一季', '001-176', '1-100', '第1-24集', '4K', 'WEB-DL',
      'WEBDL', 'Blu-Ray', '1080p.H265', '1080p x264', '2023', '合集']) {
      expect(isWeakTitle(w), w).toBe(true)
    }
  })

  it('zh-cn: joined compound noise labels are weak (HarmonyOS fix over the reference rules)', () => {
    // 母本把这些判成"非弱"，导致质量标签被当成剧名；鸿蒙版把分隔符压平后能完整切分成噪声词即判弱
    for (const w of ['2160p WEB-DL', '2160p.WEB-DL', '国语中字', 'WEB DL', 'Dolby Vision', 'HDR10+',
      '1080p.WEB-DL.x265', '4K HDR10+ DV', 'Blu-Ray Remux', '国粤双语 中文字幕']) {
      expect(isWeakTitle(w), w).toBe(true)
    }
    // 修掉之后：这类标签作为分享标题不再被当成剧名
    expect(pickRealTitle({ shareTitle: '2160p WEB-DL', crumbs: ['庆余年'], fileName: 'S01E01.mkv' })).toBe('庆余年')
    expect(pickRealTitle({ shareTitle: '国语中字', fallback: '夸克分享' })).toBe('夸克分享')
    expect(pickRealTitle({ shareTitle: '国语中字', crumbs: ['沙丘2'] })).toBe('沙丘2')
  })

  it('zh-cn: real titles that merely contain a noise word are never weakened by the fix', () => {
    for (const s of ['4K花园', '凡人修仙传 4K', '国语中的中国', 'Dolby City', 'HDR之恋', '庆余年 第二季', '沙丘2：帝国崛起',
      'WEB-DL探险家', '中字幕后的故事']) {
      expect(isWeakTitle(s), s).toBe(false)
    }
    expect(pickRealTitle({ shareTitle: '4K花园', fallback: 'x' })).toBe('4K花园')
  })

  it('titles with a real name are never weak', () => {
    for (const s of ['凡人修仙传 4K', '庆余年 第二季', '流浪地球', '4K花园', '沙丘2：帝国崛起']) {
      expect(isWeakTitle(s), s).toBe(false)
    }
  })

  it('noise token matching is exact, not substring', () => {
    expect(isNoiseToken('4k')).toBe(true)
    expect(isNoiseToken('[4K]')).toBe(true)
    expect(isNoiseToken('4K花园')).toBe(false)
    expect(isNoiseToken('')).toBe(true)
  })
})

describe('stripExt', () => {
  it('removes only known video extensions', () => {
    expect(stripExt('Show.S01E01.mkv')).toBe('Show.S01E01')
    expect(stripExt('第1.5集')).toBe('第1.5集')
    expect(stripExt('E.T.外星人.mp4')).toBe('E.T.外星人')
  })
})

describe('parseEpisodeNumber', () => {
  it('SxxExx yields season and episode', () => {
    expect(parseEpisodeNumber('Show.S02E05.720p.mkv')).toEqual({ season: 2, episode: 5, hasSeason: true })
    expect(parseEpisodeNumber('S01.E23.mkv')).toEqual({ season: 1, episode: 23, hasSeason: true })
    expect(parseEpisodeNumber('S02 EP05')).toEqual({ season: 2, episode: 5, hasSeason: true })
  })

  it('bare E / EP / Episode', () => {
    expect(parseEpisodeNumber('E023.mkv')).toEqual({ season: 0, episode: 23, hasSeason: false })
    expect(parseEpisodeNumber('EP23')).toEqual({ season: 0, episode: 23, hasSeason: false })
    expect(parseEpisodeNumber('Episode 23')).toEqual({ season: 0, episode: 23, hasSeason: false })
  })

  it('chinese episode markers', () => {
    expect(parseEpisodeNumber('第23集')).toEqual({ season: 0, episode: 23, hasSeason: false })
    expect(parseEpisodeNumber('第二十三集')).toEqual({ season: 0, episode: 23, hasSeason: false })
    expect(parseEpisodeNumber('第十二话')).toEqual({ season: 0, episode: 12, hasSeason: false })
  })

  it('standalone numbers, rejecting years and resolutions', () => {
    expect(parseEpisodeNumber('177 4K.mp4').episode).toBe(177)
    expect(parseEpisodeNumber('Show 2023.mp4').episode).toBe(0)
    expect(parseEpisodeNumber('Show 1080.mp4').episode).toBe(0)
    expect(parseEpisodeNumber('Show.2160.mp4').episode).toBe(0)
  })

  it('trailing digits as last resort', () => {
    expect(parseEpisodeNumber('长风渡23').episode).toBe(23)
  })

  it('letters immediately before E are not episode markers', () => {
    expect(parseEpisodeNumber('THE.EXORCIST.mkv').episode).toBe(0)
  })

  it('empty input', () => {
    expect(parseEpisodeNumber('')).toEqual({ season: 0, episode: 0, hasSeason: false })
    expect(parseEpisodeNumber(null)).toEqual({ season: 0, episode: 0, hasSeason: false })
  })
})

describe('formatEpisodeLabel', () => {
  it('follows the cross-platform single format', () => {
    expect(formatEpisodeLabel('S02E05')).toBe('S02 · 第 5 集')
    expect(formatEpisodeLabel('S01E05')).toBe('第 5 集')
    expect(formatEpisodeLabel('E023')).toBe('第 23 集')
    expect(formatEpisodeLabel('第23集')).toBe('第 23 集')
    expect(formatEpisodeLabel('177 4K')).toBe('第 177 集')
    expect(formatEpisodeLabel('Movie.mkv', 0)).toBe('第 1 集')
    expect(formatEpisodeLabel('Movie.mkv', 6)).toBe('第 7 集')
    expect(formatEpisodeLabel('Movie.mkv', -3)).toBe('第 1 集')
  })
})

describe('titleFromFileName and pickRealTitle', () => {
  it('strips episode and codec noise from file names', () => {
    expect(titleFromFileName('凡人修仙传.S01E23.2160p.WEB-DL.H265.mkv')).toBe('凡人修仙传')
    expect(titleFromFileName('Too.Cool.to.Kill.2022.1080p.WEB-DL.x264.mkv')).toBe('Too Cool to Kill')
  })

  it('prefers share title, then first strong crumb, then file name, then fallback', () => {
    expect(pickRealTitle({ shareTitle: '庆余年', crumbs: ['Season 1'], fileName: 'S01E01.mkv' })).toBe('庆余年')
    expect(pickRealTitle({ shareTitle: 'Season 1', crumbs: ['Season 1', '001-176'], fileName: '凡人修仙传.S01E23.mkv' }))
      .toBe('凡人修仙传')
    expect(pickRealTitle({ shareTitle: 'Season 1', crumbs: ['庆余年', 'Season 1'] })).toBe('庆余年')
    expect(pickRealTitle({})).toBe('未命名')
    expect(pickRealTitle({ fallback: '夸克分享' })).toBe('夸克分享')
  })

  it('splitCrumbs returns outer title and inner dir', () => {
    expect(splitCrumbs(['庆余年', 'Season 1'])).toEqual({ title: '庆余年', dirName: 'Season 1' })
    expect(splitCrumbs(['Season 1', '001-176'])).toEqual({ title: '', dirName: '001-176' })
  })
})

describe('naturalCompare', () => {
  it('orders numbers by value not lexically', () => {
    const sorted = ['第10集', '第2集', '第1集'].sort(naturalCompare)
    expect(sorted).toEqual(['第1集', '第2集', '第10集'])
  })

  it('S01E10 after S01E2', () => {
    expect(naturalCompare('S01E2', 'S01E10')).toBeLessThan(0)
    expect(naturalCompare('S01E10', 'S01E2')).toBeGreaterThan(0)
  })

  it('is symmetric and antisymmetric', () => {
    expect(naturalCompare('', '1')).toBe(-1)
    expect(naturalCompare('1', '')).toBe(1)
    expect(naturalCompare('a', 'a')).toBe(0)
  })

  it('case insensitive', () => {
    expect(naturalCompare('S01E02', 's01e02')).toBe(0)
  })

  it('digits sort before letters', () => {
    expect(naturalCompare('2.mp4', 'abc.mp4')).toBeLessThan(0)
  })

  it('leading zeros are stable and adjacent', () => {
    expect(naturalCompare('2', '02')).toBeLessThan(0)
    expect(naturalCompare('02', '2')).toBeGreaterThan(0)
  })

  it('a full episode listing comes out in human order', () => {
    const files = ['EP10.mkv', 'EP2.mkv', 'EP1.mkv', 'EP11.mkv', 'EP20.mkv', 'EP3.mkv']
    expect(naturalSort(files, (f) => f)).toEqual(['EP1.mkv', 'EP2.mkv', 'EP3.mkv', 'EP10.mkv', 'EP11.mkv', 'EP20.mkv'])
  })

  it('naturalSort is stable for equal keys', () => {
    const items = [
      { id: 1, name: 'a' },
      { id: 2, name: 'a' },
      { id: 3, name: 'b' },
    ]
    expect(naturalSort(items, (i) => i.name).map((i) => i.id)).toEqual([1, 2, 3])
  })
})
