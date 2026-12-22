import { describe, it, expect } from 'vitest'
import {
  encodeAction, encodeAnchor, encodeEnter, encodeLeave, encodePing, encodePresence, encodeSyncPull, parseSyncDownstream, redactSyncText,
} from '../core/src/main/ets/sync/sync-protocol'
import {
  isSameSyncMedia, normalizeSyncEpisodeName, normalizeLiveChannelKey, parseSyncBarrier, syncMediaFromJson, syncMediaToJson,
  type SyncMedia,
} from '../core/src/main/ets/sync/sync-models'
import {
  estimateClock, expectedPosMs, decideCorrection, seekLeadMs, ClockWindow, RemoteCommandGate,
  onPeerBuffering, bufferTick, onLocalBuffering, onUserPause, onUserPlay, INITIAL_MUTUAL_BUFFER_STATE, HINT_PEER_BUFFERING,
  generateSyncRoomId, encodeSyncInvite, decodeSyncInvite, isSyncInviteValid, base64UrlEncodeBytes, base64UrlDecodeBytes, utf8Encode, utf8Decode,
} from '../core/src/main/ets/sync/sync-math'
import {
  WatchTogetherClient, pickPrimaryPeer, initialSyncState, SYNC_BACKOFF_MS, SYNC_CLOSE_REPLACED,
  type SyncSocketHandle, type SyncSocketTransport, type SyncBindingStore, type SyncState, type SyncToastEvent, type RemoteSyncEvent,
} from '../core/src/main/ets/sync/sync-client'

const share = (url: string, ep: string, fid = '', extra: Partial<Extract<SyncMedia, { kind: 'quark_share' }>> = {}): SyncMedia => ({
  kind: 'quark_share', shareUrl: url, passcode: '', title: '片', episodeName: ep, sourceShareFid: fid, episodeIndex: 0,
  pdirFid: '', driveFid: '', drivePdirFid: '', ownerTag: '', ...extra,
})

