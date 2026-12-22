import { AppStorageV2 } from '@kit.ArkUI'
import { hilog } from '@kit.PerformanceAnalysisKit'
import {
  NOOP_STORE, QUARK_PC_CLIENT_UA, QUARK_REFERER, QuarkAntiBanGuard, QuarkApiClient, QuarkAccount,
  QuarkAuthException, QuarkCredential, quarkOwnerTag, type GuardStore,
} from 'starbase-core'
import { HarmonyHttpTransport } from '../platform/HarmonyHttpTransport'
import { setTimerHandle, clearTimerHandle } from '../platform/PlatformTimer'
import { QuarkAssetStore } from '../platform/QuarkAssetStore'
import { PreferenceStore } from '../platform/PreferenceStore'

const KEY_NICK = 'quark_nick'
const KEY_VIP = 'quark_vip'
const KEY_TOTAL = 'quark_quota_total'
const KEY_USED = 'quark_quota_used'
const KEY_COOLDOWN_UNTIL = 'quark_cooldown_until'

/**
 * 夸克账号状态：凭据走系统加密存储（AssetStoreKit），账号摘要走偏好存储。
 * 请求全部经过防封禁守卫：串行、限速、熔断。冷启动不发任何请求。
 */
@ObservedV2
export class QuarkAuthStore {
  @Trace loggedIn: boolean = false
  @Trace nickname: string = ''
  @Trace vipLabel: string = ''
  @Trace totalBytes: number = 0
  @Trace usedBytes: number = 0

  private readonly assets: QuarkAssetStore = new QuarkAssetStore()
  private prefs: PreferenceStore | null = null
  private credential: QuarkCredential | null = null
  private client: QuarkApiClient
  /** 全局唯一的请求通道：重建客户端时复用，destroy 时释放 */
  private readonly transport: HarmonyHttpTransport = new HarmonyHttpTransport()
  /** 当前防封守卫（给安全面板展示冷却 / 手动解除 / 清缓存用） */
  private guard: QuarkAntiBanGuard = new QuarkAntiBanGuard({ store: NOOP_STORE })

  constructor() {
    this.client = this.buildClient()
  }

  /** 当前的协议客户端；退出登录后会被重建，旧的内存会话缓存随之丢弃 */
  getClient(): QuarkApiClient {
    return this.client
  }

  /** 应用退出时释放请求通道 */
  destroy(): void {
    this.transport.destroy()
  }

  private buildClient(): QuarkApiClient {
    // 熔断到期时间必须落盘：冷启动 / 重建客户端后仍沿用 15 分钟风控冷却（绝不使用 NOOP_STORE）
    const store: GuardStore = {
      getCooldownUntil: (): number => {
        const p = this.prefs
        return p === null ? 0 : p.getNumber(KEY_COOLDOWN_UNTIL, 0)
      },
      setCooldownUntil: (ms: number): void => {
        const p = this.prefs
        if (p !== null) {
          p.putNumber(KEY_COOLDOWN_UNTIL, ms)
        }
      },
    }
    const guard = new QuarkAntiBanGuard({
      store: store,
      setTimer: (fn: () => void, ms: number): number => setTimerHandle(fn, ms),
      clearTimer: (id: number): void => clearTimerHandle(id),
      delayFn: (ms: number): Promise<void> => new Promise<void>((resolve) => {
        setTimeout(resolve, ms)
      }),
    })
    this.guard = guard
    return new QuarkApiClient({
      guard: guard,
      credentials: (): QuarkCredential | null => this.credential,
      transport: this.transport,
      onCookieRefreshed: (cookie: string): void => {
        this.onCookieRefreshed(cookie)
      },
      sleep: (ms: number): Promise<void> => new Promise<void>((resolve) => {
        setTimeout(resolve, ms)
      }),
    })
  }

  /** 安全面板：当前是否在风控冷却中 */
  isCoolingDown(): boolean {
    return this.guard.isCoolingDown()
  }

  remainingCooldownMs(): number {
    return this.guard.remainingCooldownMs()
  }

  cooldownText(): string {
    return this.guard.cooldownText()
  }

  lastBlockReason(): string {
    return this.guard.lastBlockReason()
  }

  /** 用户在安全面板二次确认后手动解除冷却 */
  clearCooldownManually(): void {
    this.guard.clearCooldownManually()
  }

