import { webSocket } from '@kit.NetworkKit'
import { BusinessError } from '@kit.BasicServicesKit'
import type { SyncSocketHandle, SyncSocketHandlers, SyncSocketTransport } from 'starbase-core'

class HarmonySocketHandle implements SyncSocketHandle {
  private closed: boolean = false
  private readonly ws: webSocket.WebSocket

  constructor(ws: webSocket.WebSocket) {
    this.ws = ws
  }

  send(text: string): boolean {
    if (this.closed) {
      return false
    }
    // AsyncCallback<boolean>：第一个参数是错误，第二个才是发送结果
    this.ws.send(text, (err: BusinessError, result: boolean) => {
      if (err || !result) {
        this.closed = true
      }
    })
    return true
  }

  close(code: number, reason: string): void {
    this.closed = true
    this.ws.close({ code: code, reason: reason })
  }

  cancel(): void {
    this.closed = true
    this.ws.close()
  }
}

/** 一起看 WebSocket 传输层：把鸿蒙 webSocket 的回调桥接到同步客户端 */
export class HarmonySyncTransport implements SyncSocketTransport {
  /** 当前连接的解绑函数；关闭时调用，保证监听与底层 socket 全部释放 */
  private detach: (() => void) | null = null

  connect(url: string, handlers: SyncSocketHandlers): SyncSocketHandle {
    this.release()
    const ws: webSocket.WebSocket = webSocket.createWebSocket()
    const handle: HarmonySocketHandle = new HarmonySocketHandle(ws)
    const onOpen = (err: BusinessError, _data: Object): void => {
      if (err) {
        handlers.onFailure(handle, err.message)
        return
      }
      handlers.onOpen(handle)
    }
    const onMessage = (err: BusinessError, value: string | ArrayBuffer): void => {
      if (err) {
        handlers.onFailure(handle, err.message)
        return
      }
      if (typeof value === 'string') {
        handlers.onMessage(value)
      }
    }
    const onClose = (err: BusinessError, value: webSocket.CloseResult): void => {
      if (err) {
        handlers.onFailure(handle, err.message)
        return
      }
      handlers.onClosed(handle, value.code, value.reason)
    }
    const onError = (err: BusinessError): void => {
      handlers.onFailure(handle, err.message)
    }
    // 鸿蒙 webSocket 只有 open / message / close / error 事件，没有"即将关闭"事件，
    // 所以 onClosing 不会被触发，统一由 close 事件通知上层。
    ws.on('open', onOpen)
    ws.on('message', onMessage)
    ws.on('close', onClose)
    ws.on('error', onError)
    this.detach = () => {
      ws.off('open', onOpen)
      ws.off('message', onMessage)
      ws.off('close', onClose)
      ws.off('error', onError)
    }
    ws.connect(url)
    return handle
  }

  /** 断开并释放当前连接的全部监听 */
  release(): void {
    if (this.detach !== null) {
      this.detach()
      this.detach = null
    }
  }
}