describe('sync protocol codec', () => {
  it('encodes upstream messages in the wire format shared by all three platforms', () => {
    expect(JSON.parse(encodeEnter('room1234', 'client1234', 's3cret', '小明', 'watching', 42))).toEqual({
      type: 'enter', v: 1, roomId: 'room1234', clientId: 'client1234', secret: 's3cret', nickname: '小明', mode: 'watching', caps: ['ready-barrier'], rttMs: 42,
    })
    expect(JSON.parse(encodeEnter('r', 'c', 's', 'n', 'idle', 0))).not.toHaveProperty('rttMs')
    expect(JSON.parse(encodeAction({ kind: 'play', positionMs: 1000, speed: 1.5 }))).toEqual({ type: 'play', positionMs: 1000, speed: 1.5 })
    expect(JSON.parse(encodeAction({ kind: 'play', positionMs: null, speed: null }))).toEqual({ type: 'play' })
    expect(JSON.parse(encodeAction({ kind: 'pause', positionMs: 500 }))).toEqual({ type: 'pause', positionMs: 500 })
    expect(JSON.parse(encodeAction({ kind: 'seek', positionMs: 9000 }))).toEqual({ type: 'seek', positionMs: 9000 })
    expect(JSON.parse(encodeAction({ kind: 'speed', speed: 2 }))).toEqual({ type: 'speed', speed: 2 })
    expect(JSON.parse(encodeAction({ kind: 'buffering', buffering: true }))).toEqual({ type: 'buffering', buffering: true })
    expect(JSON.parse(encodeAction({ kind: 'ready', barrierId: 'b1' }))).toEqual({ type: 'ready', barrierId: 'b1' })
    const media = share('https://pan.quark.cn/s/abc12345', '第1集', 'f1', { pdirFid: 'd1', ownerTag: 'ownertag1234' })
    expect(JSON.parse(encodeAction({ kind: 'media_change', media }))).toEqual({
      type: 'media_change', playing: true,
      media: { kind: 'quark_share', shareUrl: 'https://pan.quark.cn/s/abc12345', passcode: '', title: '片', episodeName: '第1集', sourceShareFid: 'f1', episodeIndex: 0, pdirFid: 'd1', ownerTag: 'ownertag1234' },
    })
    expect(JSON.parse(encodePresence('idle'))).toEqual({ type: 'presence', mode: 'idle' })
    expect(JSON.parse(encodeLeave())).toEqual({ type: 'leave' })
    expect(JSON.parse(encodePing(111, 20))).toEqual({ type: 'ping', clientTime: 111, rttMs: 20 })
    expect(JSON.parse(encodePing(111, null))).toEqual({ type: 'ping', clientTime: 111 })
    expect(JSON.parse(encodeAnchor(-5, true, 1.25, 'peer1'))).toEqual({ type: 'anchor', positionMs: 0, playing: true, speed: 1.25, respondTo: 'peer1' })
    expect(JSON.parse(encodeAnchor(10, false, 1, null))).toEqual({ type: 'anchor', positionMs: 10, playing: false, speed: 1 })
    expect(JSON.parse(encodeSyncPull())).toEqual({ type: 'sync_pull' })
  })

  it('parses every downstream message type and ignores junk', () => {
    const snap = parseSyncDownstream(JSON.stringify({
      type: 'state_snapshot', roomId: 'room1234', liveAnchor: true, media: { kind: 'live_channel', channelId: 'cctv:cctv1', channelName: 'CCTV-1 综合' },
      playing: true, basePosMs: 100, speed: 1.5, serverTime: 1000, seq: 7,
      members: [{ clientId: 'a', nickname: 'A', mode: 'watching' }, { clientId: 'b', nickname: 'B', mode: 'x', buffering: true }],
      barrier: { barrierId: 'barrier01', ready: ['a'], members: ['a', 'b'], total: 2, timeoutMs: 12000 },
    }))
    expect(snap).toEqual({
      type: 'state_snapshot', roomId: 'room1234', liveAnchor: true,
      snapshot: {
        roomId: 'room1234', media: { kind: 'live_channel', channelId: 'cctv:cctv1', channelName: 'CCTV-1 综合' },
        playing: true, basePosMs: 100, speed: 1.5, serverTime: 1000, seq: 7,
        members: [{ clientId: 'a', nickname: 'A', presence: 'watching', buffering: false }, { clientId: 'b', nickname: 'B', presence: 'idle', buffering: true }],
        barrier: { id: 'barrier01', ready: ['a'], members: ['a', 'b'], total: 2, timeoutMs: 12000 },
      },
    })
    const state = parseSyncDownstream(JSON.stringify({
      type: 'state', op: 'seek', seq: 9, serverTime: 2000, playing: false, basePosMs: 300, speed: 1, from: { clientId: 'a', nickname: 'A' },
      barrierId: '', startAtServerTime: 0, barrier: null, members: [],
    }))
    expect(state).toMatchObject({ type: 'state', op: 'seek', seq: 9, serverTime: 2000, playing: false, basePosMs: 300, from: { clientId: 'a', nickname: 'A', presence: 'idle' } })
    expect(parseSyncDownstream('{"type":"ack","op":"play","seq":3,"serverTime":5}')).toEqual({ type: 'ack', op: 'play', seq: 3, serverTime: 5 })
    expect(parseSyncDownstream('{"type":"barrier_status","barrierId":"b","ready":["a"],"members":["a","b"],"total":2,"cancelled":false,"serverTime":1,"timeoutMs":9000}'))
      .toEqual({ type: 'barrier_status', barrierId: 'b', ready: 1, members: 2, total: 2, cancelled: false, serverTime: 1, timeoutMs: 9000 })
    expect(parseSyncDownstream('{"type":"peer_status","roomId":"r","members":[{"clientId":"a","nickname":"A"}],"changed":{"clientId":"a","nickname":"A","mode":"idle"}}'))
      .toMatchObject({ type: 'peer_status', roomId: 'r', members: [{ clientId: 'a' }], changed: { clientId: 'a' } })
    expect(parseSyncDownstream('{"type":"peer_buffering","from":null,"buffering":true,"serverTime":1}')).toEqual({ type: 'peer_buffering', from: null, buffering: true, serverTime: 1 })
    expect(parseSyncDownstream('{"type":"peer_watching","from":{"clientId":"a","nickname":"A"},"media":null,"title":"T","serverTime":1}'))
      .toMatchObject({ type: 'peer_watching', title: 'T', media: null, from: { clientId: 'a' } })
    expect(parseSyncDownstream('{"type":"report_pos","requesterId":"a"}')).toEqual({ type: 'report_pos', requesterId: 'a' })
    expect(parseSyncDownstream('{"type":"sync_tick","roomId":"r","serverTime":1,"basePosMs":2,"playing":true,"speed":"1.5","media":null,"from":null}'))
      .toEqual({ type: 'sync_tick', roomId: 'r', serverTime: 1, basePosMs: 2, playing: true, speed: 1, media: null, from: null })
    expect(parseSyncDownstream('{"type":"pong","clientTime":10,"serverTime":20}')).toEqual({ type: 'pong', clientTime: 10, serverTime: 20 })
    expect(parseSyncDownstream('{"type":"error","code":"AUTH_FAILED","message":"bad secret"}')).toEqual({ type: 'error', code: 'AUTH_FAILED', message: 'bad secret' })
    for (const junk of ['', 'not json', 'null', '{"type":"unknown"}']) {
      expect(parseSyncDownstream(junk), junk).toBeNull()
    }
    // 只有 type、其余字段缺失：按空值补齐（与母本 opt* 语义一致），不抛异常
    expect(parseSyncDownstream('{"type":"state_snapshot"}')).toEqual({
      type: 'state_snapshot', roomId: '', liveAnchor: false,
      snapshot: { roomId: '', media: null, playing: false, basePosMs: 0, speed: 1, serverTime: 0, seq: 0, members: [], barrier: null },
    })
    expect(parseSyncDownstream('{"type":"state","speed":0}')).toMatchObject({ type: 'state', speed: 1, media: null, from: null })
  })

  it('redacts secrets, invite codes and passcodes from log text', () => {
    expect(redactSyncText('enter {"secret":"abc","passcode":"1234"} STARBASE-SYNC://XXXX passcode=zzz', 'abc'))
      .toBe('enter {"secret":"***","passcode":"***"} STARBASE-SYNC://*** passcode=***')
    expect(redactSyncText('token abc here', 'abc')).toBe('token *** here')
    expect(redactSyncText('', 'abc')).toBe('')
  })
})

