/**
 * 把 Node 的 ws 适配成同步客户端需要的传输层；不改动 core 任何代码。
 */
import WebSocket from 'ws'
import type { SyncSocketHandle, SyncSocketHandlers, SyncSocketTransport } from '../core/src/main/ets/sync/sync-client'

class WsHandle implements SyncSocketHandle {
  readonly sent: string[] = []
  private closed = false

  constructor(private readonly ws: WebSocket) {}

  send(text: string): boolean {
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) {
      return false
    }
    this.sent.push(text)
    this.ws.send(text)
    return true
  }

  close(code: number, reason: string): void {
    this.closed = true
    this.ws.close(code, reason)
  }

  cancel(): void {
    this.closed = true
    this.ws.terminate()
  }
}

export function nodeWsTransport(): SyncSocketTransport {
  return {
    connect: (url, handlers: SyncSocketHandlers): SyncSocketHandle => {
      const ws = new WebSocket(url)
      let handle: WsHandle | null = null
      ws.on('open', () => {
        handlers.onOpen(handle as WsHandle)
      })
      ws.on('message', (data: WebSocket.RawData) => {
        handlers.onMessage(data.toString())
      })
      ws.on('close', (code: number, reason: Buffer) => {
        handlers.onClosed(handle as WsHandle, code, reason.toString())
      })
      ws.on('error', (err: Error) => {
        handlers.onFailure(handle as WsHandle, err.message)
      })
      handle = new WsHandle(ws)
      return handle
    },
  }
}

/** 模拟电脑版 / 安卓版的裸 WebSocket 端：直接按线格式收发 */
export class RawPeer {
  readonly ws: WebSocket
  readonly inbox: Array<Record<string, unknown>> = []
  private readonly waiters: Array<{ test: (m: Record<string, unknown>) => boolean; resolve: (m: Record<string, unknown>) => void; reject: (e: Error) => void }> = []

  constructor(url: string) {
    this.ws = new WebSocket(url)
    this.ws.on('message', (data: WebSocket.RawData) => {
      const msg = JSON.parse(data.toString()) as Record<string, unknown>
      this.inbox.push(msg)
      for (let i = 0; i < this.waiters.length;) {
        if (this.waiters[i].test(msg)) {
          const w = this.waiters.splice(i, 1)[0]
          w.resolve(msg)
        } else {
          i++
        }
      }
    })
  }

  async opened(): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) {
      return
    }
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve())
      this.ws.once('error', (e) => reject(e))
    })
  }

  send(msg: Record<string, unknown>): void {
    this.ws.send(JSON.stringify(msg))
  }

  /** 等一条满足条件的下行；已收到的历史消息里命中也算 */
  async waitFor(label: string, test: (m: Record<string, unknown>) => boolean, timeoutMs = 5000): Promise<Record<string, unknown>> {
    const hit = this.inbox.find(test)
    if (hit !== undefined) {
      return hit
    }
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = this.waiters.findIndex((w) => w.resolve === resolve)
        if (i >= 0) {
          this.waiters.splice(i, 1)
        }
        reject(new Error(`timeout waiting for ${label}; inbox=${JSON.stringify(this.inbox.slice(-8))}`))
      }, timeoutMs)
      this.waiters.push({
        test,
        resolve: (m) => {
          clearTimeout(timer)
          resolve(m)
        },
        reject,
      })
    })
  }

  close(): void {
    this.ws.close(1000, 'bye')
  }
}
