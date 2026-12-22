/**
 * 定时器适配：鸿蒙的 setTimeout / setInterval 返回 number，clearTimeout / clearInterval 接收 number
 * （见官方 global.d.ts），所以这里不需要任何类型转换，只是给全工程的定时器一个统一入口，
 * 审计据此检查"离开页面时是否全部释放"。
 */
export function setTimerHandle(fn: () => void, ms: number): number {
  return setTimeout(fn, ms)
}

export function setIntervalHandle(fn: () => void, ms: number): number {
  return setInterval(fn, ms)
}

export function clearTimerHandle(id: number): void {
  clearTimeout(id)
}

export function clearIntervalHandle(id: number): void {
  clearInterval(id)
}
