import { describe, it, expect } from 'vitest'
import { parseEpisodeBadge, episodeGridLabel, matchesEpisodeQuery } from '../core/src/main/ets/titles/episode-badge'

const badge = (name: string): string => parseEpisodeBadge(name).badge

describe('parseEpisodeBadge · 明确季集', () => {
  it('S01E05 → S01E05，shortNum 在第一季只显示集号', () => {
    const p = parseEpisodeBadge('Show.S01E05.1080p.mkv')
    expect(p.badge).toBe('S01E05')
    expect(p.shortNum).toBe('5')
    expect(p.number).toBe(5)
  })
  it('S4E205 → S04E205，第二季起 shortNum 带季号', () => {
    const p = parseEpisodeBadge('One Piece S4E205.mp4')
    expect(p.badge).toBe('S04E205')
    expect(p.shortNum).toBe('S4·205')
  })
  it('S4.E205 / S04_EP205 两种分隔都识别', () => {
    expect(badge('Show S4.E205.mkv')).toBe('S04E205')
    expect(badge('Show_S04_EP205.mkv')).toBe('S04E205')
  })
})

describe('parseEpisodeBadge · 明确集数', () => {
  it('第205集 / 第 12 话 / 話 归一为 话（前导零按母本去掉）', () => {
    expect(badge('凡人修仙传 第205集.mp4')).toBe('第205集')
    expect(badge('第 12 话.mkv')).toBe('第12话')
    expect(badge('第03話.mkv')).toBe('第3话')
  })
  it('第4季 不是集数（季号），留待兜底', () => {
    expect(badge('某剧 第4季.mkv')).toBe('')
  })
  it('EP205 / E205 → 第205集', () => {
    expect(badge('Show EP205.mkv')).toBe('第205集')
    expect(badge('Show E205.mkv')).toBe('第205集')
  })
  it('HEVC / x265 / WEB 里的字母不会被当成 E205', () => {
    expect(badge('Movie.HEVC.x265.WEB-DL.mkv')).toBe('')
  })
})

describe('parseEpisodeBadge · 特别篇', () => {
  it('SP01 / OVA / PV / OP（数字按母本去前导零）', () => {
    expect(badge('Show SP01.mkv')).toBe('SP1')
    expect(badge('Show OVA.mkv')).toBe('OVA')
    expect(badge('Show PV2.mkv')).toBe('PV2')
    expect(badge('Show OP.mkv')).toBe('OP')
  })
  it('番外篇 / 预告片 去掉篇/片', () => {
    expect(badge('番外篇02.mkv')).toBe('番外2')
    expect(badge('预告片.mkv')).toBe('预告')
  })
})

describe('parseEpisodeBadge · 干扰数字清洗', () => {
  it('年份 / 分辨率 / 编码 / 帧率 / 声道 不是集数', () => {
    expect(badge('Movie.2026.1080p.x265.10bit.60fps.5.1.mkv')).toBe('')
    expect(badge('Movie 2160p.mkv')).toBe('')
    expect(badge('Movie 4K HDR.mkv')).toBe('')
    expect(badge('Movie.720p.mkv')).toBe('')
  })
  it('季号 / 年番 / 更新至 / 全N集 不是集数', () => {
    expect(badge('第4季 第01集.mkv')).toBe('第1集')
    expect(badge('年番4 第12集.mp4')).toBe('第12集')
    expect(badge('更新至205集.mp4')).toBe('')
    expect(badge('全30集.mp4')).toBe('')
    expect(badge('Season 4.mp4')).toBe('')
  })
})

describe('parseEpisodeBadge · 兜底孤立数字', () => {
  it('括号里的数字优先取最后一个', () => {
    expect(badge('Show [12].mkv')).toBe('第12集')
    expect(badge('Show [12]【205】.mkv')).toBe('第205集')
  })
  it('分隔符数字取最后一个', () => {
    expect(badge('凡人修仙传 - 205.mp4')).toBe('第205集')
    expect(badge('001.mp4')).toBe('第1集')
    expect(badge('2.凡人修仙传.mkv')).toBe('第2集')
  })
  it('电影名结尾的个位续集号不算集数', () => {
    expect(badge('沙丘 2.mkv')).toBe('')
    expect(badge('阿凡达 2.mkv')).toBe('')
  })
  it('超过 2500 或落在禁用表里的数字不算集数', () => {
    expect(badge('Show - 3000.mkv')).toBe('')
    expect(badge('Show - 720.mp4')).toBe('')
  })
})

describe('parseEpisodeBadge · 边界', () => {
  it('空名 / 只有扩展名', () => {
    expect(parseEpisodeBadge('   ').badge).toBe('')
    expect(parseEpisodeBadge('.mkv').badge).toBe('')
  })
  it('cleanName 去掉扩展名并保留其余细节', () => {
    expect(parseEpisodeBadge('  Show EP01 2160p.mkv ').cleanName).toBe('Show EP01 2160p')
  })
})

describe('episodeGridLabel', () => {
  it('有集数用短标，否则回落序号', () => {
    expect(episodeGridLabel('Show S04E205.mkv', 0)).toBe('S4·205')
    expect(episodeGridLabel('Movie.mkv', 4)).toBe('5')
  })
})

describe('matchesEpisodeQuery', () => {
  const names = ['凡人修仙传 第205集.mkv', '沙丘 2.mkv', '番外篇02.mkv']
  it('空关键词匹配全部', () => {
    expect(names.every((n, i) => matchesEpisodeQuery(n, i, '  '))).toBe(true)
  })
  it('按数字定位集数（含序号兜底）', () => {
    expect(matchesEpisodeQuery(names[0], 0, '205')).toBe(true)
    expect(matchesEpisodeQuery(names[1], 4, '5')).toBe(true)
    expect(matchesEpisodeQuery(names[1], 4, '205')).toBe(false)
  })
  it('按徽章或片名片段匹配', () => {
    expect(matchesEpisodeQuery(names[0], 0, '第205')).toBe(true)
    expect(matchesEpisodeQuery(names[2], 0, '番外')).toBe(true)
    expect(matchesEpisodeQuery(names[1], 0, '沙丘')).toBe(true)
  })
})
