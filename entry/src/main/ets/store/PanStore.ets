import { AppStorageV2 } from '@kit.ArkUI'
import { hilog } from '@kit.PerformanceAnalysisKit'
import {
  DEFAULT_PAN_SOURCES, PAN_UA, PanSearchEngine, buildPanSouPostBody, getUrlFor, isValidSourceUrl,
  methodUpperOf, type PanEngineDeps, type PanProtocol, type PanResource, type PanSearchResult,
  type PanSourceConfig, type PanTransport, type QuarkRequest, type QuarkResponse,
} from 'starbase-core'
import { HarmonyHttpTransport } from '../platform/HarmonyHttpTransport'
import { PreferenceStore } from '../platform/PreferenceStore'
import { setTimerHandle, clearTimerHandle } from '../platform/PlatformTimer'

const DOMAIN = 0x0008
const TAG = 'StarbasePan'
const KEY_SOURCES = 'pan_sources_v1'

/** 与 core 的 PanTransport.send 参数结构一致的请求描述 */
interface PanRequest {
  readonly url: string
  readonly method: 'GET' | 'POST'
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
}

/** 与 core 的 PanTransport.send 返回结构一致的响应 */
interface PanResponse {
  readonly status: number
  readonly body: string
}

function cloneSource(s: PanSourceConfig): PanSourceConfig {
  const c: PanSourceConfig = {
    id: s.id, name: s.name, endpoint: s.endpoint, enabled: s.enabled, builtin: s.builtin,
    protocol: s.protocol, method: s.method,
  }
  return c
}

function defaultConfigs(): PanSourceConfig[] {
  const out: PanSourceConfig[] = []
  for (const s of DEFAULT_PAN_SOURCES) {
    out.push(cloneSource(s))
  }
  return out
}

function protocolOf(v: Object | undefined): PanProtocol {
  if (v === 'json' || v === 'sse' || v === 'sse_hash' || v === 'html' || v === 'yunso') {
    return v as PanProtocol
  }
  return 'json'
}

function parseConfigs(raw: string): PanSourceConfig[] {
  if (raw.trim().length === 0) {
    return defaultConfigs()
  }
  try {
    const parsed = JSON.parse(raw) as Object
    if (!Array.isArray(parsed)) {
      return defaultConfigs()
    }
    const out: PanSourceConfig[] = []
    for (const item of parsed as Object[]) {
      if (item === null || typeof item !== 'object') {
        continue
      }
      const o = item as Record<string, Object>
      const id = typeof o['id'] === 'string' ? o['id'] as string : ''
      const name = typeof o['name'] === 'string' ? o['name'] as string : ''
      const endpoint = typeof o['endpoint'] === 'string' ? o['endpoint'] as string : ''
      if (id.length === 0 || name.length === 0 || endpoint.length === 0) {
        continue
      }
      const method = typeof o['method'] === 'string' ? o['method'] as string : 'GET'
      const enabled = o['enabled'] === true
      const builtin = o['builtin'] === true
      const c: PanSourceConfig = {
        id: id, name: name, endpoint: endpoint, enabled: enabled, builtin: builtin,
        protocol: protocolOf(o['protocol']), method: method,
      }
      out.push(c)
    }
    return out.length > 0 ? out : defaultConfigs()
  } catch (e) {
    return defaultConfigs()
  }
}

/**
 * 搜盘状态：把 core 的 PanSearchEngine 接到鸿蒙传输层。
 * 源配置（内置 4 源开关 + 自定义源）持久化到偏好存储，改动后重建引擎。
 * 构造时不发任何网络请求；用户点搜索才出发。
 */
@ObservedV2
export class PanStore {
  @Trace query: string = ''
  @Trace result: PanSearchResult | null = null
  @Trace loading: boolean = false
  @Trace error: string = ''
  @Trace configs: PanSourceConfig[] = []

  private engine: PanSearchEngine | null = null
  private readonly transport: HarmonyHttpTransport = new HarmonyHttpTransport()
  private prefs: PreferenceStore | null = null
  private initialized: boolean = false
  private searchSeq: number = 0

  init(prefs: PreferenceStore): void {
    this.prefs = prefs
    this.configs = parseConfigs(prefs.getString(KEY_SOURCES, ''))
    this.rebuildEngine()
    this.initialized = true
  }

  private sendHttp(req: PanRequest): Promise<PanResponse> {
    const q: QuarkRequest = { url: req.url, method: req.method, headers: req.headers, body: req.body }
    return this.transport.send(q).then((r: QuarkResponse): PanResponse => {
      const out: PanResponse = { status: r.status, body: r.body }
      return out
    })
  }

