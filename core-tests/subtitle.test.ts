import { describe, it, expect } from 'vitest'
import {
  parseSubtitleText, SubtitleTrack, cuesAt, textAt, spanMs, cleanBody, detectFormat, SubtitleFormat,
} from '../core/src/main/ets/subtitle/subtitle-parser'
import { decodeSubtitleBytes, isStrictUtf8 } from '../core/src/main/ets/subtitle/encoding'

const SRT = [
  '1',
  '00:00:01,000 --> 00:00:03,000',
  '你好',
  '',
  '2',
  '00:00:04,500 --> 00:00:06,000',
  '第二行',
  '换行',
  '',
].join('\n')

// 实测过的国内形态：每一行之间都插了空行
const BLANKY_SRT = [
  '0',
  '',
  '00:00:03,235 --> 00:00:48,956',
  '',
  'MSN:cuc@live.cn',
  '',
  'Sedated',
  '',
  '1',
  '',
  '00:01:00,000 --> 00:01:02,000',
  '',
  '台词',
].join('\n')

function bytes(...v: number[]): Uint8Array {
  return new Uint8Array(v)
}

describe('subtitle format detection', () => {
  it('detects vtt, ass and defaults to srt', () => {
    expect(detectFormat('WEBVTT\n\n00:01.000 --> 00:02.000\nx')).toBe(SubtitleFormat.VTT)
    expect(detectFormat('[Script Info]\nTitle: x')).toBe(SubtitleFormat.ASS)
    expect(detectFormat('Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,x')).toBe(SubtitleFormat.ASS)
    expect(detectFormat('1\n00:00:01,000 --> 00:00:02,000\nx')).toBe(SubtitleFormat.SRT)
  })
})

describe('srt parsing', () => {
  it('parses cues in order', () => {
    const cues = parseSubtitleText(SRT)
    expect(cues).toHaveLength(2)
    expect(cues[0]).toEqual({ startMs: 1000, endMs: 3000, text: '你好' })
    expect(cues[1]).toEqual({ startMs: 4500, endMs: 6000, text: '第二行\n换行' })
  })

  it('keeps every cue even when blank lines separate every line', () => {
    const cues = parseSubtitleText(BLANKY_SRT)
    expect(cues).toHaveLength(2)
    expect(cues[0].startMs).toBe(3235)
    // 行间空行在清洗后保留为一个空行（与母本 joinToString{trim} 的行为一致）
    expect(cues[0].text).toBe('MSN:cuc@live.cn\n\nSedated')
    expect(cues[1].text).toBe('台词')
  })

  it('a last cue whose text is purely numeric is kept', () => {
    const t = '1\n00:00:01,000 --> 00:00:02,000\n42'
    expect(parseSubtitleText(t)[0].text).toBe('42')
  })

  it('sorts out-of-order input and drops empty or inverted cues', () => {
    const t = [
      '1', '00:00:10,000 --> 00:00:12,000', 'later',
      '2', '00:00:01,000 --> 00:00:02,000', 'earlier',
      '3', '00:00:20,000 --> 00:00:20,000', 'zero-length gets a floor',
      '4', '00:00:30,000 --> 00:00:31,000', '   ',
    ].join('\n')
    const cues = parseSubtitleText(t)
    expect(cues.map((c) => c.text)).toEqual(['earlier', 'later', 'zero-length gets a floor'])
    expect(cues[2].endMs - cues[2].startMs).toBe(1500)
  })

  it('empty input yields nothing', () => {
    expect(parseSubtitleText('')).toEqual([])
    expect(parseSubtitleText('   \n  ')).toEqual([])
  })
})

describe('vtt parsing', () => {
  it('accepts optional hours', () => {
    const t = 'WEBVTT\n\n00:01.000 --> 00:02.500\nfirst\n\n01:02:03.000 --> 01:02:04.000\nsecond'
    const cues = parseSubtitleText(t)
    expect(cues).toHaveLength(2)
    expect(cues[0]).toEqual({ startMs: 1000, endMs: 2500, text: 'first' })
    expect(cues[1].startMs).toBe(3723000)
  })
})

describe('ass parsing', () => {
  it('takes everything after the 9th comma as the body, keeping commas in the text', () => {
    const t = 'Dialogue: 0,0:00:37.90,0:00:42.47,Default,,0,0,0,,正文,含逗号\\N第二行{\\pos(1,2)}'
    const cues = parseSubtitleText(t)
    expect(cues).toHaveLength(1)
    expect(cues[0].startMs).toBe(37900)
    expect(cues[0].endMs).toBe(42470)
    expect(cues[0].text).toBe('正文,含逗号\n第二行')
  })

  it(' SSA centisecond timestamps (.SSA uses h:mm:ss.cc)', () => {
    const t = 'Dialogue: Marked=0,0:00:01.50,0:00:02.00,Default,NTP,0000,0000,0,,ssa line'
    const cues = parseSubtitleText(t)
    expect(cues[0].startMs).toBe(1500)
    expect(cues[0].endMs).toBe(2000)
  })
})

describe('body cleaning', () => {
  it('strips override tags, html, entities and folds whitespace', () => {
    expect(cleanBody('{\\an8}Hi <i>there</i> &amp; <font color="red">you</font>')).toBe('Hi there & you')
    expect(cleanBody('a\\Nb')).toBe('a\nb')
    expect(cleanBody('a   b\t c')).toBe('a b c')
    expect(cleanBody('x\n\n\n\ny')).toBe('x\n\ny')
    expect(cleanBody('&nbsp;&lt;p&gt;')).toBe('<p>')
  })
})

