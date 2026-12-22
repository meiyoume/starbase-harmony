/**
 * 三端同步 E2E：拉起真实的 starbase-v3/server/watch-together/server.mjs，
 * 鸿蒙客户端（core/sync）+ 模拟电脑版 + 模拟安卓版进同一个房间。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { WatchTogetherClient, type SyncState, type SyncToastEvent, type RemoteSyncEvent } from '../../core/src/main/ets/sync/sync-client'
import { decodeSyncInvite, encodeSyncInvite } from '../../core/src/main/ets/sync/sync-math'
import { planBarrierRelease } from '../../core/src/main/ets/sync/sync-barrier'
import { nodeWsTransport, RawPeer } from './helpers'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SERVER = path.resolve(HERE, '../../../starbase-v3/server/watch-together/server.mjs')
const SECRET = 'e2e-secret-not-real'

let proc: ChildProcess | null = null
let port = 0
let base = ''

async function launch(): Promise<void> {
  proc = spawn(process.execPath, [SERVER], {
    env: { ...process.env, PORT: '0', HOST: '127.0.0.1', SYNC_SECRET: SECRET, MAX_ROOM_SIZE: '8', BARRIER_TIMEOUT_MS: '3000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not report readiness in 10s')), 10000)
    const onData = (d: Buffer): void => {
      const m = /WATCH_TOGETHER_LISTENING port=(\d+)/.exec(d.toString())
      if (m !== null) {
        clearTimeout(timer)
        port = Number(m[1])
        base = `ws://127.0.0.1:${port}`
        resolve()
      }
    }
    proc!.stdout!.on('data', onData)
    proc!.stderr!.on('data', (d: Buffer) => {
      console.error('[server]', d.toString().trim())
    })
    proc!.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`server exited early with code ${code}`))
    })
  })
}

function memoryStore() {
  let binding: { serverUrl: string; roomId: string; secret: string; nickname: string } | null = null
  return {
    isBound: () => binding !== null,
    clientId: () => 'harmonyClient01',
    loadBinding: () => binding,
    saveBinding: (invite: { serverUrl: string; roomId: string; secret: string }, nickname: string) => {
      binding = { ...invite, nickname }
    },
    clearBinding: () => {
      binding = null
    },
    setPeerNickname: () => undefined,
  }
}

/** 用真实定时器 + 真实时钟构造鸿蒙客户端 */
function makeClient() {
  const client = new WatchTogetherClient({
    transport: nodeWsTransport(),
    store: memoryStore(),
    nowMs: () => Date.now(),
    setTimer: (fn, ms) => setTimeout(fn, ms) as unknown as number,
    clearTimer: (id) => clearTimeout(id as unknown as NodeJS.Timeout),
  })
  const states: SyncState[] = []
  const toasts: SyncToastEvent[] = []
  const remotes: RemoteSyncEvent[] = []
  client.onState((s) => states.push(s))
  client.onToast((t) => toasts.push(t))
  client.onRemoteEvent((e) => remotes.push(e))
  return { client, states, toasts, remotes }
}