  private rebuildEngine(): void {
    const transport = this.transport
    const sender: PanTransport = {
      send: (req: PanRequest): Promise<PanResponse> => {
        const q: QuarkRequest = { url: req.url, method: req.method, headers: req.headers, body: req.body }
        return transport.send(q).then((r: QuarkResponse): PanResponse => {
          const out: PanResponse = { status: r.status, body: r.body }
          return out
        })
      },
    }
    const deps: PanEngineDeps = {
      transport: sender,
      sources: (): readonly PanSourceConfig[] => this.configs,
      setTimer: (fn: () => void, ms: number): number => setTimerHandle(fn, ms),
      clearTimer: (id: number): void => clearTimerHandle(id),
      delayFn: (ms: number): Promise<void> => new Promise<void>((resolve) => {
        setTimeout(resolve, ms)
      }),
    }
    this.engine = new PanSearchEngine(deps)
  }

  private persistConfigs(): void {
    const p = this.prefs
    if (p !== null) {
      p.putString(KEY_SOURCES, JSON.stringify(this.configs))
    }
  }

  /** 重建/配置变更后的引擎与缓存刷新 */
  private applyConfigs(next: PanSourceConfig[]): void {
    this.configs = next
    this.persistConfigs()
    this.rebuildEngine()
    this.result = null
    this.error = ''
  }

  setSourceEnabled(id: string, enabled: boolean): void {
    const next: PanSourceConfig[] = []
    for (const s of this.configs) {
      const c = cloneSource(s)
      if (c.id === id) {
        c.enabled = enabled
      }
      next.push(c)
    }
    this.applyConfigs(next)
  }

  /** 添加自定义搜盘源；返回空串成功，否则错误文案 */
  addCustomSource(name: string, endpoint: string, method: string, protocol: PanProtocol): string {
    const n = name.trim()
    const e = endpoint.trim()
    if (n.length === 0) {
      return '请填写源名称'
    }
    if (!isValidSourceUrl(e)) {
      return '接口地址无效：只支持 http/https'
    }
    for (const s of this.configs) {
      if (s.endpoint === e) {
        return '这个接口地址已经存在'
      }
    }
    const c: PanSourceConfig = {
      id: `custom-${Date.now()}`, name: n, endpoint: e, enabled: true, builtin: false,
      protocol: protocol, method: method === 'POST' ? 'POST' : 'GET',
    }
    this.applyConfigs(this.configs.concat([c]))
    return ''
  }

  removeCustomSource(id: string): void {
    const next: PanSourceConfig[] = []
    for (const s of this.configs) {
      if (s.id === id && !s.builtin) {
        continue
      }
      next.push(cloneSource(s))
    }
    this.applyConfigs(next)
  }

  resetSources(): void {
    this.applyConfigs(defaultConfigs())
  }

  /** 单源测速：只发一次请求并计时，不写缓存 */
  async probeSource(id: string): Promise<string> {
    let src: PanSourceConfig | null = null
    for (const s of this.configs) {
      if (s.id === id) {
        src = s
      }
    }
    if (src === null) {
      return '未知源'
    }
    const method = methodUpperOf(src)
    const url = getUrlFor(src, '流浪地球')
    const body = method === 'POST' ? buildPanSouPostBody('流浪地球') : ''
    const started = Date.now()
    try {
      const req: PanRequest = {
        url: url, method: method, headers: { 'User-Agent': PAN_UA }, body: body,
      }
      const resp = await this.sendHttp(req)
      const ms = Date.now() - started
      if (resp.status >= 200 && resp.status <= 299) {
        return `HTTP ${resp.status} · ${ms} ms`
      }
      return `HTTP ${resp.status} · ${ms} ms（异常）`
    } catch (e) {
      return `失败 · ${Date.now() - started} ms：${(e as Error).message}`
    }
  }

  /** 搜盘；空关键词直接清空 */
  async search(keyword: string, force: boolean = false): Promise<void> {
    const engine = this.engine
    if (engine === null) {
      return
    }
    const q = keyword.trim()
    this.query = q
    if (q.length === 0) {
      this.result = null
      this.error = ''
      return
    }
    const seq = ++this.searchSeq
    this.loading = true
    this.error = ''
    try {
      const r: PanSearchResult = await engine.searchStream(q, force, (frame: PanSearchResult): void => {
        if (seq === this.searchSeq) {
          this.result = frame
        }
      })
      if (seq === this.searchSeq) {
        this.result = r
      }
    } catch (e) {
      if (seq === this.searchSeq) {
        this.error = (e as Error).message
        hilog.warn(DOMAIN, TAG, 'pan search failed: %{public}s', this.error)
      }
    }
    if (seq === this.searchSeq) {
      this.loading = false
    }
  }

  items(): PanResource[] {
    const r = this.result
    return r === null ? [] : r.items
  }

  destroy(): void {
    this.engine = null
    this.transport.destroy()
  }
}

/** 取全局搜盘状态（唯一真相来源；AppStorageV2.connect 幂等） */
export function appPan(): PanStore {
  const v: PanStore | undefined = AppStorageV2.connect(PanStore, 'pan', () => new PanStore())
  return v === undefined ? new PanStore() : v
}
