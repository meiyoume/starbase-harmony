import { describe, it, expect } from 'vitest'
import {
  QUARK_COOKIE_URLS, QUARK_DESKTOP_UA, mergeQuarkCookies, shouldBlockQuarkUrl, stripWebViewMark, cookieHasSession, mergeSetCookies,
} from '../core/src/main/ets/quark/login-cookies'

describe('quark login cookies', () => {
  it('reads five domains in priority order with drive-pc first', () => {
    expect(QUARK_COOKIE_URLS).toEqual([
      'https://drive-pc.quark.cn/', 'https://pan.quark.cn/', 'https://drive-h.quark.cn/', 'https://drive.quark.cn/', 'https://quark.cn/',
    ])
    expect(QUARK_DESKTOP_UA).toContain('Windows NT 10.0')
  })

  it('merges domains with the first occurrence winning', () => {
    // drive-pc 的 __pus 是当前客户端的新值，父域的是老值 —— 必须保留 drive-pc 的
    const merged = mergeQuarkCookies(['a=1; __pus=NEW', 'b=2; __pus=OLD; a=stale', '__puus=TOKEN'])
    expect(merged).toBe('a=1; __pus=NEW; b=2; __puus=TOKEN')
  })

  it('drops empty and malformed fragments and keeps insertion order', () => {
    expect(mergeQuarkCookies(['; ;a=1;;no-equals;=x;', 'b = 2 ;  c=3'])).toBe('a=1; b=2; c=3')
    expect(mergeQuarkCookies([])).toBe('')
    expect(mergeQuarkCookies(['', '   '])).toBe('')
  })

  it('the merge direction is the opposite of set-cookie absorption', () => {
    // 多域合并：先出现的优先
    expect(mergeQuarkCookies(['k=FIRST', 'k=SECOND'])).toBe('k=FIRST')
    // Set-Cookie 吸收：后来的覆盖已有的
    const absorbed = mergeSetCookies('k=FIRST', ['k=SECOND'])
    expect(absorbed.changed).toBe(true)
    expect(absorbed.cookie).toBe('k=SECOND')
  })

  it('detects a session only when a session key is present', () => {
    expect(cookieHasSession('__puus=abc; _UP_A=x')).toBe(true)
    expect(cookieHasSession('__pus=abc')).toBe(true)
    expect(cookieHasSession('__PUS=abc')).toBe(true)
    expect(cookieHasSession('other=1; b-user-id=42')).toBe(false)
    expect(cookieHasSession('')).toBe(false)
  })

  it('blocks non-http schemes that would blank the login page', () => {
    for (const bad of ['quark://open', 'ucbrowser://x', 'intent://scan', 'alipays://pay', 'about:blank', 'javascript:void(0)']) {
      expect(shouldBlockQuarkUrl(bad), bad).toBe(true)
    }
    for (const ok of ['https://pan.quark.cn/', 'http://quark.cn/', 'https://uop.quark.cn/login']) {
      expect(shouldBlockQuarkUrl(ok), ok).toBe(false)
    }
    expect(shouldBlockQuarkUrl('')).toBe(false)
  })

  it('strips the embedded-webview mark from the user agent', () => {
    expect(stripWebViewMark('Mozilla/5.0 (Linux; wv) Chrome/120; wv Safari/537.36')).toBe('Mozilla/5.0 (Linux) Chrome/120 Safari/537.36')
    expect(stripWebViewMark('Mozilla/5.0 (Windows NT 10.0) Chrome/120')).toBe('Mozilla/5.0 (Windows NT 10.0) Chrome/120')
  })
})