async function until<T>(read: () => T, ok: (v: T) => boolean, label: string, timeoutMs = 6000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const v = read()
    if (ok(v)) {
      return v
    }
    if (Date.now() > deadline) {
      throw new Error(`timeout: ${label}; last=${JSON.stringify(read())}`)
    }
    await new Promise<void>((r) => setTimeout(r, 25))
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function enterRaw(clientId: string, nickname: string, roomId: string, mode = 'watching', caps: string[] = ['ready-barrier']): Promise<RawPeer> {
  const peer = new RawPeer(`${base}/sync`)
  await peer.opened()
  peer.send({ type: 'enter', v: 1, roomId, clientId, secret: SECRET, nickname, mode, caps })
  await peer.waitFor('state_snapshot', (m) => m['type'] === 'state_snapshot')
  return peer
}

describe('three-platform watch-together against the real relay', () => {
  beforeAll(async () => {
    await launch()
  }, 20000)

  afterAll(() => {
    proc?.kill()
  })

  it('authenticates, binds and exchanges state with pc and android peers', async () => {
    const roomId = 'E2eRoom0000AAA1'
    const invite = encodeSyncInvite({ serverUrl: `${base}/sync`, secret: SECRET, roomId, inviterName: '电脑端' })
    const decoded = decodeSyncInvite(invite)
    expect(decoded?.roomId).toBe(roomId)

    // 电脑版先入房并开始播放
    const pc = await enterRaw('pcClient000001', '电脑端', roomId)
    expect(pc.inbox.some((m) => m['type'] === 'state_snapshot')).toBe(true)
    pc.send({ type: 'presence', mode: 'watching' })
    pc.send({ type: 'media_change', playing: true, media: { kind: 'live_channel', channelId: 'cctv:cctv1', channelName: 'CCTV-1 综合' } })
    await sleep(100)

    // 鸿蒙客户端用口令一键绑定入房
    const h = makeClient()
    h.client.bindAndConnect({ serverUrl: decoded!.serverUrl, roomId: decoded!.roomId, secret: decoded!.secret }, '鸿蒙端')
    const joined = await until(() => h.states[h.states.length - 1], (s) => s !== undefined && s.connection === 'connected', 'harmony connected')
    expect(joined.roomId).toBe(roomId)
    expect(joined.bound).toBe(true)
    expect(h.toasts.map((t) => t.kind)).toContain('bound')
    // 入房即看到房间里有电脑版正在看 CCTV-1
    expect(joined.snapshot.media?.kind).toBe('live_channel')
    expect(joined.peer?.clientId).toBe('pcClient000001')
    expect(joined.lateJoining).toBe(true)

    // 安卓版入房
    const android = await enterRaw('androidClient001', '安卓端', roomId)
    const androidSnap = android.inbox.find((m) => m['type'] === 'state_snapshot')
    const memberIds = (androidSnap?.['members'] as Array<{ clientId: string }> | undefined)?.map((m) => m.clientId).sort()
    expect(memberIds).toEqual(['androidClient001', 'harmonyClient01', 'pcClient000001'])

    // 三端都在线：鸿蒙看到两位对端
    await until(() => h.client.getState().snapshot.members.length, (n) => n === 3, 'three members')
    // 鸿蒙主动播片 → 电脑版与安卓版都收到 state
    h.client.setLateJoining(false)
    h.client.sendAction({ kind: 'media_change', media: { kind: 'quark_share', shareUrl: 'https://pan.quark.cn/s/e2eshare0001', passcode: '', title: 'E2E 片', episodeName: '第1集', sourceShareFid: '', episodeIndex: 0, pdirFid: '', driveFid: '', drivePdirFid: '', ownerTag: '' } })
    const onPc = await pc.waitFor('media_change from harmony', (m) => m['type'] === 'state' && m['op'] === 'media_change' && (m['from'] as { clientId: string }).clientId === 'harmonyClient01')
    expect(((onPc['media'] as Record<string, unknown>)['episodeName'])).toBe('第1集')
    await android.waitFor('media_change from harmony', (m) => m['type'] === 'state' && m['op'] === 'media_change' && (m['from'] as { clientId: string }).clientId === 'harmonyClient01')

    // 电脑版 seek → 鸿蒙收到远端 state 事件并更新时间轴
    const seqBefore = h.client.getState().snapshot.seq
    pc.send({ type: 'seek', positionMs: 42000 })
    const seekEvt = (await until(() => h.remotes.find((e) => e.kind === 'state' && e.op === 'seek'), (e) => e !== undefined, 'seek event'))!
    expect(seekEvt.kind === 'state' && seekEvt.basePosMs).toBe(42000)
    expect(h.client.getState().snapshot.seq).toBeGreaterThan(seqBefore)

    // 安卓版暂停 → 鸿蒙标记 pausedByRemote
    android.send({ type: 'pause', positionMs: 43000 })
    await until(() => h.client.getState(), (s) => s.pausedByRemote && !s.snapshot.playing, 'paused by android')
    // 鸿蒙按播放 → 两端收到 play
    h.client.sendAction({ kind: 'play', positionMs: 43000, speed: 1 })
    await pc.waitFor('play from harmony', (m) => m['type'] === 'state' && m['op'] === 'play' && (m['from'] as { clientId: string }).clientId === 'harmonyClient01')
    await android.waitFor('play from harmony', (m) => m['type'] === 'state' && m['op'] === 'play' && (m['from'] as { clientId: string }).clientId === 'harmonyClient01')
  }, 30000)

  it('runs the ready barrier across three devices and releases them together', async () => {
    const roomId = 'E2eRoom0000BBB2'
    // 屏障只纳入"正在 watching 且声明 ready-barrier 能力"的成员
    const pc = await enterRaw('pcBarrier00001', '电脑端', roomId)
    const h = makeClient()
    h.client.bindAndConnect({ serverUrl: `${base}/sync`, roomId, secret: SECRET }, '鸿蒙端')
    await until(() => h.states[h.states.length - 1], (s) => s !== undefined && s.connection === 'connected', 'harmony connected')
    const android = await enterRaw('androidBarrie01', '安卓端', roomId)
    await until(() => h.client.getState().snapshot.members.length, (n) => n === 3, 'three members')
    h.client.setPresence('watching')
    await sleep(150)

    // 电脑版换片 → 服务器自动建起播屏障
    pc.send({ type: 'media_change', playing: true, media: { kind: 'live_channel', channelId: 'cctv:cctv5', channelName: 'CCTV-5 体育' } })
    const withBarrier = await until(() => h.client.getState(), (s) => s.barrierId.length > 0, 'harmony sees barrier')
    expect(withBarrier.barrierTotal).toBe(3)
    expect(withBarrier.barrierReady).toBe(0)
    const barrierId = withBarrier.barrierId
    // 屏障创建时服务器把 barrier 对象直接附在 state / ack 里下发，此时还没有 barrier_status
    await android.waitFor('barrier', (m) => (m['type'] === 'state' || m['type'] === 'ack') && m['barrier'] !== undefined && m['barrier'] !== null)
    await pc.waitFor('barrier ack', (m) => m['type'] === 'ack' && m['barrierId'] === barrierId)

    // 三端各自上报就绪
    pc.send({ type: 'ready', barrierId })
    await until(() => h.client.getState(), (s) => s.barrierReady === 1, 'one ready')
    h.client.sendAction({ kind: 'ready', barrierId })
    await until(() => h.client.getState(), (s) => s.barrierReady === 2 && s.barrierSelfReady, 'two ready')
    android.send({ type: 'ready', barrierId })

    // 全员就绪 → 服务器放行：state 带 startAtServerTime，鸿蒙侧据此调度起播
    const released = await until(
      () => h.remotes.find((e) => e.kind === 'state' && e.startAtServerTime > 0),
      (e) => e !== undefined,
      'barrier released broadcast',
    ) as Extract<RemoteSyncEvent, { kind: 'state' }>
    expect(released.barrierId).toBe(barrierId)
    expect(released.playing).toBe(true)
    expect((released.media as { channelName?: string } | null)?.channelName).toBe('CCTV-5 体育')
    const st = h.client.getState()
    // 状态机此刻仍保留 barrierId（由播放器层在放行时刻清除，与母本一致）
    expect(st.barrierSelfReady).toBe(true)
    expect(st.snapshot.playing).toBe(true)
    // 播放器层：算出起播计划 → 起播 → 清屏障
    const plan = planBarrierRelease({
      startAtServerTime: released.startAtServerTime, basePosMs: released.basePosMs, speed: released.speed,
      clockOffsetMs: st.clockOffsetMs, localNowMs: Date.now(), localPosMs: 0, seekLeadMs: 0,
    })
    expect(plan.kind === 'seek_then_play' ? plan.targetPosMs : plan.targetPosMs).toBeGreaterThanOrEqual(0)
    expect(plan.speed).toBe(1)
    h.client.setLateJoining(false)
    h.client.clearBarrier()
    const cleared = h.client.getState()
    expect(cleared.barrierId).toBe('')
    expect(cleared.barrierSelfReady).toBe(false)
    expect(cleared.lateJoining).toBe(false)
    // 电脑版与安卓版同样收到放行广播
    await pc.waitFor('barrier released', (m) => m['type'] === 'state' && m['startAtServerTime'] !== undefined && Number(m['startAtServerTime']) > 0)
    await android.waitFor('barrier released', (m) => m['type'] === 'state' && m['startAtServerTime'] !== undefined && Number(m['startAtServerTime']) > 0)
    pc.close()
    android.close()
    h.client.destroy()
  }, 20000)

  it('rejects a wrong secret and reports auth failure to the user', async () => {
    const roomId = 'E2eRoom0000CCC3'
    const h = makeClient()
    h.client.bindAndConnect({ serverUrl: `${base}/sync`, roomId, secret: 'wrong-secret' }, '鸿蒙端')
    await until(() => h.toasts, (t) => t.some((x) => x.kind === 'auth_failed'), 'auth failed toast')
    expect(h.client.getState().connection).toBe('auth_failed')
    expect(h.client.getState().lastError).toBe('AUTH_FAILED')
  }, 15000)

  it('redacts the secret in every toast', async () => {
    const roomId = 'E2eRoom0000DDD4'
    const h = makeClient()
    h.client.bindAndConnect({ serverUrl: `${base}/sync`, roomId, secret: SECRET }, '鸿蒙端')
    const joined = await until(() => h.states[h.states.length - 1], (s) => s !== undefined && s.connection === 'connected', 'connected')
    expect(joined.bound).toBe(true)
    for (const t of h.toasts) {
      expect(t.message.includes(SECRET)).toBe(false)
    }
  }, 15000)
})
