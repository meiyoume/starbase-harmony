import { describe, it, expect } from 'vitest'
import { parseQuarkShare, shareLinkOf, buildShareLink, shareIdOf, strictShareIdOf, passcodeOf, isBareShareId } from '../core/src/main/ets/quark/share-parser'
import {
  extOf, isVideo, isSubtitle, isArchive, isExplicitNonVideo, nonVideoLabel, nonVideoHint, tagsOf, formatSize,
} from '../core/src/main/ets/quark/filename-meta'
import { classifyQuarkRisk, isSizeLimit } from '../core/src/main/ets/quark/risk'
import { describeErrorBody, humanizeError, redactText, maskSecrets, userFacingMessage, formatRemaining } from '../core/src/main/ets/quark/error-body'
import { QuarkAntiBanGuard, QuarkBlockedException, QuardTimeoutException, type GuardStore } from '../core/src/main/ets/quark/anti-ban-guard'

describe('quark share parser', () => {
  it('extracts id, passcode and title from a real share message', () => {
    const r = parseQuarkShare('我用夸克网盘给你分享了「沙丘2」，点击链接或复制整段内容，打开APP即可获取。\n链接：https://pan.quark.cn/s/abc123def456')
    expect(r).toEqual({ pwdId: 'abc123def456', passcode: null, title: '沙丘2' })
  })

  it('passcode in query wins over passcode in text', () => {
    const withQuery = parseQuarkShare('https://pan.quark.cn/s/abc123?pwd=7x8y 提取码：zzzz')
    expect(withQuery?.pwdId).toBe('abc123')
    expect(withQuery?.passcode).toBe('7x8y')
    expect(parseQuarkShare('https://pan.quark.cn/s/abc123 提取码：7x8y')?.passcode).toBe('7x8y')
    expect(parseQuarkShare('https://pan.quark.cn/s/abc123 密码:abcd')?.passcode).toBe('abcd')
  })

  it('accepts drive.quark.cn, http and 【】 titles', () => {
    expect(parseQuarkShare('http://drive.quark.cn/s/abcd1234')?.pwdId).toBe('abcd1234')
    expect(parseQuarkShare('【沙丘2】https://pan.quark.cn/s/abc123')?.title).toBe('沙丘2')
  })

  it('refuses to guess', () => {
    expect(parseQuarkShare('随便一段话')).toBeNull()
    expect(parseQuarkShare('https://pan.quark.cn/s/ab')).toBeNull()
    expect(parseQuarkShare('')).toBeNull()
    expect(parseQuarkShare(null)).toBeNull()
  })

  it('link helpers never embed the passcode in logs', () => {
    expect(shareLinkOf('abc123def')).toBe('https://pan.quark.cn/s/abc123def')
    expect(buildShareLink('abc123def', '7x8y')).toBe('https://pan.quark.cn/s/abc123def?pwd=7x8y')
    expect(buildShareLink('', 'x')).toBe('')
  })

  it('share keys normalise to bare ids', () => {
    expect(isBareShareId('abc123')).toBe(true)
    expect(isBareShareId('https://pan.quark.cn/s/abc123')).toBe(false)
    expect(shareIdOf('abc123')).toBe('abc123')
    expect(shareIdOf('https://pan.quark.cn/s/abc123?pwd=7x8y#ep=3')).toBe('abc123')
    expect(passcodeOf('https://pan.quark.cn/s/abc123?pwd=7x8y')).toBe('7x8y')
    // 去重键：取不到裸 id 时回落原串（与电脑版 shareKeyId 一致）；严格判定则返回空
    // 注意 `nonsense` 恰好是 8 位字母数字，形态上与裸 shareId 无法区分 —— 判定为 id 是正确行为
    expect(shareIdOf('nonsense')).toBe('nonsense')
    expect(strictShareIdOf('nonsense')).toBe('nonsense')
    expect(strictShareIdOf('not-a-share-key!')).toBe('')
    expect(shareIdOf('not-a-share-key!')).toBe('not-a-share-key!')
    expect(strictShareIdOf('https://pan.quark.cn/s/abc123')).toBe('abc123')
    expect(shareIdOf('')).toBe('')
  })
})