describe('sync models', () => {
  it('round-trips every media kind through the wire format and rejects broken input', () => {
    const media: SyncMedia[] = [
      share('https://pan.quark.cn/s/abc12345', 'E01', 'fid1', { pdirFid: 'p1', driveFid: 'dr1', drivePdirFid: 'dp1', ownerTag: 'ow1', passcode: 'pw' }),
      { kind: 'quark_drive', driveFid: 'dr1', drivePdirFid: 'dp', title: 'T', episodeName: 'E', episodeIndex: 2, ownerTag: 'ow', shareError: 'err' },
      { kind: 'cms_vod', siteKey: 'sk', vodId: 'vd', title: 'T', lineName: 'L', episodeIndex: 3 },
      { kind: 'live_channel', channelId: 'cctv:cctv1', channelName: 'CCTV-1 综合' },
    ]
    for (const m of media) {
      expect(syncMediaFromJson(syncMediaToJson(m)), m.kind).toEqual(m)
    }
    expect(syncMediaFromJson({ kind: 'quark_drive', driveFid: '  ' })).toBeNull()
    expect(syncMediaFromJson({ kind: 'nope' })).toBeNull()
    expect(syncMediaFromJson(null)).toBeNull()
    // 空白可选字段不进线格式
    expect(syncMediaToJson(share('https://pan.quark.cn/s/abc12345', 'E'))).not.toHaveProperty('pdirFid')
    expect(syncMediaToJson({ kind: 'quark_drive', driveFid: 'd', drivePdirFid: '', title: 'T', episodeName: '', episodeIndex: 0, ownerTag: '', shareError: '' })).toEqual({ kind: 'quark_drive', driveFid: 'd', title: 'T', episodeName: '', episodeIndex: 0 })
  })

  it('treats media as the same across platforms', () => {
    expect(isSameSyncMedia(null, null)).toBe(false)
    const a = share('https://pan.quark.cn/s/abc12345', '第1集')
    expect(isSameSyncMedia(a, a)).toBe(true)
    // 同账号 driveFid 命中即同一集
    expect(isSameSyncMedia(share('https://pan.quark.cn/s/aaa111', 'x', 'f1', { driveFid: 'dr1' }), { kind: 'quark_drive', driveFid: 'dr1', drivePdirFid: '', title: 'T', episodeName: '', episodeIndex: 0, ownerTag: '', shareError: '' })).toBe(true)
    // 分享 id 不同
    expect(isSameSyncMedia(a, share('https://pan.quark.cn/s/zzz99999', '第1集'))).toBe(false)
    // sourceShareFid 都有时以它为准
    expect(isSameSyncMedia(share('https://pan.quark.cn/s/abc12345', 'A', 'f1'), share('https://pan.quark.cn/s/abc12345', 'B', 'f1'))).toBe(true)
    expect(isSameSyncMedia(share('https://pan.quark.cn/s/abc12345', 'A', 'f1'), share('https://pan.quark.cn/s/abc12345', 'A', 'f2'))).toBe(false)
    // 目录不同的两集绝不是同一集
    expect(isSameSyncMedia(share('https://pan.quark.cn/s/abc12345', '第1集', '', { pdirFid: 'd1' }), share('https://pan.quark.cn/s/abc12345', '第1集', '', { pdirFid: 'd2' }))).toBe(false)
    // 文件名归一化后相同
    expect(isSameSyncMedia(share('https://pan.quark.cn/s/abc12345', 'Show.S02E05.[2160p].mkv'), share('https://pan.quark.cn/s/abc12345', 'show s02e05 (1080p)'))).toBe(true)
    // 都没有文件名时退回集序号
    expect(isSameSyncMedia(share('https://pan.quark.cn/s/abc12345', '', '', { episodeIndex: 2 }), share('https://pan.quark.cn/s/abc12345', '', '', { episodeIndex: 2 }))).toBe(true)
    // 直播：频道 id 或归一化台名
    const cctv1 = (name: string): SyncMedia => ({ kind: 'live_channel', channelId: '', channelName: name })
    expect(isSameSyncMedia(cctv1('CCTV-1 综合'), { kind: 'live_channel', channelId: 'cctv:cctv1', channelName: '' })).toBe(true)
    expect(isSameSyncMedia(cctv1('CCTV-5+ 体育赛事'), cctv1('CCTV5+'))).toBe(true)
    expect(isSameSyncMedia(cctv1('湖南卫视'), cctv1('浙江卫视'))).toBe(false)
    expect(isSameSyncMedia(a, cctv1('x'))).toBe(false)
    // 与母本正则一致：`\d+` 分支先命中，`CCTV-4K` / `CCTV4K` 都归一为 cctv4
    expect(normalizeLiveChannelKey('CCTV-4K')).toBe('cctv4')
    expect(normalizeLiveChannelKey('CCTV4K')).toBe('cctv4')
    // `4k` 分支只在数字分支不命中时才生效（例如前面没有可匹配的数字）
    expect(normalizeLiveChannelKey('CCTV 5+')).toBe('cctv5+')
    expect(normalizeLiveChannelKey('CCTV-16 奥林匹克')).toBe('cctv16')
    expect(normalizeLiveChannelKey('CCTV:湖南卫视 HD')).toBe('湖南卫视')
    expect(normalizeLiveChannelKey('  ')).toBe('')
    expect(normalizeSyncEpisodeName('【4K】第1集.mp4')).toBe('第1集')
    expect(normalizeSyncEpisodeName('...')).toBe('...')
  })

  it('parses barriers with a default timeout and a total of at least the member count', () => {
    expect(parseSyncBarrier(null)).toBeNull()
    expect(parseSyncBarrier({ barrierId: '' })).toBeNull()
    expect(parseSyncBarrier({ barrierId: 'b', members: ['a', 'b', 'c'] })).toEqual({ id: 'b', ready: [], members: ['a', 'b', 'c'], total: 3, timeoutMs: 25000 })
  })
})

