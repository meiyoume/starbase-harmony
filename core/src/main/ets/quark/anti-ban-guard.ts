/**
 * 夸克网盘 5 层防封号护盾（对齐安卓 QuarkAntiBanGuard.kt）。
 * 只负责"什么时候允许发请求"，不持有任何 HTTP / 平台对象；时钟、延时、随机源全部可注入。
 *
 * 铁律 1：全局单通道串行 + 随机抖动（800ms + 0..400ms）
 * 铁律 2：风控感知 + 持久化全局熔断（429 / 风控码 / 连续 2 次 403 → 15 分钟，落盘）
 * 铁律 3：目录 5 分钟、直链 20 分钟缓存
 * 铁律 4：零缩略图 / 零后台扫盘（架构约束，由调用方保证）
 * 铁律 5：严格对齐官方请求头（由 API 层保证）
 */

/** 持久化接口：只存 cooldownUntilMs 这类非敏感值 */
export interface GuardStore {
  getCooldownUntil(): number
  setCooldownUntil(ms: number): void
}

export const NOOP_STORE: GuardStore = {
  getCooldownUntil: (): number => 0,
  setCooldownUntil: (): void => {},
}

/** 熔断中：本地直接拦截，一个请求都不发 */
export class QuarkBlockedException extends Error {
  readonly remainingMs: number
  readonly reason: string
  constructor(remainingMs: number, reason: string) {
    super(`夸克请求已暂停（${reason}），请 ${formatGuardRemaining(remainingMs)} 后再试`)
    this.name = 'QuarkBlockedException'
    this.remainingMs = remainingMs
    this.reason = reason
  }
}

/** 排队超时 / 临界区超时（普通错误，不是取消） */
export class QuardTimeoutException extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'QuardTimeoutException'
  }
}

/** 毫秒 → `mm:ss`，向上取整 */
function formatGuardRemaining(ms: number): string {
  const total = Math.trunc((Math.max(0, ms) + 999) / 1000)
  const m = Math.trunc(total / 60)
  const s = total % 60
  return `${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}`
}

export interface GuardOptions {
  readonly store?: GuardStore
  readonly clock?: () => number
  readonly delayFn?: (ms: number) => Promise<void>
  readonly random?: (bound: number) => number
  /** 临界区超时用的定时器（ArkTS 侧与 Node 侧签名一致，由平台层注入） */
  readonly setTimer?: (fn: () => void, ms: number) => number
  readonly clearTimer?: (id: number) => void
  readonly baseGapMs?: number
  readonly jitterMs?: number
  readonly cooldownMs?: number
  readonly dirTtlMs?: number
  readonly linkTtlMs?: number
  readonly queueTimeoutMs?: number
  readonly criticalTimeoutMs?: number
}

interface CacheEntry<T> {
  value: T
  at: number
}

export class QuarkAntiBanGuard {
  private readonly store: GuardStore
  private readonly clock: () => number
  private readonly delayFn: ((ms: number) => Promise<void>) | null
  private readonly random: (bound: number) => number
  private readonly setTimer: ((fn: () => void, ms: number) => number) | null
  private readonly clearTimer: ((id: number) => void) | null
  private readonly baseGapMs: number
  private readonly jitterMs: number
  private readonly cooldownMs: number
  private readonly dirTtlMs: number
  private readonly linkTtlMs: number
  private readonly queueTimeoutMs: number
  private readonly criticalTimeoutMs: number

  /** 串行链尾：每个新请求排在它后面 */
  private tail: Promise<void> = Promise.resolve()
  private lastFinishedAt = 0
  /** 是否已经发过请求（不能用 lastFinishedAt > 0 判断：注入时钟的起点可能正好是 0） */
  private hasFinishedOnce = false
  private cooldownUntilMs = 0
  private consecutive403 = 0
  private blockReason = ''
  private lockHolder = ''
  private readonly dirCache: Map<string, CacheEntry<unknown>> = new Map()
  private readonly linkCache: Map<string, CacheEntry<unknown>> = new Map()