describe('file name meta', () => {
  it('tags come out in a fixed order, de-duplicated, with word boundaries', () => {
    // 与母本规则一致：杜比视界只认「杜比视界 / DOLBY VISION / DOVI」，不认缩写 DV
    expect(tagsOf('沙丘2.4K.HDR.DV.2160p.WEB-DL.H265.mkv')).toEqual(['4K', 'HDR', 'HEVC', 'MKV', 'WEB-DL'])
    expect(tagsOf('沙丘2.4K.HDR.DOLBY.VISION.mkv')).toEqual(['4K', 'HDR', '杜比视界', 'MKV'])
    expect(tagsOf('4Korners.2024')).toEqual([])
    expect(tagsOf('4K.HDR.4K')).toEqual(['4K', 'HDR'])
    expect(tagsOf('8k uhd demo')).toEqual(['8K', '4K'])
  })

  it('video whitelist, archive and subtitle detection', () => {
    expect(isVideo('a.mkv')).toBe(true)
    expect(isVideo('a.TS')).toBe(true)
    expect(isVideo('a.tsv')).toBe(false)
    expect(isVideo('a.part')).toBe(false)
    expect(isVideo('noext')).toBe(false)
    expect(isVideo('.hidden')).toBe(false)
    expect(isArchive('a.zip')).toBe(true)
    expect(isArchive('a.001')).toBe(true)
    expect(isSubtitle('a.ass')).toBe(true)
    expect(isSubtitle('a.srt')).toBe(true)
    expect(isExplicitNonVideo('a.nfo')).toBe(true)
    expect(isExplicitNonVideo('a.m4a')).toBe(true)
  })

  it('non-video labels and actionable hints', () => {
    expect(nonVideoLabel('a.mkv')).toBe('')
    expect(nonVideoLabel('a.zip')).toBe('压缩包')
    expect(nonVideoLabel('a.srt')).toBe('字幕')
    expect(nonVideoLabel('a.png')).toBe('图片')
    expect(nonVideoLabel('a.pdf')).toBe('文档')
    expect(nonVideoLabel('noext')).toBe('文件')
    expect(nonVideoHint('a.rar')).toContain('压缩包')
    expect(nonVideoHint('a.ass')).toContain('字幕文件')
    expect(nonVideoHint('a.jpg')).toContain('图片')
    expect(nonVideoHint('a.xyz')).toContain('不支持直接播放')
  })

  it('size formatting follows 1024 base', () => {
    expect(formatSize(0)).toBe('0 B')
    expect(formatSize(512)).toBe('512 B')
    expect(formatSize(1536)).toBe('1.5 KB')
    expect(formatSize(100 * 1024 * 1024)).toBe('100 MB')
    expect(formatSize(5 * 1024 * 1024 * 1024)).toBe('5.0 GB')
  })
})

