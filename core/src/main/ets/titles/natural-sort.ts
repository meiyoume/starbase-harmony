/**
 * 自然排序（"人类排序"）：数字段按数值比、非数字段忽略大小写按码元字典序比。
 * `第2集` 排在 `第10集` 前面，`S01E2` 排在 `S01E10` 前面。
 * 纯循环实现（无生成器 / 无 localeCompare），ArkTS 兼容且结果与设备区域无关。
 */
interface Chunk {
  text: string
  isDigit: boolean
}

/** 从 start 起切出一段"同为数字或同为非数字"的片段 */
function nextChunk(s: string, start: number): Chunk {
  const digit = isDigitAt(s, start)
  let i = start + 1
  while (i < s.length && isDigitAt(s, i) === digit) {
    i++
  }
  return { text: s.substring(start, i), isDigit: digit }
}

function isDigitAt(s: string, i: number): boolean {
  const c = s.charCodeAt(i)
  return c >= 48 && c <= 57
}

/** 数字段比较：先比数值，相等再比原始长度（`2` 排在 `02` 前，保证稳定） */
function compareNumeric(x: string, y: string): number {
  const nx = stripLeadingZeros(x)
  const ny = stripLeadingZeros(y)
  if (nx.length !== ny.length) {
    return nx.length < ny.length ? -1 : 1
  }
  if (nx !== ny) {
    return nx < ny ? -1 : 1
  }
  if (x.length !== y.length) {
    return x.length < y.length ? -1 : 1
  }
  return 0
}

function stripLeadingZeros(x: string): string {
  let i = 0
  while (i < x.length - 1 && x.charCodeAt(i) === 48) {
    i++
  }
  return x.substring(i)
}

/** ASCII 字母转小写（只处理 A-Z，非 ASCII 原样返回，避免区域设置干扰） */
function lowerCode(c: number): number {
  return c >= 65 && c <= 90 ? c + 32 : c
}

/** 忽略大小写的逐码元比较 */
function compareIgnoreCase(a: string, b: string): number {
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) {
    const x = lowerCode(a.charCodeAt(i))
    const y = lowerCode(b.charCodeAt(i))
    if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  if (a.length !== b.length) {
    return a.length < b.length ? -1 : 1
  }
  return 0
}

/** 比较两个字符串的自然顺序 */
export function naturalCompare(a: string, b: string): number {
  if (a === b) {
    return 0
  }
  // 空串比任何非空串小；显式写死保证对称
  if (a.length === 0) {
    return -1
  }
  if (b.length === 0) {
    return 1
  }

  let ia = 0
  let ib = 0
  for (;;) {
    const aDone = ia >= a.length
    const bDone = ib >= b.length
    if (aDone && bDone) {
      break
    }
    if (aDone) {
      return -1
    }
    if (bDone) {
      return 1
    }
    const ca = nextChunk(a, ia)
    const cb = nextChunk(b, ib)
    ia += ca.text.length
    ib += cb.text.length
    if (ca.isDigit !== cb.isDigit) {
      // 数字段优先靠前
      return ca.isDigit ? -1 : 1
    }
    const cmp = ca.isDigit ? compareNumeric(ca.text, cb.text) : compareIgnoreCase(ca.text, cb.text)
    if (cmp !== 0) {
      return cmp
    }
  }
  return compareIgnoreCase(a, b)
}

/** 稳定比较器（直接喂给 sort） */
export function naturalSort<T>(items: readonly T[], key: (item: T) => string): T[] {
  const decorated: Array<{ item: T; index: number; k: string }> = []
  for (let i = 0; i < items.length; i++) {
    decorated.push({ item: items[i], index: i, k: key(items[i]) })
  }
  const sorted = decorated.slice().sort((x, y) => {
    const c = naturalCompare(x.k, y.k)
    return c !== 0 ? c : x.index - y.index
  })
  const out: T[] = []
  for (const d of sorted) {
    out.push(d.item)
  }
  return out
}