describe('sync math', () => {
  it('estimates the clock offset from a symmetric ping/pong pair', () => {
    // offset = serverTime − (sent + rtt/2) = 5050 − 1050
    expect(estimateClock(1000, 5050, 1100)).toEqual({ rttMs: 100, offsetMs: 4000 })
    expect(estimateClock(1100, 5000, 1000)).toEqual({ rttMs: 0, offsetMs: 3900 })
    expect(expectedPosMs(1000, 1000, 2000, 0, 1)).toBe(2000)
    expect(expectedPosMs(1000, 1000, 2000, 500, 2)).toBe(4000)
    // serverTime 之前 500ms：外推回退 500ms，仍是 500
    expect(expectedPosMs(1000, 1000, 500, 0, 1)).toBe(500)
    // 外推到负数时钳到 0
    expect(expectedPosMs(100, 1000, 0, 0, 1)).toBe(0)
    expect(expectedPosMs(1000, 1000, 2000, 0, 0)).toBe(2000)
  })

  it('applies the four-level correction ladder', () => {
    const decide = (local: number, expected: number, speed = 1): { kind: string; targetPosMs?: number; rate?: number } => decideCorrection(local, expected, false, speed)
    expect(decide(1000, 1000)).toEqual({ kind: 'none' })
    expect(decide(1119, 1000)).toEqual({ kind: 'none' })
    expect(decide(1120, 1000)).toEqual({ kind: 'gentle_rate', rate: 0.96 })
    expect(decide(880, 1000)).toEqual({ kind: 'gentle_rate', rate: 1.04 })
    expect(decide(1350, 1000)).toEqual({ kind: 'gentle_rate', rate: 0.88 })
    expect(decide(650, 1000)).toEqual({ kind: 'gentle_rate', rate: 1.12 })
    // 偏差越接近 1500 追得越快：1499ms 处约 ±20%
    expect(decide(2499, 1000).rate).toBeGreaterThan(0.7999)
    expect(decide(2499, 1000).rate).toBeLessThan(0.8001)
    expect(decide(2500, 1000)).toEqual({ kind: 'hard_seek', targetPosMs: 1000 })
    expect(decide(0, 1600)).toEqual({ kind: 'hard_seek', targetPosMs: 1600 })
    expect(decideCorrection(1000, 1000, true, 1)).toEqual({ kind: 'hard_seek', targetPosMs: 1000 })
    expect(decide(1150, 1000, 2)).toEqual({ kind: 'gentle_rate', rate: 1.92 })
    expect(decide(1150, 1000, 0)).toEqual({ kind: 'gentle_rate', rate: 0.96 })
  })

  it('compensates hard seeks only for the player seek latency', () => {
    expect(seekLeadMs(0, 1)).toBe(100)
    expect(seekLeadMs(900, 1)).toBe(100)
    expect(seekLeadMs(1800, 1)).toBe(180)
    expect(seekLeadMs(5000, 1)).toBe(180)
    expect(seekLeadMs(1800, 2)).toBe(360)
  })

  it('filters the clock with the median offset of the three lowest-rtt samples', () => {
    const w = new ClockWindow(8)
    w.add({ rttMs: 100, offsetMs: 10 })
    expect(w.bestOffsetMs).toBe(10)
    w.add({ rttMs: 900, offsetMs: 999 })
    w.add({ rttMs: 80, offsetMs: 20 })
    w.add({ rttMs: 60, offsetMs: 30 })
    // 最低 RTT 的三个是 60/80/100 → 中位数 20；900ms 尖峰被滤掉
    expect(w.bestRttMs).toBe(60)
    expect(w.bestOffsetMs).toBe(20)
    expect(w.count).toBe(4)
    for (let i = 0; i < 6; i++) {
      w.add({ rttMs: 50 + i, offsetMs: 100 + i })
    }
    expect(w.count).toBe(8)
    w.reset()
    expect(w.count).toBe(0)
    expect(w.bestOffsetMs).toBe(0)
  })

  it('drops out-of-order seqs and tracks re-entrant remote apply depth', () => {
    const g = new RemoteCommandGate(-1)
    expect(g.accept(1)).toBe(true)
    expect(g.accept(1)).toBe(false)
    expect(g.accept(0)).toBe(false)
    expect(g.accept(5)).toBe(true)
    expect(g.lastApplied()).toBe(5)
    expect(g.isApplyingRemote()).toBe(false)
    g.withRemoteApply(() => {
      expect(g.isApplyingRemote()).toBe(true)
      g.withRemoteApply(() => {
        expect(g.isApplyingRemote()).toBe(true)
      })
    })
    expect(g.isApplyingRemote()).toBe(false)
    g.reset(9)
    expect(g.accept(9)).toBe(false)
    expect(g.accept(10)).toBe(true)
  })
})