describe('quark risk classification', () => {
  it('known risk codes', () => {
    expect(classifyQuarkRisk({ code: 23019 })).toBe('需要滑块/人机验证')
    expect(classifyQuarkRisk({ code: 23020 })).toBe('请求被风控拦截')
  })

  it('23018 splits into size-limit (pass) vs rate-limit (trip)', () => {
    expect(classifyQuarkRisk({ code: 23018, message: 'download file size limit' })).toBeNull()
    expect(classifyQuarkRisk({ code: 23018, message: '操作过于频繁，请稍后再试' })).toBe('操作过于频繁（服务端限流）')
    expect(classifyQuarkRisk({ code: 23018 })).toBe('操作过于频繁（服务端限流）')
    expect(isSizeLimit({ code: 23018, message: 'file too large' })).toBe(true)
    expect(isSizeLimit({ code: 23018, message: '操作过于频繁' })).toBe(false)
    expect(isSizeLimit({ code: 23019, message: 'file size' })).toBe(false)
  })

  it('auth expiry is not a ban signal', () => {
    expect(classifyQuarkRisk({ code: 31001 })).toBeNull()
    expect(classifyQuarkRisk({ code: 31002 })).toBeNull()
    expect(classifyQuarkRisk({ code: 31004 })).toBeNull()
  })

  it('semantic keywords catch codes that changed', () => {
    expect(classifyQuarkRisk({ code: 99999, message: '操作过于频繁' })).toContain('服务端风控')
    expect(classifyQuarkRisk({ code: 99999, message: 'needs captcha' })).toContain('服务端风控')
    expect(classifyQuarkRisk({ ok: false, status: 500, code: 23077 })).toBe('服务端风控拦截')
    expect(classifyQuarkRisk({ code: 0, message: 'ok' })).toBeNull()
    expect(classifyQuarkRisk(null)).toBeNull()
  })
})

describe('error body', () => {
  it('describes only whitelisted scalar fields and masks secrets', () => {
    // token 不在白名单：整个字段被丢弃，而不是带出来再打码
    const d = describeErrorBody(403, '{"status":403,"code":41013,"message":"分享受限","token":"abcdef123456","data":{"x":1}}')
    expect(d).toBe('status=403 code=41013 message=分享受限')
    // 白名单字段值里若夹带凭据，值本身会被打码
    const d2 = describeErrorBody(400, '{"code":14001,"message":"Bad Parameter: [token=abcdefghijklmnop]"}')
    expect(d2).not.toContain('abcdefghijklmnop')
    expect(d2).toContain('token=<redacted>')
    expect(describeErrorBody(502, '<html>Bad Gateway</html>')).toBe('status=502 body=<html>Bad Gateway</html>')
    expect(describeErrorBody(500, '')).toBe('status=500 body=(empty)')
    expect(describeErrorBody(500, '{"a":{"b":1},"c":{"d":2}}')).toBe('status=500 keys=[a,c]')
  })

  it('translates resource-level vs account-level failures', () => {
    expect(humanizeError(403, '{"code":41013,"message":"分享受限"}')).toEqual({ message: '这条分享受限无法访问，请换下一条', resourceScoped: true })
    expect(humanizeError(404, '{"code":41012}')).toEqual({ message: '这条分享已失效或被取消，请换下一条', resourceScoped: true })
    expect(humanizeError(400, '{"code":41008}').message).toContain('提取码')
    expect(humanizeError(404, '')).toEqual({ message: '这条分享已失效或被取消，请换下一条', resourceScoped: true })
    expect(humanizeError(429, '')).toEqual({ message: '夸克提醒请求太频繁，请稍等一会儿再试', resourceScoped: false })
    expect(humanizeError(401, '')).toEqual({ message: '夸克登录态已失效，请重新登录', resourceScoped: false })
    expect(humanizeError(502, '{"code":50003}').resourceScoped).toBe(false)
    const other = humanizeError(500, '{"code":777,"message":"boom"}')
    expect(other.message).toBe('夸克接口返回 500 / code=777：boom')
  })

  it('redaction removes cookies, signed query params and long tokens', () => {
    expect(redactText('?sign=abc123&kps=zzz&pwd_id=deadbeef&x=1')).toBe('?sign=***&kps=***&pwd_id=***&x=1')
    expect(redactText('Cookie: __puus=secret; a=b')).toBe('Cookie: ***')
    expect(redactText('Set-Cookie: __puus=newtoken; Path=/')).toBe('Set-Cookie: ***')
    expect(redactText('__puus=abc; __pus=def')).toBe('__puus=***; __pus=***')
    expect(redactText('token=' + 'a'.repeat(40))).toBe('token=***(40)')
    expect(redactText('')).toBe('')
    expect(maskSecrets('password= hunter2 x')).toBe('password=<redacted> x')
  })

  it('user-facing message falls back for technical or cancelled errors', () => {
    expect(userFacingMessage(null, '默认')).toBe('默认')
    expect(userFacingMessage({ message: 'u1 was cancelled' }, '默认')).toBe('默认')
    expect(userFacingMessage({ message: 'java.lang.RuntimeException' }, '默认')).toBe('默认')
    expect(userFacingMessage({ message: '这条分享已失效' }, '默认')).toBe('这条分享已失效')
    expect(userFacingMessage({ message: 'SocketTimeoutException' }, '默认')).toBe('请求超时，请稍后重试')
    expect(userFacingMessage({ message: 'Connection reset by peer' }, '默认')).toBe('网络连接中断，请稍后重试')
    expect(userFacingMessage({ message: 'SSL handshake failed' }, '默认')).toBe('安全连接失败，请检查网络或系统时间')
  })

  it('cooldown text rounds up', () => {
    expect(formatRemaining(1)).toBe('00:01')
    expect(formatRemaining(59999)).toBe('01:00')
    expect(formatRemaining(0)).toBe('00:00')
  })
})

