import { http } from '@kit.NetworkKit'
import { fileIo as fs } from '@kit.CoreFileKit'
import { Context } from '@kit.AbilityKit'
import { hilog } from '@kit.PerformanceAnalysisKit'
import { DOUBAN_REFERER, sha256HexSync } from 'starbase-core'

const DOMAIN = 0x000A
const TAG = 'StarbasePoster'
const IMG_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/**
 * 豆瓣海报缓存：doubanio 图片必须带 `Referer: https://movie.douban.com/` 才返回 200。
 * 走平台 HTTP 带 Referer 下载到沙箱缓存目录，再把 file:// 路径交给 Image，避免真机整墙裂图。
 */
export class PosterCache {
  private dir: string = ''
  private readonly memory: Map<string, string> = new Map()

  init(context: Context): void {
    this.dir = `${context.cacheDir}/starbase_posters`
    try {
      if (!fs.accessSync(this.dir)) {
        fs.mkdirSync(this.dir, true)
      }
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'mkdir poster cache failed: %{public}s', (e as Error).message)
    }
  }

  private fileOf(url: string): string {
    return `${this.dir}/${sha256HexSync(url).substring(0, 32)}.img`
  }

  private refererFor(url: string): string {
    return url.indexOf('doubanio.com') >= 0 || url.indexOf('douban.com') >= 0 ? DOUBAN_REFERER : ''
  }

  /** 已缓存直接返回 file:// 地址；没有返回空串 */
  cached(url: string): string {
    if (this.dir.length === 0 || url.length === 0) {
      return ''
    }
    const hit = this.memory.get(url)
    if (hit !== undefined) {
      return hit
    }
    try {
      const path = this.fileOf(url)
      if (fs.accessSync(path)) {
        const uri = `file://${path}`
        this.memory.set(url, uri)
        return uri
      }
    } catch (e) {
      void e
    }
    return ''
  }

  /** 带 Referer 下载并落盘；失败返回空串（调用方显示片名首字兜底） */
  async load(url: string): Promise<string> {
    const hit = this.cached(url)
    if (hit.length > 0) {
      return hit
    }
    if (this.dir.length === 0 || url.length === 0) {
      return ''
    }
    const client = http.createHttp()
    try {
      const header: Record<string, string> = { 'User-Agent': IMG_UA }
      const referer = this.refererFor(url)
      if (referer.length > 0) {
        header['Referer'] = referer
      }
      const options: http.HttpRequestOptions = {
        method: http.RequestMethod.GET,
        header: header,
        expectDataType: http.HttpDataType.ARRAY_BUFFER,
        connectTimeout: 10000,
        readTimeout: 20000,
        usingCache: true,
      }
      const resp = await client.request(url, options)
      const body = resp.result
      if (resp.responseCode !== 200 || !(body instanceof ArrayBuffer)) {
        return ''
      }
      const path = this.fileOf(url)
      const file = fs.openSync(path, fs.OpenMode.READ_WRITE | fs.OpenMode.CREATE | fs.OpenMode.TRUNC)
      try {
        fs.writeSync(file.fd, body)
      } finally {
        fs.closeSync(file)
      }
      const uri = `file://${path}`
      this.memory.set(url, uri)
      return uri
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'poster load failed: %{public}s', (e as Error).message)
      return ''
    } finally {
      client.destroy()
    }
  }

  /** 缓存文件数（缓存控制台统计用） */
  count(): number {
    if (this.dir.length === 0) {
      return 0
    }
    try {
      return fs.listFileSync(this.dir).length
    } catch (e) {
      return 0
    }
  }

  /** 清空海报缓存，返回删除的文件数 */
  clear(): number {
    if (this.dir.length === 0) {
      return 0
    }
    let removed = 0
    try {
      const names = fs.listFileSync(this.dir)
      for (const n of names) {
        try {
          fs.unlinkSync(`${this.dir}/${n}`)
          removed++
        } catch (e) {
          void e
        }
      }
    } catch (e) {
      void e
    }
    this.memory.clear()
    return removed
  }
}

let sharedPosterCache: PosterCache | null = null

export function posterCache(): PosterCache {
  if (sharedPosterCache === null) {
    sharedPosterCache = new PosterCache()
  }
  return sharedPosterCache
}