describe('mutual buffer policy', () => {
  it('pauses for a peer only after the 1500ms grace period', () => {
    let t = onPeerBuffering(INITIAL_MUTUAL_BUFFER_STATE, true, 1000)
    expect(t.decision).toBe('none')
    expect(t.state.peerBuffering).toBe(true)
    expect(bufferTick(t.state, 2499).decision).toBe('none')
    t = bufferTick(t.state, 2500)
    expect(t.decision).toBe('pause_for_peer')
    expect(t.state.pausedForPeer).toBe(true)
    expect(t.state.hint).toBe(HINT_PEER_BUFFERING)
    expect(bufferTick(t.state, 9000).decision).toBe('none')
  })

  it('resumes when both sides are ready, unless the user paused', () => {
    const paused = bufferTick(onPeerBuffering(INITIAL_MUTUAL_BUFFER_STATE, true, 0).state, 1500).state
    expect(onLocalBuffering(paused, true).decision).toBe('none')
    expect(onPeerBuffering(paused, false, 2000).decision).toBe('resume_after_peer')
    const localToo = onLocalBuffering(paused, true).state
    expect(onPeerBuffering(localToo, false, 2000).decision).toBe('none')
    expect(onLocalBuffering(onPeerBuffering(localToo, false, 2000).state, false).decision).toBe('resume_after_peer')
    const userPaused = onUserPause(paused).state
    expect(userPaused.userPaused).toBe(true)
    const hint = bufferTick(onPeerBuffering(userPaused, true, 3000).state, 5000)
    expect(hint.decision).toBe('none')
    expect(hint.state.hint).toBe(HINT_PEER_BUFFERING)
    expect(bufferTick(hint.state, 6000).state).toBe(hint.state)
    const played = onUserPlay(hint.state).state
    expect(played.userPaused).toBe(false)
    expect(onPeerBuffering(played, false, 7000).decision).toBe('none')
    expect(onPeerBuffering(INITIAL_MUTUAL_BUFFER_STATE, false, 0).decision).toBe('none')
    expect(onPeerBuffering(onPeerBuffering(INITIAL_MUTUAL_BUFFER_STATE, true, 0).state, true, 5).state.peerBufferingSinceMs).toBe(0)
  })
})

describe('invite codec (interoperable with PC and Android)', () => {
  it('encodes and decodes the STARBASE-SYNC invite, even inside chat noise', () => {
    const text = encodeSyncInvite({ serverUrl: 'wss://relay.example.com/sync', secret: 'SECRET_1', roomId: 'AbCd1234efGh5678', inviterName: 'YG' })
    expect(text.startsWith('【星幕一起看】复制整段打开星幕即可一键绑定：\nSTARBASE-SYNC://')).toBe(true)
    expect(decodeSyncInvite(`哈哈${text}收到`)).toEqual({ serverUrl: 'wss://relay.example.com/sync', secret: 'SECRET_1', roomId: 'AbCd1234efGh5678', inviterName: 'YG' })
    // 与 PC 端编码器字节级一致：同一条口令在两端解出同一个结果
    const pcStyle = '【星幕一起看】复制整段打开星幕即可一键绑定：\nSTARBASE-SYNC://' + base64UrlEncodeBytes(utf8Encode(JSON.stringify({ u: 'ws://127.0.0.1:8448', t: 'tok', r: 'r8r8r8r8r8r8', n: '电脑端' })))
    expect(decodeSyncInvite(pcStyle)).toEqual({ serverUrl: 'ws://127.0.0.1:8448', secret: 'tok', roomId: 'r8r8r8r8r8r8', inviterName: '电脑端' })
  })

  it('rejects malformed invites without throwing', () => {
    expect(decodeSyncInvite('nothing here')).toBeNull()
    expect(decodeSyncInvite('STARBASE-SYNC://***')).toBeNull()
    expect(decodeSyncInvite('STARBASE-SYNC://' + base64UrlEncodeBytes(utf8Encode('{bad json')))).toBeNull()
    expect(decodeSyncInvite('STARBASE-SYNC://' + base64UrlEncodeBytes(utf8Encode(JSON.stringify({ u: 'https://not-ws.example.com', t: '', r: 'AbCd1234efGh5678', n: '' }))))).toBeNull()
    expect(decodeSyncInvite('STARBASE-SYNC://' + base64UrlEncodeBytes(utf8Encode(JSON.stringify({ u: 'wss://x.example.com', t: '', r: 'short', n: '' }))))).toBeNull()
    expect(isSyncInviteValid({ serverUrl: 'wss://relay.example.com/sync', roomId: 'AbCd1234efGh5678' })).toBe(true)
    expect(isSyncInviteValid({ serverUrl: 'wss:///path', roomId: 'AbCd1234efGh5678' })).toBe(false)
    expect(isSyncInviteValid({ serverUrl: 'wss://a b', roomId: 'AbCd1234efGh5678' })).toBe(false)
    // 与母本一致：只要求 :// 后面有主机，不校验主机形态
    expect(isSyncInviteValid({ serverUrl: 'wss://a', roomId: 'AbCd1234efGh5678' })).toBe(true)
  })

  it('generates 16-char room ids from the safe alphabet', () => {
    expect(generateSyncRoomId()).toMatch(/^[A-Za-z0-9]{16}$/)
    expect(generateSyncRoomId(() => 0)).toBe('AAAAAAAAAAAAAAAA')
  })

  it('implements base64url and utf-8 without host globals', () => {
    const bytes = utf8Encode('A\u00e9\u4e2d\ud83d\ude00')
    expect(Array.from(bytes)).toEqual([0x41, 0xc3, 0xa9, 0xe4, 0xb8, 0xad, 0xf0, 0x9f, 0x98, 0x80])
    expect(utf8Decode(bytes)).toBe('A\u00e9\u4e2d\ud83d\ude00')
    expect(base64UrlEncodeBytes(new Uint8Array([0]))).toBe('AA')
    expect(base64UrlEncodeBytes(new Uint8Array([255, 255, 255]))).toBe('____')
    expect(base64UrlEncodeBytes(new Uint8Array([255, 255, 255, 255]))).toBe('_____w')
    expect(Array.from(base64UrlDecodeBytes('_____w')!)).toEqual([255, 255, 255, 255])
    expect(base64UrlDecodeBytes('a+b')).toBeNull()
    expect(Array.from(base64UrlDecodeBytes('')!)).toEqual([])
    expect(utf8Decode(new Uint8Array([0xff]))).toBe('\ufffd')
  })
})