  /** 清理目录/直链内存缓存（不改登录态） */
  clearGuardCaches(): void {
    this.guard.clearCaches()
  }

  /** 当前登录夸克账号的不可逆 12 位短哈希（与 PC 字节级一致；未登录或空昵称返回空） */
  ownerTag(): string {
    return quarkOwnerTag(this.nickname)
  }

  /** 夸克播放/接口请求头（含会话 Cookie、桌面 UA 与 Referer） */
  playbackHeaders(): Record<string, string> {
    const h: Record<string, string> = {
      'User-Agent': QUARK_PC_CLIENT_UA,
      'Referer': QUARK_REFERER,
    }
    const c = this.credential
    if (c !== null) {
      h['Cookie'] = c.cookie
    }
    return h
  }

  /** 冷启动只读本地，不校验登录有效性 */
  async init(prefs: PreferenceStore): Promise<void> {
    this.prefs = prefs
    this.credential = await this.assets.load()
    this.loggedIn = this.credential !== null
    this.nickname = prefs.getString(KEY_NICK, '')
    this.vipLabel = prefs.getString(KEY_VIP, '')
    this.totalBytes = prefs.getNumber(KEY_TOTAL, 0)
    this.usedBytes = prefs.getNumber(KEY_USED, 0)
    // 偏好存储就绪后重建客户端，让防封守卫从磁盘恢复冷却截止时间
    this.client = this.buildClient()
  }

  /** 网页登录成功后保存凭据并拉一次账号信息 */
  async login(cookie: string, userAgent: string): Promise<boolean> {
    const cred: QuarkCredential = { cookie: cookie, userAgent: userAgent }
    this.credential = cred
    await this.assets.save(cred)
    this.loggedIn = true
    return this.refreshAccount()
  }

  /** 刷新账号与配额；登录失效返回 false 并自动退出 */
  async refreshAccount(): Promise<boolean> {
    if (this.credential === null) {
      return false
    }
    try {
      this.applyAccount(await this.client.fetchAccountAndQuota())
      return true
    } catch (e) {
      if (e instanceof QuarkAuthException) {
        await this.logout()
        return false
      }
      // 风控 / 限流 / 网络异常：保持登录态，下次再试
      return this.loggedIn
    }
  }

  /** 退出登录：清凭据、账号摘要 */
  async logout(): Promise<void> {
    this.credential = null
    this.loggedIn = false
    this.nickname = ''
    this.vipLabel = ''
    this.totalBytes = 0
    this.usedBytes = 0
    // 重建客户端：旧的内存会话缓存（liveCookie / stoken）随之丢弃
    this.client = this.buildClient()
    await this.assets.clear()
    if (this.prefs !== null) {
      await this.prefs.remove(KEY_NICK)
      await this.prefs.remove(KEY_VIP)
      await this.prefs.remove(KEY_TOTAL)
      await this.prefs.remove(KEY_USED)
    }
  }

  /** Set-Cookie 刷新（`__puus` 轮换）后立刻回写内存与加密存储 */
  private onCookieRefreshed(cookie: string): void {
    const cur = this.credential
    if (cur === null || cur.cookie === cookie) {
      return
    }
    const next: QuarkCredential = { cookie: cookie, userAgent: cur.userAgent }
    this.credential = next
    this.assets.save(next).catch((e: Error) => {
      hilog.warn(0x0004, 'QuarkAuth', 'persist refreshed cookie failed: %{public}s', e.message)
    })
  }

  private applyAccount(account: QuarkAccount): void {
    this.nickname = account.nickName
    this.vipLabel = account.vipLabel
    this.totalBytes = account.totalBytes
    this.usedBytes = account.usedBytes
    if (this.prefs !== null) {
      const p = this.prefs
      p.putString(KEY_NICK, account.nickName)
      p.putString(KEY_VIP, account.vipLabel)
      p.putNumber(KEY_TOTAL, account.totalBytes)
      p.putNumber(KEY_USED, account.usedBytes)
    }
  }
}

/** 取全局夸克账号状态（唯一真相来源；AppStorageV2.connect 幂等） */
export function appQuarkAuth(): QuarkAuthStore {
  const v: QuarkAuthStore | undefined = AppStorageV2.connect(QuarkAuthStore, 'quarkAuth', () => new QuarkAuthStore())
  return v === undefined ? new QuarkAuthStore() : v
}
