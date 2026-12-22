import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { sha256HexSync, utf8Bytes } from '../core/src/main/ets/quark/sha256'
import { computeOwnerAccountTag, quarkOwnerTag } from '../core/src/main/ets/quark/play-flow'

const nodeSha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex')

describe('pure TS sha256', () => {
  it('matches node crypto on standard vectors', () => {
    expect(sha256HexSync('')).toBe(nodeSha(''))
    expect(sha256HexSync('abc')).toBe(nodeSha('abc'))
    expect(sha256HexSync('The quick brown fox jumps over the lazy dog')).toBe(nodeSha('The quick brown fox jumps over the lazy dog'))
    expect(sha256HexSync('a'.repeat(1000))).toBe(nodeSha('a'.repeat(1000)))
  })

  it('matches node crypto on UTF-8 Chinese and emoji', () => {
    const cases = ['星幕影院', '影帝小明', '沙丘 2 · 4K', '一起看 🎬', '  首尾空格  ', 'a\nb\tc']
    for (const s of cases) {
      expect(sha256HexSync(s)).toBe(nodeSha(s))
    }
  })

  it('utf8 encoder emits multibyte sequences', () => {
    expect(utf8Bytes('A')).toEqual([0x41])
    expect(utf8Bytes('é')).toEqual([0xc3, 0xa9])
    expect(utf8Bytes('中')).toEqual([0xe4, 0xb8, 0xad])
    expect(utf8Bytes('🎬')).toEqual([0xf0, 0x9f, 0x8e, 0xac])
  })
})

describe('quark owner tag parity', () => {
  const sha = async (s: string): Promise<string> => nodeSha(s)

  it('is first 12 hex of sha256(starbase-qk prefix + trimmed nickname)', async () => {
    for (const nick of ['影帝小明', 'user-42', '  spaced  ', '星幕']) {
      const expected = nodeSha(`starbase-qk:${nick.trim()}`).substring(0, 12)
      expect(quarkOwnerTag(nick)).toBe(expected)
      expect(quarkOwnerTag(nick)).toBe(await computeOwnerAccountTag(nick, sha))
    }
  })

  it('empty / whitespace nickname yields empty tag', () => {
    expect(quarkOwnerTag('')).toBe('')
    expect(quarkOwnerTag('   ')).toBe('')
  })
})