/* ============================ 客户端状态机 ============================ */

function fakeTimers() {
  let now = 1_000_000
  let nextId = 1
  const timers = new Map<number, { at: number; fn: () => void }>()
  return {
    now: () => now,
    setTimer: (fn: () => void, ms: number): number => {
      const id = nextId++
      timers.set(id, { at: now + Math.max(0, ms), fn })
      return id
    },
    clearTimer: (id: number): void => {
      timers.delete(id)
    },
    count: () => timers.size,
    /** 推进虚拟时间，按到期顺序触发定时器 */
    async advance(ms: number): Promise<void> {
      const target = now + ms
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0]
        if (due === undefined) {
          now = target
          return
        }
        timers.delete(due[0])
        now = Math.max(now, due[1].at)
        due[1].fn()
        await Promise.resolve()
      }
    },
  }
}

interface FakeSocket extends SyncSocketHandle {
  url: string
  handlers: Parameters<SyncSocketTransport['connect']>[1]
  sent: string[]
  closed: number[]
}

function rig(bound = false, clientId = 'clientSelf1') {
  const t = fakeTimers()
  const sockets: FakeSocket[] = []
  const transport: SyncSocketTransport = {
    connect: (url, handlers) => {
      const s: FakeSocket = {
        url, handlers, sent: [], closed: [],
        send: (text) => {
          s.sent.push(text)
          return true
        },
        close: (code) => {
          s.closed.push(code)
        },
        cancel: () => {
          s.closed.push(-1)
        },
      }
      sockets.push(s)
      return s
    },
  }
  const binding = bound ? { serverUrl: 'wss://relay.example.com/sync', roomId: 'room1234', secret: 'sec', nickname: 'Nick' } : null
  const saved: unknown[] = []
  const store: SyncBindingStore = {
    isBound: () => binding !== null,
    clientId: () => clientId,
    loadBinding: () => binding,
    saveBinding: (invite, nickname) => {
      saved.push({ invite, nickname })
    },
    clearBinding: () => undefined,
    setPeerNickname: () => undefined,
  }
  const client = new WatchTogetherClient({ transport, store, nowMs: t.now, setTimer: t.setTimer, clearTimer: t.clearTimer })
  const states: SyncState[] = []
  const toasts: SyncToastEvent[] = []
  const remotes: RemoteSyncEvent[] = []
  client.onState((s) => states.push(s))
  client.onToast((e) => toasts.push(e))
  client.onRemoteEvent((e) => remotes.push(e))
  const open = (): FakeSocket => {
    const s = sockets[sockets.length - 1]
    s.handlers.onOpen(s)
    return s
  }
  const push = (s: FakeSocket, msg: unknown): void => {
    s.handlers.onMessage(JSON.stringify(msg))
  }
  /** 入房并返回已打开的 socket */
  const join = (): FakeSocket => {
    client.bindAndConnect({ serverUrl: 'wss://relay.example.com/sync', roomId: 'room1234', secret: 'sec' }, '小明')
    const s = open()
    expect(JSON.parse(s.sent[0]).type).toBe('enter')
    push(s, { type: 'state_snapshot', roomId: 'room1234', playing: false, basePosMs: 0, speed: 1, serverTime: 0, seq: 1, members: [{ clientId, nickname: '小明', mode: 'idle' }], barrier: null })
    return s
  }
  return { client, t, sockets, transport, store, saved, states, toasts, remotes, open, push, join, clientId }
}