describe('anti-ban guard', () => {
  function harness() {
    let now = 100000
    const waits: number[] = []
    const store: GuardStore = {
      value: 0,
      getCooldownUntil(): number {
        return this.value
      },
      setCooldownUntil(ms: number): void {
        this.value = ms
      },
    }
    const guard = new QuarkAntiBanGuard({
      store,
      clock: () => now,
      delayFn: (ms) => {
        waits.push(ms)
        now += ms
        return Promise.resolve()
      },
      random: () => 0,
    })
    return { guard, store, waits, advance: (ms: number) => { now += ms } }
  }

  it('serialises requests and keeps a minimum gap between them', async () => {
    const h = harness()
    const order: number[] = []
    const work = (n: number) => async (): Promise<number> => {
      order.push(n)
      return n
    }
    const p1 = h.guard.run(work(1))
    const p2 = h.guard.run(work(2))
    expect(await Promise.all([p1, p2])).toEqual([1, 2])
    // 第二个请求必须先等满 800ms 抖动间隔
    expect(h.waits).toEqual([800])
  })

  it('jitter is applied on top of the base gap', async () => {
    let now = 0
    const waits: number[] = []
    const g = new QuarkAntiBanGuard({
      clock: () => now,
      delayFn: (ms) => {
        waits.push(ms)
        now += ms
        return Promise.resolve()
      },
      random: () => 400,
    })
    await g.run(async () => 1)
    // 两次请求之间没有真实时间流逝：必须等满 baseGap + jitter
    await g.run(async () => 2)
    expect(waits).toEqual([1200])
  })

  it('no wait is needed when enough real time has already passed', async () => {
    let now = 0
    const waits: number[] = []
    const g = new QuarkAntiBanGuard({
      clock: () => now,
      delayFn: (ms) => {
        waits.push(ms)
        return Promise.resolve()
      },
      random: () => 0,
    })
    await g.run(async () => 1)
    now += 5000
    await g.run(async () => 2)
    expect(waits).toEqual([])
  })

  it('trips on 429 and persists the cooldown', () => {
    const h = harness()
    expect(h.guard.noteHttpStatus(429)).toBe(true)
    expect(h.guard.isCoolingDown()).toBe(true)
    expect(h.guard.remainingCooldownMs()).toBe(15 * 60 * 1000)
    expect(h.store.getCooldownUntil()).toBe(100000 + 15 * 60 * 1000)
    expect(h.guard.cooldownText()).toBe('15:00')
  })

  it('trips on the second consecutive 403, a success resets the count', () => {
    const h = harness()
    expect(h.guard.noteHttpStatus(403)).toBe(false)
    expect(h.guard.noteHttpStatus(403)).toBe(true)
    const g2 = harness().guard
    g2.noteHttpStatus(403)
    g2.noteHttpStatus(200)
    expect(g2.noteHttpStatus(403)).toBe(false)
  })

  it('share-scoped 403 never trips the global breaker', () => {
    const h = harness()
    expect(h.guard.noteHttpStatus(403, true)).toBe(false)
    expect(h.guard.noteHttpStatus(403, true)).toBe(false)
    expect(h.guard.isCoolingDown()).toBe(false)
  })

  it('while cooling down every request is rejected locally without queuing', async () => {
    const h = harness()
    h.guard.noteRiskSignal('需要滑块')
    let ran = false
    await expect(h.guard.run(async () => { ran = true })).rejects.toBeInstanceOf(QuarkBlockedException)
    expect(ran).toBe(false)
    expect(h.waits).toEqual([])
    expect(h.guard.remainingCooldownMs() > 0).toBe(true)
  })

  it('cooldown survives a restart because it is persisted', () => {
    const h = harness()
    h.guard.noteHttpStatus(429)
    const reopened = new QuarkAntiBanGuard({
      store: h.store,
      clock: () => 100000,
      delayFn: () => Promise.resolve(),
    })
    expect(reopened.isCoolingDown()).toBe(true)
    h.advance(16 * 60 * 1000)
    expect(h.guard.isCoolingDown()).toBe(false)
  })

  it('only the user can clear the cooldown', () => {
    const h = harness()
    h.guard.noteHttpStatus(429)
    h.guard.clearCooldownManually()
    expect(h.guard.isCoolingDown()).toBe(false)
    expect(h.store.getCooldownUntil()).toBe(0)
  })

  it('dir cache expires after 5 minutes, link cache after 20', () => {
    const h = harness()
    h.guard.cacheDirPut('0', 's', 1, ['a'])
    expect(h.guard.cacheDirGet<string[]>('0', 's', 1)).toEqual(['a'])
    h.advance(5 * 60 * 1000 + 1)
    expect(h.guard.cacheDirGet('0', 's', 1)).toBeNull()

    h.guard.cacheLinkPut('f1', { url: 'u' })
    h.advance(5 * 60 * 1000)
    expect(h.guard.cacheLinkGet<{ url: string }>('f1')?.url).toBe('u')
    h.advance(15 * 60 * 1000 + 1)
    expect(h.guard.cacheLinkGet('f1')).toBeNull()
  })

  it('invalidateDir removes only that directory, cacheStats counts entries', () => {
    const h = harness()
    h.guard.cacheDirPut('0', 's', 1, 1)
    h.guard.cacheDirPut('0', 's', 2, 2)
    h.guard.cacheDirPut('dir9', 's', 1, 3)
    h.guard.cacheLinkPut('f1', 1)
    h.guard.invalidateDir('0')
    expect(h.guard.cacheDirGet('0', 's', 1)).toBeNull()
    expect(h.guard.cacheDirGet('dir9', 's', 1)).toBe(3)
    expect(h.guard.cacheStats()).toEqual({ dirs: 1, links: 1 })
    h.guard.invalidateLink('f1')
    expect(h.guard.cacheStats()).toEqual({ dirs: 1, links: 0 })
  })

  it('a request whose critical section exceeds the limit is cut off', async () => {
    const guard = new QuarkAntiBanGuard({
      criticalTimeoutMs: 20,
      delayFn: () => Promise.resolve(),
      setTimer: (fn, ms) => setTimeout(fn, ms) as unknown as number,
      clearTimer: (id) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
    })
    await expect(guard.run(() => new Promise<void>(() => {}))).rejects.toBeInstanceOf(QuardTimeoutException)
    // 被打断后锁被释放，后续请求照常
    expect(await guard.run(async () => 'ok')).toBe('ok')
  })
})