describe('track lookup', () => {
  const cues = parseSubtitleText([
    '1', '00:00:01,000 --> 00:00:03,000', 'one',
    '2', '00:00:02,000 --> 00:00:04,000', 'two (overlapping)',
    '3', '00:01:00,000 --> 00:01:02,000', 'sixty',
  ].join('\n'))
  const track = new SubtitleTrack(cues)

  it('returns every overlapping cue in time order', () => {
    expect(textAt(track, 2500)).toBe('one\ntwo (overlapping)')
    expect(textAt(track, 1500)).toBe('one')
    expect(textAt(track, 3500)).toBe('two (overlapping)')
  })

  it('returns nothing outside any cue, before the first and after the last', () => {
    expect(textAt(track, 999)).toBe('')
    expect(textAt(track, 5000)).toBe('')
    expect(textAt(track, 61000)).toBe('sixty')
    expect(spanMs(cues)).toBe(62000)
    expect(track.size).toBe(3)
    expect(new SubtitleTrack([]).at(0)).toEqual([])
  })

  it('a single long cue is still found deep into its span', () => {
    const long = new SubtitleTrack(parseSubtitleText('1\n00:00:00,500 --> 03:00:00,000\nwhole film\n'))
    // 已播 1 小时 47 分（远超任何"回溯固定秒数"的窗口），仍必须命中这条覆盖整片的 cue
    expect(textAt(long, 6452500)).toBe('whole film')
    expect(textAt(long, 10799999)).toBe('whole film')
    expect(textAt(long, 10800000)).toBe('')
  })

  it('offset > 0 delays the subtitles', () => {
    expect(cuesAt(track, 2500, 0)).toHaveLength(2)
    // 查询点前移 2s：此刻(字幕时间轴 0.5s) 没有任何字幕
    expect(cuesAt(track, 2500, 2000)).toEqual([])
    // 查询点前移 1.5s 落在第一条内
    expect(cuesAt(track, 2500, 1500).map((c) => c.text)).toEqual(['one'])
  })
})

describe('encoding detection', () => {
  const utf8 = (b: Uint8Array): string => new TextDecoder('utf-8', { fatal: true }).decode(b)
  const gb = (b: Uint8Array): string => new TextDecoder('gb18030').decode(b)

  it('recognises BOMs', () => {
    const withBom = bytes(0xef, 0xbb, 0xbf, 0x31)
    expect(decodeSubtitleBytes(withBom, utf8, gb)).toEqual({ text: '1', charset: 'UTF-8 BOM' })
    expect(decodeSubtitleBytes(bytes(0xff, 0xfe, 0x31, 0x00), utf8, gb)).toEqual({ text: '1', charset: 'UTF-16 LE' })
    expect(decodeSubtitleBytes(bytes(0xfe, 0xff, 0x00, 0x31), utf8, gb)).toEqual({ text: '1', charset: 'UTF-16 BE' })
  })

  it('detects BOM-less UTF-16 by the zero-byte pattern', () => {
    const le = bytes(0x31, 0x00, 0x32, 0x00, 0x33, 0x00, 0x34, 0x00)
    const be = bytes(0x00, 0x31, 0x00, 0x32, 0x00, 0x33, 0x00, 0x34)
    expect(decodeSubtitleBytes(le, utf8, gb).charset).toBe('UTF-16 LE (no BOM)')
    expect(decodeSubtitleBytes(be, utf8, gb).charset).toBe('UTF-16 BE (no BOM)')
  })

  it('valid UTF-8 is kept as UTF-8', () => {
    const zh = new TextEncoder().encode('你好')
    expect(decodeSubtitleBytes(zh, utf8, gb)).toEqual({ text: '你好', charset: 'UTF-8' })
  })

  it('GBK bytes fall back to GB18030', () => {
    // "你好" 的 GBK 编码
    const gbk = bytes(0xc4, 0xe3, 0xba, 0xc3)
    const r = decodeSubtitleBytes(gbk, utf8, gb)
    expect(r.charset).toBe('GB18030')
    expect(r.text).toBe('你好')
  })

  it('empty input', () => {
    expect(decodeSubtitleBytes(new Uint8Array(0), utf8, gb).charset).toBe('empty')
  })
})

describe('strict utf-8 validator', () => {
  it('accepts well-formed multi-byte sequences', () => {
    expect(isStrictUtf8(new TextEncoder().encode('aé你好😀'))).toBe(true)
    expect(isStrictUtf8(bytes(0x7f))).toBe(true)
  })

  it('rejects stray continuation bytes, overlongs, bad continuations and surrogates', () => {
    expect(isStrictUtf8(bytes(0x80))).toBe(false)
    expect(isStrictUtf8(bytes(0xc0, 0x80))).toBe(false) // 超长编码的 NUL
    expect(isStrictUtf8(bytes(0xc1, 0xbf))).toBe(false)
    expect(isStrictUtf8(bytes(0xe4, 0x28, 0xa1))).toBe(false) // 续字节缺失
    expect(isStrictUtf8(bytes(0xed, 0xa0, 0x80))).toBe(false) // 代理区
    expect(isStrictUtf8(bytes(0xf4, 0x90, 0x80, 0x80))).toBe(false) // > U+10FFFF
    expect(isStrictUtf8(bytes(0xf5, 0x80, 0x80, 0x80))).toBe(false)
  })

  it('rejects a sequence truncated at the end of input', () => {
    expect(isStrictUtf8(bytes(0xe4, 0xbd))).toBe(false)
    expect(isStrictUtf8(bytes(0xf0, 0x9f))).toBe(false)
    expect(isStrictUtf8(new Uint8Array(0))).toBe(true)
  })
})