  constructor(opts: GuardOptions = {}) {
    this.store = opts.store ?? NOOP_STORE
    this.clock = opts.clock ?? ((): number => Date.now())
    // 定时器由平台层注入（核心层零 Kit / 零宿主全局依赖）；未注入时临界区不设超时
    this.setTimer = opts.setTimer ?? null
    this.clearTimer = opts.clearTimer ?? null
    this.delayFn = opts.delayFn ?? null
    this.random = opts.random ?? Math.random
    this.baseGapMs = opts.baseGapMs ?? 800
    this.jitterMs = opts.jitterMs ?? 400
    this.cooldownMs = opts.cooldownMs ?? 15 * 60 * 1000
    this.dirTtlMs = opts.dirTtlMs ?? 5 * 60 * 1000
    this.linkTtlMs = opts.linkTtlMs ?? 20 * 60 * 1000
    this.queueTimeoutMs = opts.queueTimeoutMs ?? 10000
    this.criticalTimeoutMs = opts.criticalTimeoutMs ?? 15000
    this.cooldownUntilMs = this.store.getCooldownUntil()
  }

  /** 是否正在熔断 */
  isCoolingDown(): boolean {
    return this.clock() < this.cooldownUntilMs
  }

  /** 最近一次熔断原因（给 UI 显示） */
  lastBlockReason(): string {
    return this.blockReason
  }

  /** 剩余冷却毫秒（未熔断返回 0） */
  remainingCooldownMs(): number {
    return Math.max(0, this.cooldownUntilMs - this.clock())
  }

  /** 给 UI 的倒计时文本 */
  cooldownText(): string {
    return formatGuardRemaining(this.remainingCooldownMs())
  }

  /** 用户手动解除熔断（只允许用户点击触发） */
  clearCooldownManually(): void {
    this.cooldownUntilMs = 0
    this.store.setCooldownUntil(0)
    this.consecutive403 = 0
    this.blockReason = ''
  }

  /** 退出登录 / 切换账号：清空缓存（熔断状态保留） */
  clearCaches(): void {
    this.dirCache.clear()
    this.linkCache.clear()
  }

  /**
   * 记录一次 HTTP 状态码。返回 true = 已触发熔断。
   * 分享接口的 403 是"单条资源不可用"，只计数不熔断；429 一律熔断。
   */
  noteHttpStatus(code: number, shareScoped: boolean = false): boolean {
    if (code === 429) {
      this.trip('服务端返回 429 限流')
      return true
    }
    if (code === 403) {
      if (shareScoped) {
        return false
      }
      this.consecutive403++
      if (this.consecutive403 >= 2) {
        this.trip('连续 2 次 403 拒绝')
        return true
      }
    } else if (code >= 200 && code <= 299) {
      this.consecutive403 = 0
    }
    return false
  }

  /** 记录一次业务层风控信号 */
  noteRiskSignal(reason: string): boolean {
    this.trip(reason)
    return true
  }

  private trip(reason: string): void {
    this.cooldownUntilMs = this.clock() + this.cooldownMs
    this.store.setCooldownUntil(this.cooldownUntilMs)
    this.blockReason = reason
  }

  /**
   * 唯一的请求入口：排队 → 检查熔断 → 抖动 → 执行 → 记录间隔。
   * 排队有硬上限（再坏的锁状态也不会无限挂起）；拿到锁之后单独受临界区超时约束。
   */
  async run<T>(block: () => Promise<T>): Promise<T> {
    // 快路径：已熔断直接拒绝，连队都不排
    if (this.isCoolingDown()) {
      throw this.blocked()
    }

    let release: () => void = (): void => {}
    const acquired = await this.acquire()
    release = acquired
    try {
      // 排队期间可能刚熔断
      if (this.isCoolingDown()) {
        throw this.blocked()
      }
      this.lockHolder = `waiter@${this.clock()}`

      // 铁律 1：距上次结束至少 baseGapMs + jitter
      if (this.hasFinishedOnce) {
        const gap = this.baseGapMs + this.random(this.jitterMs)
        const wait = this.lastFinishedAt + gap - this.clock()
        if (wait > 0) {
          await this.sleep(wait)
        }
      }
      try {
        return await this.withCriticalTimeout(block)
      } finally {
        this.lastFinishedAt = this.clock()
        this.hasFinishedOnce = true
        this.lockHolder = ''
      }
    } finally {
      release()
    }
  }

