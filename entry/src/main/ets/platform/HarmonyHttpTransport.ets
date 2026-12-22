import { http } from '@kit.NetworkKit'
import type { QuarkRequest, QuarkResponse, QuarkTransport } from 'starbase-core'

/** 夸克接口专用传输：不做任何解析，只负责把请求发出去并把响应原样交回 */
export class HarmonyHttpTransport implements QuarkTransport {
  private readonly client: http.HttpRequest

  constructor() {
    this.client = http.createHttp()
  }

  async send(req: QuarkRequest): Promise<QuarkResponse> {
    const headers: Record<string, string> = {}
    for (const k of Object.keys(req.headers)) {
      headers[k] = req.headers[k]
    }
    const options: http.HttpRequestOptions = {
      method: req.method === 'POST' ? http.RequestMethod.POST : http.RequestMethod.GET,
      header: headers,
      extraData: req.method === 'POST' ? req.body : undefined,
      expectDataType: http.HttpDataType.STRING,
      connectTimeout: 15000,
      readTimeout: 30000,
      usingProtocol: http.HttpProtocol.HTTP1_1,
      usingCache: false,
    }
    const resp = await this.client.request(req.url, options)
    const cookies: string[] = []
    const respHeaders = resp.header as Record<string, Object>
    const setCookie = respHeaders['set-cookie']
    if (typeof setCookie === 'string') {
      cookies.push(setCookie)
    } else if (setCookie !== undefined && setCookie !== null) {
      const list = setCookie as string[]
      for (const c of list) {
        if (typeof c === 'string') {
          cookies.push(c)
        }
      }
    }
    const out: QuarkResponse = {
      status: resp.responseCode,
      body: typeof resp.result === 'string' ? resp.result : JSON.stringify(resp.result),
      setCookies: cookies,
    }
    return out
  }

  destroy(): void {
    this.client.destroy()
  }
}