describe('watch-together client', () => {
  it('sends enter on open and marks the room connected on the first snapshot', () => {
    const r = rig()
    expect(r.client.getState()).toEqual(initialSyncState(false, 'clientSelf1'))
    expect(r.sockets).toHaveLength(0)
    r.client.bindAndConnect({ serverUrl: 'wss://relay.example.com/sync', roomId: 'room1234', secret: 'sec' }, '  小明  ')
    expect(r.sockets).toHaveLength(1)
    expect(r.client.getState().connection).toBe('connecting')
    const s = r.open()
    expect(JSON.parse(s.sent[0])).toMatchObject({ type: 'enter', roomId: 'room1234', clientId: 'clientSelf1', secret: 'sec', nickname: '小明', mode: 'idle', caps: ['ready-barrier'] })
    r.push(s, { type: 'state_snapshot', roomId: 'room1234', playing: false, basePosMs: 0, speed: 1, serverTime: 0, seq: 1, members: [{ clientId: 'clientSelf1', nickname: '小明', mode: 'idle' }], barrier: null })
    expect(r.client.getState()).toMatchObject({ connection: 'connected', roomId: 'room1234', nickname: '小明', connectEpoch: 1, clockSamples: 0 })
    expect(r.saved).toEqual([{ invite: { serverUrl: 'wss://relay.example.com/sync', roomId: 'room1234', secret: 'sec' }, nickname: '小明' }])
    expect(r.toasts.map((x) => x.kind)).toEqual(['bound'])
    expect(r.remotes.map((e) => e.kind)).toEqual(['snapshot'])
  })

  it('reconnects silently with the saved binding', () => {
    const r = rig(true)
    expect(r.client.connectWithSavedBinding()).toBe(true)
    expect(r.client.getState().bound).toBe(true)
    const s = r.open()
    expect(JSON.parse(s.sent[0])).toMatchObject({ roomId: 'room1234', secret: 'sec', nickname: 'Nick' })
    r.push(s, { type: 'state_snapshot', roomId: 'room1234', seq: 0, members: [] })
    expect(r.toasts.map((x) => x.kind)).toEqual(['connected'])
    expect(r.saved).toEqual([])
  })

  it('applies local actions optimistically and forwards them upstream', () => {
    const r = rig()
    const s = r.join()
    r.client.sendAction({ kind: 'play', positionMs: 3000, speed: 1.5 })
    expect(JSON.parse(s.sent[s.sent.length - 1])).toEqual({ type: 'play', positionMs: 3000, speed: 1.5 })
    expect(r.client.getState().snapshot).toMatchObject({ playing: true, basePosMs: 3000, speed: 1.5 })
    r.client.sendAction({ kind: 'seek', positionMs: 9000 })
    expect(r.client.getState().snapshot.basePosMs).toBe(9000)
    r.client.setPresence('watching')
    expect(JSON.parse(s.sent[s.sent.length - 1])).toEqual({ type: 'presence', mode: 'watching' })
    expect(r.client.getState().snapshot.members[0].presence).toBe('watching')
    r.client.sendAction({ kind: 'buffering', buffering: true })
    expect(r.client.getState().snapshot.members[0].buffering).toBe(true)
  })

  it('drops stale or duplicate state packets using the seq gate', () => {
    const r = rig()
    const s = r.join()
    const before = r.client.getState().snapshot.basePosMs
    r.push(s, { type: 'state', op: 'seek', seq: 5, serverTime: 100, basePosMs: 5000, playing: false, speed: 1 })
    expect(r.client.getState().snapshot.basePosMs).toBe(5000)
    r.push(s, { type: 'state', op: 'seek', seq: 5, serverTime: 100, basePosMs: 9999, playing: false, speed: 1 })
    r.push(s, { type: 'state', op: 'seek', seq: 4, serverTime: 100, basePosMs: 1, playing: false, speed: 1 })
    expect(r.client.getState().snapshot.basePosMs).toBe(5000)
    expect(before).toBe(0)
    // ack 只推进 seq，不动时间轴
    r.push(s, { type: 'ack', op: 'play', seq: 8, serverTime: 99999 })
    expect(r.client.getState().snapshot.seq).toBe(8)
    expect(r.client.getState().snapshot.serverTime).toBe(100)
    expect(r.remotes.filter((e) => e.kind === 'state')).toHaveLength(1)
  })

  it('never emits a remote event for its own echoed action', () => {
    const r = rig()
    const s = r.join()
    r.push(s, { type: 'state', op: 'play', seq: 2, serverTime: 1, basePosMs: 0, playing: true, speed: 1, from: { clientId: 'clientSelf1', nickname: '小明' } })
    expect(r.client.getState().snapshot.playing).toBe(true)
    expect(r.remotes.filter((e) => e.kind === 'state')).toHaveLength(0)
  })

  it('learns the clock offset from pongs and uses the lowest-rtt samples', () => {
    const r = rig()
    const s = r.join()
    // 入房首包启动了 0ms 的首个校时
    r.t.advance(0)
    const pings = s.sent.filter((x) => JSON.parse(x).type === 'ping')
    expect(pings).toHaveLength(1)
    const clientTime = JSON.parse(pings[0]).clientTime
    r.push(s, { type: 'pong', clientTime, serverTime: clientTime + 5000 + 50 })
    expect(r.client.getState()).toMatchObject({ rttMs: 0, clockOffsetMs: 5050, clockSamples: 1 })
  })

  it('heartbeats in a burst and then every 8 seconds', async () => {
    const r = rig()
    const s = r.join()
    const pingTimes = (): number[] => s.sent.filter((x) => JSON.parse(x).type === 'ping').map((x) => JSON.parse(x).clientTime)
    await r.t.advance(0)
    expect(pingTimes()).toHaveLength(1)
    await r.t.advance(250)
    expect(pingTimes()).toHaveLength(2)
    await r.t.advance(250)
    await r.t.advance(300)
    await r.t.advance(300)
    expect(pingTimes()).toHaveLength(5)
    await r.t.advance(7000)
    expect(pingTimes()).toHaveLength(5)
    await r.t.advance(1000)
    expect(pingTimes()).toHaveLength(6)
    expect(pingTimes()[5] - pingTimes()[4]).toBe(8000)
  })

  it('cuts a half-open connection after 18 seconds without a pong', async () => {
    const r = rig()
    const s = r.join()
    // 先让首个校时定时器触发，socket 上才有 ping 可回
    await r.t.advance(0)
    for (let i = 0; i < 4; i++) {
      const p = s.sent.filter((x) => JSON.parse(x).type === 'ping').pop()
      r.push(s, { type: 'pong', clientTime: JSON.parse(p!).clientTime, serverTime: 0 })
      await r.t.advance(1000)
    }
    // 之后不再回 pong：超时检查发生在每次发 ping 之后（每 8s 一次），
    // 第 24s 那次 ping 时距上个 pong 已 >18s → 掐断
    await r.t.advance(17000)
    expect(s.closed).not.toContain(-1)
    await r.t.advance(8000)
    expect(s.closed).toContain(-1)
    // 真实平台的 cancel 会回调 onFailure；假传输需手动触发，客户端才切到重连
    s.handlers.onFailure(s, 'canceled')
    expect(r.client.getState().connection).toBe('reconnecting')
  })

  it('retries with exponential backoff and caps the delay at 15 seconds', async () => {
    const r = rig()
    r.client.bindAndConnect({ serverUrl: 'wss://relay.example.com/sync', roomId: 'room1234', secret: 'sec' }, '')
    // 连接尚未打开就失败：socket 上只有 connect，没有任何上行
    const delays: number[] = []
    let prev = r.t.now()
    for (let attempt = 0; attempt < SYNC_BACKOFF_MS.length; attempt++) {
      const s = r.sockets[r.sockets.length - 1]
      s.handlers.onFailure(s, 'connect failed')
      expect(r.client.getState()).toMatchObject({ connection: 'reconnecting', lastError: 'connect failed' })
      expect(r.t.count()).toBeGreaterThan(0)
      await r.t.advance(SYNC_BACKOFF_MS[attempt])
      delays.push(r.t.now() - prev)
      prev = r.t.now()
      expect(r.sockets).toHaveLength(attempt + 2)
    }
    expect(delays).toEqual([...SYNC_BACKOFF_MS])
    // 超过五次后封顶 15s 继续重试
    const last = r.sockets[r.sockets.length - 1]
    last.handlers.onFailure(last, 'x')
    await r.t.advance(15000)
    expect(r.sockets).toHaveLength(SYNC_BACKOFF_MS.length + 2)
  })

  it('stops reconnecting on auth failure or a full room', () => {
    const r = rig()
    const s = r.join()
    r.push(s, { type: 'error', code: 'AUTH_FAILED', message: 'bad secret' })
    expect(r.client.getState()).toMatchObject({ connection: 'auth_failed', lastError: 'AUTH_FAILED' })
    expect(r.toasts.map((x) => [x.kind, x.message])).toContainEqual(['auth_failed', '口令不匹配，绑定失败'])
    expect(r.t.count()).toBe(0)
    const full = rig()
    const s2 = full.join()
    full.push(s2, { type: 'error', code: 'ROOM_FULL', message: 'full' })
    expect(full.client.getState().connection).toBe('disconnected')
    expect(full.toasts.map((x) => x.kind)).toContain('room_full')
    const other = rig()
    const s3 = other.join()
    other.push(s3, { type: 'error', code: 'NOT_ENTERED', message: '' })
    expect(other.client.getState().lastError).toBe('NOT_ENTERED')
    expect(other.toasts.map((x) => x.kind)).toContain('error')
  })

  it('gives up without reconnecting when the same client id connects elsewhere', () => {
    const r = rig()
    const s = r.join()
    s.handlers.onClosed(s, SYNC_CLOSE_REPLACED, 'replaced')
    expect(r.client.getState()).toMatchObject({ connection: 'disconnected', lastError: 'REPLACED' })
    expect(s.closed).toContain(SYNC_CLOSE_REPLACED)
    expect(r.t.count()).toBe(0)
    expect(r.sockets).toHaveLength(1)
  })

  it('does not reconnect after a manual disconnect and clears the room state', () => {
    const r = rig()
    const s = r.join()
    r.client.sendAction({ kind: 'buffering', buffering: true })
    r.client.disconnect()
    expect(JSON.parse(s.sent[s.sent.length - 1])).toEqual({ type: 'leave' })
    expect(s.closed).toContain(1000)
    expect(r.client.getState()).toMatchObject({ connection: 'disconnected', peer: null, lateJoining: false, pausedByRemote: false })
    expect(r.client.getState().snapshot.members).toHaveLength(0)
    expect(r.client.isManualDisconnected).toBe(true)
    s.handlers.onClosed(s, 1006, 'x')
    expect(r.t.count()).toBe(0)
    expect(r.sockets).toHaveLength(1)
    r.client.probeOrReconnectOnResume()
    expect(r.sockets).toHaveLength(1)
  })

  it('unbind erases the binding', () => {
    const r = rig(true)
    r.client.unbind()
    expect(r.client.getState()).toEqual(initialSyncState(false, 'clientSelf1'))
    expect(r.toasts.map((x) => x.kind)).toEqual(['unbound'])
  })

  it('cancels all timers and listeners on destroy', () => {
    const r = rig()
    r.join()
    expect(r.t.count()).toBeGreaterThan(0)
    r.client.destroy()
    expect(r.t.count()).toBe(0)
  })

  it('picks the watching peer over idle members', () => {
    const idle = { clientId: 'a', nickname: 'A', presence: 'idle' as const, buffering: false }
    const watching = { clientId: 'b', nickname: 'B', presence: 'watching' as const, buffering: false }
    expect(pickPrimaryPeer([idle, watching], 'me')?.clientId).toBe('b')
    expect(pickPrimaryPeer([idle], 'me')?.clientId).toBe('a')
    expect(pickPrimaryPeer([idle], 'a')).toBeNull()
    expect(pickPrimaryPeer([], 'me')).toBeNull()
  })
})