  /** 排队等锁：带硬上限 */
  private acquire(): Promise<() => void> {
    const previous = this.tail
    let unlockNext: () => void = (): void => {}
    const current = new Promise<void>((resolve) => {
      unlockNext = resolve
    })
    this.tail = current
    const queueDeadline = this.clock() + this.queueTimeoutMs
    return new Promise<() => void>((resolve, reject) => {
      previous.then(
        () => {
          if (this.clock() > queueDeadline) {
            unlockNext()
            reject(new QuardTimeoutException(`夸克请求排队超时（${this.queueTimeoutMs}ms，持锁者=${this.lockHolder}），请稍后重试`))
            return
          }
          resolve((): void => {
            unlockNext()
          })
        },
        () => {
          unlockNext()
          resolve((): void => {
            unlockNext()
          })
        },
      )
    })
  }

  /** 节流等待；平台层未注入延时时无法等待，直接放行（由调用方保证生产环境一定注入） */
  private sleep(ms: number): Promise<void> {
    if (this.delayFn === null) {
      return Promise.resolve()
    }
    return this.delayFn(ms)
  }

  /** 临界区硬上限：慢请求宁可打断，也不能让整条链路卡死；未注入定时器时不设上限 */
  private withCriticalTimeout<T>(block: () => Promise<T>): Promise<T> {
    if (this.setTimer === null || this.clearTimer === null) {
      return block()
    }
    const setTimer = this.setTimer
    const clearTimer = this.clearTimer
    return new Promise<T>((resolve, reject) => {
      let settled = false
      const timer = setTimer(() => {
        if (settled) {
          return
        }
        settled = true
        reject(new QuardTimeoutException(`夸克请求超时（${this.criticalTimeoutMs}ms）`))
      }, this.criticalTimeoutMs)
      block().then(
        (v) => {
          if (settled) {
            return
          }
          settled = true
          clearTimer(timer)
          resolve(v)
        },
        (e: unknown) => {
          if (settled) {
            return
          }
          settled = true
          clearTimer(timer)
          reject(e)
        },
      )
    })
  }

  private blocked(): QuarkBlockedException {
    const r = this.remainingCooldownMs()
    const why = this.blockReason
    return new QuarkBlockedException(r, why.length > 0 ? why : '触发了服务端风控')
  }

  /* ==================== 铁律 3：缓存 ==================== */

  private dirKey(pdirFid: string, sort: string, page: number): string {
    return `${pdirFid}|${sort}|${page}`
  }

  cacheDirGet<T>(pdirFid: string, sort: string, page: number): T | null {
    const k = this.dirKey(pdirFid, sort, page)
    const e = this.dirCache.get(k)
    if (e === undefined) {
      return null
    }
    if (this.clock() - e.at > this.dirTtlMs) {
      this.dirCache.delete(k)
      return null
    }
    return e.value as T
  }

  cacheDirPut(pdirFid: string, sort: string, page: number, value: unknown): void {
    this.dirCache.set(this.dirKey(pdirFid, sort, page), { value, at: this.clock() })
  }

  /** 下拉刷新：删掉这个目录的所有页缓存 */
  invalidateDir(pdirFid: string): void {
    const prefix = `${pdirFid}|`
    for (const k of Array.from(this.dirCache.keys())) {
      if (k.indexOf(prefix) === 0) {
        this.dirCache.delete(k)
      }
    }
  }

  cacheLinkGet<T>(fid: string): T | null {
    const e = this.linkCache.get(fid)
    if (e === undefined) {
      return null
    }
    if (this.clock() - e.at > this.linkTtlMs) {
      this.linkCache.delete(fid)
      return null
    }
    return e.value as T
  }

  cacheLinkPut(fid: string, value: unknown): void {
    this.linkCache.set(fid, { value, at: this.clock() })
  }

  /** 转存/删除文件后要失效直链缓存 */
  invalidateLink(fid: string): void {
    this.linkCache.delete(fid)
  }

  /** 诊断用：缓存条数 */
  cacheStats(): { dirs: number; links: number } {
    return { dirs: this.dirCache.size, links: this.linkCache.size }
  }
}
