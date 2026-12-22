/**
 * 字幕字节流的编码识别（对齐安卓 SubtitleParser.decode）。
 * 国内 .srt 十有八九是 GBK/GB18030；必须先判定再解，判错就是全盘乱码。
 *
 * 判定顺序：UTF-8 BOM → UTF-16 BOM → 无 BOM 的 UTF-16 → 严格 UTF-8 校验 → GB18030 兜底。
 */
export interface DecodedText {
  readonly text: string
  readonly charset: string
}

const UTF8_BOM = [0xef, 0xbb, 0xbf]

function startsWith(bytes: Uint8Array, prefix: number[]): boolean {
  if (bytes.length < prefix.length) {
    return false
  }
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[i] !== prefix[i]) {
      return false
    }
  }
  return true
}

/**
 * 严格 UTF-8 校验：任何非法序列、超长编码、代理区码点、超出 U+10FFFF 都判否。
 * TextDecoder 永远不抛（会静默替换成 U+FFFD），所以必须自己逐字节验。
 */
export function isStrictUtf8(bytes: Uint8Array): boolean {
  const n = bytes.length
  let i = 0
  while (i < n) {
    const b0 = bytes[i]
    if (b0 < 0x80) {
      i++
      continue
    }
    let need = 0
    let minCp = 0
    let cp = 0
    if (b0 >= 0xc2 && b0 <= 0xdf) {
      need = 1
      cp = b0 & 0x1f
      minCp = 0x80
    } else if (b0 >= 0xe0 && b0 <= 0xef) {
      need = 2
      cp = b0 & 0x0f
      minCp = 0x800
    } else if (b0 >= 0xf0 && b0 <= 0xf4) {
      need = 3
      cp = b0 & 0x07
      minCp = 0x10000
    } else {
      // 0x80-0xC1（续字节 / 超长）与 0xF5-0xFF 非法
      return false
    }
    for (let k = 1; k <= need; k++) {
      if (i + k >= n) {
        return false
      }
      const b = bytes[i + k]
      if (b < 0x80 || b > 0xbf) {
        return false
      }
      cp = (cp << 6) | (b & 0x3f)
    }
    if (cp < minCp || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
      return false
    }
    i += need + 1
  }
  return true
}

/** UTF-16 → 字符串（按码元直接拼接，保持不配对代理的原样行为与 TextDecoder 一致由调用方保证） */
function utf16ToString(bytes: Uint8Array, offset: number, littleEndian: boolean): string {
  let out = ''
  for (let i = offset; i + 1 < bytes.length; i += 2) {
    const lo = bytes[i]
    const hi = bytes[i + 1]
    out += String.fromCharCode(littleEndian ? lo | (hi << 8) : (lo << 8) | hi)
  }
  return out
}

function isUtf16Pattern(bytes: Uint8Array): 'le' | 'be' | null {
  if (bytes.length < 8) {
    return null
  }
  const probe = Math.min(bytes.length, 512)
  let zeroEven = 0
  let zeroOdd = 0
  for (let i = 0; i < probe; i++) {
    if (bytes[i] === 0) {
      if (i % 2 === 0) {
        zeroEven++
      } else {
        zeroOdd++
      }
    }
  }
  const half = Math.trunc(probe / 2)
  if (zeroEven > (half * 6) / 10 && zeroOdd < half / 10) {
    return 'be'
  }
  if (zeroOdd > (half * 6) / 10 && zeroEven < half / 10) {
    return 'le'
  }
  return null
}

/**
 * 字节 → 文本 + 判定出的编码名。
 * GB18030 解码依赖运行时（ArkTS 侧用 util.TextDecoder；Node 侧用 TextDecoder('gb18030')），
 * 通过 decodeGb18030 回调注入，核心逻辑保持零平台依赖。
 */
export function decodeSubtitleBytes(
  bytes: Uint8Array,
  decodeUtf8: (b: Uint8Array) => string,
  decodeGb18030: (b: Uint8Array) => string,
): DecodedText {
  if (bytes.length === 0) {
    return { text: '', charset: 'empty' }
  }
  // 1) UTF-8 BOM
  if (startsWith(bytes, UTF8_BOM)) {
    return { text: decodeUtf8(bytes.subarray(3)), charset: 'UTF-8 BOM' }
  }
  // 2) UTF-16 BOM
  if (bytes.length >= 2) {
    const b0 = bytes[0]
    const b1 = bytes[1]
    if (b0 === 0xff && b1 === 0xfe) {
      return { text: utf16ToString(bytes, 2, true), charset: 'UTF-16 LE' }
    }
    if (b0 === 0xfe && b1 === 0xff) {
      return { text: utf16ToString(bytes, 2, false), charset: 'UTF-16 BE' }
    }
  }
  // 3) 无 BOM 的 UTF-16：ASCII 文本在 UTF-16 里每两个字节有一个是 00
  const utf16 = isUtf16Pattern(bytes)
  if (utf16 === 'be') {
    return { text: utf16ToString(bytes, 0, false), charset: 'UTF-16 BE (no BOM)' }
  }
  if (utf16 === 'le') {
    return { text: utf16ToString(bytes, 0, true), charset: 'UTF-16 LE (no BOM)' }
  }
  // 4) 严格 UTF-8 校验
  if (isStrictUtf8(bytes)) {
    return { text: decodeUtf8(bytes), charset: 'UTF-8' }
  }
  // 5) 国标兜底
  return { text: decodeGb18030(bytes), charset: 'GB18030' }
}
