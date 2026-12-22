#!/usr/bin/env node
/**
 * 星幕影院 · 鸿蒙版 静态审计（无需鸿蒙 SDK）。
 * 每条规则对应任务书的一条红线；任何一条不过，退出码非 0。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '')
const ETS_DIR = join(ROOT, 'entry', 'src', 'main', 'ets')

const errors = []
const warnings = []
const checks = []

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) {
      walk(full, out)
    } else if (name.endsWith('.ets')) {
      out.push(full)
    }
  }
  return out
}

const rel = (file) => relative(ROOT, file).replace(/\\/g, '/')
const fail = (file, line, rule, detail) => errors.push(`${rel(file)}:${line}  [${rule}] ${detail}`)

/** 去掉注释与字符串/模板字面量，保留换行以便定位行号 */
function strip(text) {
  let out = ''
  let i = 0
  const n = text.length
  let mode = 'code'
  let tplDepth = 0
  const blank = (c) => (c === '\n' ? '\n' : ' ')
  while (i < n) {
    const c = text[i]
    const d = i + 1 < n ? text[i + 1] : ''
    if (mode === 'code') {
      if (c === '/' && d === '/') {
        mode = 'line'
        i += 2
        continue
      }
      if (c === '/' && d === '*') {
        mode = 'block'
        i += 2
        continue
      }
      if (c === "'" || c === '"') {
        mode = c === "'" ? 'sq' : 'dq'
        out += ' '
        i += 1
        continue
      }
      if (c === '`') {
        mode = 'tpl'
        out += ' '
        i += 1
        continue
      }
      out += c === '\r' ? '' : c
      i += 1
      continue
    }
    if (mode === 'line') {
      if (c === '\n') {
        mode = 'code'
        out += '\n'
      }
      i += 1
      continue
    }
    if (mode === 'block') {
      if (c === '*' && d === '/') {
        mode = 'code'
        i += 2
        continue
      }
      out += blank(c)
      i += 1
      continue
    }
    if (mode === 'sq' || mode === 'dq') {
      if (c === '\\') {
        out += '  '
        i += 2
        continue
      }
      if ((mode === 'sq' && c === "'") || (mode === 'dq' && c === '"')) {
        mode = 'code'
      }
      out += blank(c)
      i += 1
      continue
    }
    if (mode === 'tplExpr') {
      if (c === '{') {
        tplDepth += 1
      } else if (c === '}') {
        if (tplDepth === 0) {
          mode = 'tpl'
        } else {
          tplDepth -= 1
        }
      }
      out += blank(c)
      i += 1
      continue
    }
    // 模板字面量
    if (c === '\\') {
      out += '  '
      i += 2
      continue
    }
    if (c === '`') {
      mode = 'code'
      out += ' '
      i += 1
      continue
    }
    if (c === '$' && d === '{') {
      mode = 'tplExpr'
      tplDepth = 0
      out += '  '
      i += 2
      continue
    }
    out += blank(c)
    i += 1
  }
  if (mode === 'line') {
    mode = 'code'
  }
  return { code: out, endMode: mode }
}

const OPEN = { '{': '}', '(': ')', '[': ']' }
const CLOSE = { '}': '{', ')': '(', ']': '[' }

/** 结构完整性：括号配平、字符串/注释闭合 */
function checkStructure(file, text) {
  const r = strip(text)
  const lines = r.code.split('\n')
  const stack = []
  for (let ln = 0; ln < lines.length; ln++) {
    const line = lines[ln]
    for (let k = 0; k < line.length; k++) {
      const ch = line[k]
      if (OPEN[ch] !== undefined) {
        stack.push({ ch, ln: ln + 1 })
      } else if (CLOSE[ch] !== undefined) {
        const top = stack.pop()
        if (top === undefined || top.ch !== CLOSE[ch]) {
          fail(file, ln + 1, 'STRUCT', `括号不配对：'${ch}'`)
          return
        }
      }
    }
  }
  if (stack.length > 0) {
    const first = stack[0]
    fail(file, first.ln, 'STRUCT', `从第 ${first.ln} 行的 '${first.ch}' 起未闭合`)
  }
  if (r.endMode !== 'code') {
    const name = { sq: '单引号字符串', dq: '双引号字符串', tpl: '模板字面量', block: '块注释', tplExpr: '模板表达式' }
    fail(file, 1, 'STRUCT', `存在未闭合的${name[r.endMode] ?? r.endMode}`)
  }
  if (!/\S/.test(r.code)) {
    fail(file, 1, 'STRUCT', '空文件')
  }
}

/* ───────── 乱码：非中/英/常用标点以外的文字 ───────── */
const GARBAGE_RE = /[\u0400-\u04FF\u0600-\u06FF\u0E00-\u0E7F\u3040-\u30FF\uAC00-\uD7AF]/
function checkGarbage(file, text) {
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    if (GARBAGE_RE.test(lines[i])) {
      fail(file, i + 1, 'GARBAGE', '出现与项目语言无关的文字（疑似乱码注入）')
    }
  }
}

/* ───────── 裸色值：页面只能用主题语义色 ───────── */
const RAW_COLOR_RE = /#[0-9a-fA-F]{3,8}\b|rgba?\(\s*\d/
/** 全工程唯一允许出现颜色字面量的文件（系统栏接口只收 '#AARRGGBB' 字符串） */
const COLOR_LITERAL_ALLOWLIST = ['entry/src/main/ets/platform/SystemColors.ets']
/** 业务层（页面/组件/状态）严禁引用系统颜色字面量；只有系统适配层可以 */
const COLOR_LITERAL_CONSUMERS = ['entry/src/main/ets/pages/', 'entry/src/main/ets/components/', 'entry/src/main/ets/store/']
/** 返回一行里注释（不在字符串内的行注释与块注释）覆盖的区间列表 [起, 止) */
function commentRanges(line) {
  const ranges = []
  let i = 0
  let quote = ''
  while (i < line.length) {
    const c = line[i]
    if (quote !== '') {
      if (c === '\\') {
        i += 2
        continue
      }
      if (c === quote) {
        quote = ''
      }
      i += 1
      continue
    }
    if (c === "'" || c === '"' || c === '`') {
      quote = c
      i += 1
      continue
    }
    if (c === '/' && line[i + 1] === '/') {
      ranges.push([i, line.length])
      break
    }
    if (c === '/' && line[i + 1] === '*') {
      const end = line.indexOf('*/', i + 2)
      const stop = end === -1 ? line.length : end + 2
      ranges.push([i, stop])
      i = stop
      continue
    }
    i += 1
  }
  return ranges
}

function inRanges(pos, ranges) {
  return ranges.some((r) => r[0] <= pos && pos < r[1])
}

function checkRawColor(file, text) {
  if (COLOR_LITERAL_ALLOWLIST.includes(rel(file))) {
    return
  }
  const businessLayer = COLOR_LITERAL_CONSUMERS.some((p) => rel(file).startsWith(p))
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const ranges = commentRanges(raw)
    const colorRe = new RegExp(RAW_COLOR_RE.source, 'g')
    let cm = colorRe.exec(raw)
    while (cm !== null) {
      if (!inRanges(cm.index, ranges)) {
        fail(file, i + 1, 'COLOR', '出现裸色值，请改用主题语义色')
      }
      cm = colorRe.exec(raw)
    }
    const sysRe = /from\s+['"][^'"]*SystemColors['"]/g
    let sm = sysRe.exec(raw)
    while (sm !== null) {
      if (businessLayer && !inRanges(sm.index, ranges)) {
        fail(file, i + 1, 'COLOR', '页面/组件/状态层禁止引用系统颜色字面量，请走 ThemeTokens')
      }
      sm = sysRe.exec(raw)
    }
  }
}

/* ───────── Kit 导入（官方编译错误码 10311001 / 10311005 / 10311007 / 10311008） ───────── */
const KIT_LIST = [
  '@kit.ArkTS', '@kit.AbilityKit', '@kit.ArkUI', '@kit.ArkWeb', '@kit.ArkData', '@kit.NetworkKit',
  '@kit.MediaKit', '@kit.AssetStoreKit', '@kit.BasicServicesKit', '@kit.PerformanceAnalysisKit',
  '@kit.CoreFileKit', '@kit.LocalizationKit',
]
function checkImports(file, text) {
  const path = rel(file)
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim()
    if (!t.startsWith('import ')) {
      continue
    }
    const kit = /from\s+['"](@kit\.[A-Za-z]+)['"]/.exec(t)
    if (kit !== null) {
      if (!KIT_LIST.includes(kit[1])) {
        fail(file, i + 1, 'KIT', `未登记的 Kit：${kit[1]}（请确认它属于 API 12 官方标准能力）`)
      }
      if (path.endsWith('.ts')) {
        fail(file, i + 1, 'KIT', '.ts 文件不得导入 Kit（10311005）；业务逻辑须保持零 Kit 依赖')
      }
      if (/^import\s+\*\s+as\s+/.test(t)) {
        fail(file, i + 1, 'KIT', 'Kit 不支持命名空间导入（10311007）')
      }
      continue
    }
    if (/^import\s+['"]@kit\./.test(t)) {
      fail(file, i + 1, 'KIT', 'Kit 不支持副作用导入（10311008）')
      continue
    }
    // 第三方依赖：只允许 starbase-core 与相对路径
    const bare = /from\s+['"]([^./][^'"]*)['"]/.exec(t)
    if (bare !== null && bare[1] !== 'starbase-core') {
      fail(file, i + 1, 'DEP', `第三方依赖 ${bare[1]} 未获允许（任务书禁止第三方 OHPM 依赖）`)
    }
  }
}

/* ───────── 本地引用必须真实存在（防止删文件后留下悬空 import） ───────── */
const LOCAL_EXPORTS = new Map()

/** 目标文件导出的名字集合（含 struct / async function / 重导出；不处理 export * 时返回 null 表示放行） */
function exportsOfLocal(path) {
  if (LOCAL_EXPORTS.has(path)) {
    return LOCAL_EXPORTS.get(path)
  }
  const code = strip(readFileSync(path, 'utf8')).code
  let names = new Set()
  let wildcard = false
  for (const m of code.matchAll(/\bexport\s+(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(?:struct|class|interface|type|enum|function|const|let|var)\s+([A-Za-z_$][\w$]*)/g)) {
    names.add(m[1])
  }
  for (const m of code.matchAll(/\bexport\s+(?:type\s+)?\{([^}]+)\}/g)) {
    for (const part of m[1].split(',')) {
      const cleaned = part.trim().replace(/^type\s+/, '')
      if (cleaned.length === 0) {
        continue
      }
      const alias = cleaned.includes(' as ') ? cleaned.split(' as ')[1].trim() : cleaned
      names.add(alias)
    }
  }
  if (/\bexport\s+\*/.test(code)) {
    wildcard = true
  }
  const result = wildcard ? null : names
  LOCAL_EXPORTS.set(path, result)
  return result
}

function checkLocalImports(file, text) {
  const dir = dirname(file)
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim()
    if (!t.startsWith('import ')) {
      continue
    }
    const m = /from\s+['"](\.[^'"]*)['"]/.exec(t)
    if (m === null) {
      continue
    }
    const base = resolve(dir, m[1])
    const target = [base + '.ets', base + '.ts', join(base, 'index.ets'), join(base, 'index.ts')].find((p) => existsSync(p))
    if (target === undefined) {
      fail(file, i + 1, 'IMPORT', `引用的模块不存在：${m[1]}`)
      continue
    }
    // 命名导入的每个名字都必须真实存在于目标模块（防止拼写错误在编译时才暴露）
    const braced = /\{([^}]*)\}/.exec(t)
    if (braced === null) {
      continue
    }
    const exported = exportsOfLocal(target)
    if (exported === null) {
      continue
    }
    for (const part of braced[1].split(',')) {
      const cleaned = part.trim().replace(/^type\s+/, '')
      if (cleaned.length === 0) {
        continue
      }
      const original = cleaned.includes(' as ') ? cleaned.split(' as ')[0].trim() : cleaned
      if (!exported.has(original)) {
        fail(file, i + 1, 'IMPORT', `模块 ${m[1]} 没有导出 "${original}"`)
      }
    }
  }
}

/* ───────── 深色卡片内的辅助文字：禁用 textMuted（深色下对比度不足） ───────── */
/** "卡片" = 以 surface / surfaceElevated / errorContainer 为底的容器；仅有细描边、无底色的容器不算 */
const CARD_BG_RE = /\.backgroundColor\(this\.theme\.tokens\.(surface|surfaceElevated|errorContainer)\)/
const MUTED_FONT_RE = /\.fontColor\(this\.theme\.tokens\.textMuted\)/g
const WS_RE = /\s/
const IDENT_RE = /[A-Za-z0-9_$]/

/** openPos 指向 '('，返回配对 ')' 的下标；不配平时返回末尾 */
function matchParen(code, openPos) {
  let depth = 0
  for (let i = openPos; i < code.length; i++) {
    if (code[i] === '(') {
      depth += 1
    } else if (code[i] === ')') {
      depth -= 1
      if (depth === 0) {
        return i
      }
    }
  }
  return code.length - 1
}

/** closePos 指向 ')'，返回配对 '(' 的下标 */
function matchParenBack(code, closePos) {
  let depth = 0
  for (let i = closePos; i >= 0; i--) {
    if (code[i] === ')') {
      depth += 1
    } else if (code[i] === '(') {
      depth -= 1
      if (depth === 0) {
        return i
      }
    }
  }
  return 0
}

function skipWsBack(code, p) {
  let q = p
  while (q >= 0 && WS_RE.test(code[q])) {
    q -= 1
  }
  return q
}

function skipWsFwd(code, p) {
  let q = p
  while (q < code.length && WS_RE.test(code[q])) {
    q += 1
  }
  return q
}

/** 从 from 起吞掉整条属性链（.a(..).b(..)），返回链尾之后的位置 */
function chainEnd(code, from) {
  let end = from
  for (let guard = 0; guard < 100; guard++) {
    const q = skipWsFwd(code, end)
    if (code[q] !== '.') {
      break
    }
    let r = q + 1
    while (r < code.length && IDENT_RE.test(code[r])) {
      r += 1
    }
    if (code[r] !== '(') {
      break
    }
    end = matchParen(code, r) + 1
  }
  return end
}

/**
 * 找出全部花括号块，并标记哪些是"卡片"。
 * 容器的属性写在它闭合 '}' 之后（Column() { … }.backgroundColor(...)），所以看闭合后的属性链；
 * 写在花括号之前的组件头（少见）也一并检查。
 */
function cardBlocks(code) {
  const stack = []
  const blocks = []
  for (let i = 0; i < code.length; i++) {
    if (code[i] === '{') {
      stack.push(i)
    } else if (code[i] === '}') {
      const open = stack.pop()
      if (open !== undefined) {
        blocks.push({ open: open, close: i, card: false })
      }
    }
  }
  for (const b of blocks) {
    const tail = code.slice(b.close + 1, chainEnd(code, b.close + 1))
    let head = ''
    let q = skipWsBack(code, b.open - 1)
    if (q >= 1 && code[q] === '>' && code[q - 1] === '=') {
      q = skipWsBack(code, q - 2)
    }
    if (q >= 0 && code[q] === ')') {
      q = skipWsBack(code, matchParenBack(code, q) - 1)
      let e = q
      while (e >= 0 && IDENT_RE.test(code[e])) {
        e -= 1
      }
      if (e < q) {
        head = code.slice(e + 1, b.open)
      }
    }
    b.card = CARD_BG_RE.test(tail) || CARD_BG_RE.test(head)
  }
  return blocks
}

/** 包含 dotPos（指向某属性调用前的 '.'）的整条链式调用的 [起, 止) */
function chainExtent(code, dotPos) {
  let start = dotPos
  for (let guard = 0; guard < 200; guard++) {
    let q = skipWsBack(code, start - 1)
    if (q < 0 || code[q] !== ')') {
      break
    }
    q = skipWsBack(code, matchParenBack(code, q) - 1)
    let e = q
    while (e >= 0 && IDENT_RE.test(code[e])) {
      e -= 1
    }
    if (e >= q) {
      break
    }
    const before = skipWsBack(code, e)
    if (before >= 0 && code[before] === '.') {
      start = before
      continue
    }
    start = e + 1
    break
  }
  const end = chainEnd(code, matchParen(code, code.indexOf('(', dotPos)) + 1)
  return { start: start, end: end }
}

/**
 * 判定：文字若位于任一"卡片"容器的花括号体内，或它自己的属性链带卡片底色，即违规。
 * 全部是按下标推进的确定性扫描，每层循环都有界。
 */
function checkCardTextContrast(file, text) {
  const code = strip(text).code
  const blocks = cardBlocks(code)
  const muted = new RegExp(MUTED_FONT_RE.source, 'g')
  let m = muted.exec(code)
  while (m !== null) {
    const p = m.index
    let inCard = blocks.some((b) => b.card && b.open < p && p < b.close)
    if (!inCard) {
      const ext = chainExtent(code, p)
      inCard = CARD_BG_RE.test(code.slice(ext.start, ext.end))
    }
    if (inCard) {
      let line = 1
      for (let i = 0; i < p; i++) {
        if (code.charCodeAt(i) === 10) {
          line += 1
        }
      }
      fail(file, line, 'CONTRAST', '深色卡片内的文字不得使用 textMuted，请改用 textSecondary')
    }
    m = muted.exec(code)
  }
}

/* ───────── 长列表与复用（依据官方状态管理 / 渲染控制文档） ───────── */
/**
 * @Reusable 只能装饰 V1 的 @Component；@ReusableV2 从 API 18 才支持。
 * 本工程基线是 API 12，V2 组件的复用由 Repeat 虚拟滚动默认提供，不需要也不能加这两个装饰器。
 */
function checkRendering(file, text) {
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const t = commentRangesSafe(lines[i])
    if (/@Reusable\b/.test(t) || /@ReusableV2\b/.test(t)) {
      fail(file, i + 1, 'RENDER', 'V2 组件不支持 @Reusable（V1 专用），@ReusableV2 需 API 18；复用请交给 Repeat 虚拟滚动')
    }
    if (/\bLazyForEach\s*\(/.test(t)) {
      fail(file, i + 1, 'RENDER', '长列表请使用 Repeat 虚拟滚动（官方推荐，API 12 起支持并默认复用）')
    }
  }
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
  const repeatRe = /\bRepeat\s*<[^>]+>\s*\(/g
  let m = repeatRe.exec(code)
  while (m !== null) {
    const tail = code.slice(m.index, m.index + 2000)
    if (!/\.virtualScroll\s*\(/.test(tail)) {
      fail(file, lineNumberOf(text, m.index), 'RENDER', 'Repeat 用于列表时必须开启 .virtualScroll，否则会一次性加载全部子组件')
    }
    // RepeatAttribute 只有 each / key / virtualScroll / template / templateId，没有 cachedCount
    const chain = repeatChain(code, m.index + m[0].length - 1)
    if (/\.cachedCount\s*\(/.test(chain)) {
      fail(file, lineNumberOf(text, m.index), 'RENDER', 'Repeat 没有 .cachedCount()；缓存数只能在 .template(..., { cachedCount }) 里给')
    }
    const keyAt = tail.search(/\.key\s*\(/)
    if (keyAt >= 0) {
      const open = tail.indexOf('(', keyAt)
      const close = matchParen(tail, open)
      const params = tail.slice(open + 1, close)
      if (/\bindex\b/.test(params)) {
        fail(file, lineNumberOf(text, m.index), 'RENDER', 'Repeat 的键不应包含下标：倒序或筛选时下标变化会导致节点全部重建')
      }
    }
    m = repeatRe.exec(code)
  }
}

/** Repeat<T>(…) 之后到属性链末尾的文本（跳过每个调用的括号内容，不会误吃后续其它组件） */
function repeatChain(code, openParen) {
  let p = matchParen(code, openParen) + 1
  let end = p
  for (let guard = 0; guard < 30; guard++) {
    const q = skipWsFwd(code, end)
    if (code[q] !== '.') {
      break
    }
    let r = q + 1
    while (r < code.length && IDENT_RE.test(code[r])) {
      r += 1
    }
    if (code[r] !== '(') {
      break
    }
    end = matchParen(code, r) + 1
  }
  return code.slice(p, end)
}

function lineNumberOf(text, pos) {
  let line = 1
  for (let i = 0; i < pos && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      line += 1
    }
  }
  return line
}

function commentRangesSafe(line) {
  const ranges = commentRanges(line)
  let out = ''
  for (let i = 0; i < line.length; i++) {
    out += inRanges(i, ranges) ? ' ' : line[i]
  }
  return out
}

/* ───────── 生命周期：使用了播放器 / 定时器的组件，离开页面必须释放 ───────── */
function blockEnd(code, open) {
  let depth = 0
  for (let i = open; i < code.length; i++) {
    if (code[i] === '{') {
      depth += 1
    } else if (code[i] === '}') {
      depth -= 1
      if (depth === 0) {
        return i
      }
    }
  }
  return code.length - 1
}

/** 每个 struct 的 [起, 止] 与花括号体；字符串/注释已由 strip 抹平，括号位置可信 */
function structBodies(code) {
  const out = []
  const re = /\bstruct\s+[A-Za-z_][A-Za-z0-9_]*/g
  let m = re.exec(code)
  while (m !== null) {
    const open = code.indexOf('{', m.index + m[0].length)
    if (open >= 0) {
      const close = blockEnd(code, open)
      out.push({ start: m.index, body: code.slice(open, close + 1) })
    }
    m = re.exec(code)
  }
  return out
}

/** 取 struct 体内某个方法的 `{…}` 体；找不到返回 null */
function methodBody(body, name) {
  const re = new RegExp('\\b' + name + '\\s*\\([^)]*\\)\\s*(?::\\s*[^{}]+)?\\{')
  const m = re.exec(body)
  if (m === null) {
    return null
  }
  const open = m.index + m[0].length - 1
  return body.slice(open, blockEnd(body, open) + 1)
}

function checkLifecycle(file, text) {
  const code = strip(text).code
  for (const s of structBodies(code)) {
    const usesPlayer = /\bappPlayer\s*\(/.test(s.body)
    const usesTimer = /\b(?:setTimeout|setInterval|setTimerHandle|setIntervalHandle)\s*\(/.test(s.body)
    if (!usesPlayer && !usesTimer) {
      continue
    }
    const line = lineNumberOf(code, s.start)
    const disappear = methodBody(s.body, 'aboutToDisappear')
    if (disappear === null) {
      fail(file, line, 'LIFECYCLE', '组件使用了播放器/定时器，却没有 aboutToDisappear 释放')
      continue
    }
    if (usesPlayer && !/\.release\s*\(/.test(disappear)) {
      fail(file, line, 'LIFECYCLE', '使用了播放器，aboutToDisappear 里必须调用 release()')
    }
    if (usesTimer && !/\b(?:clearTimeout|clearInterval|clearTimerHandle|clearIntervalHandle)\s*\(/.test(disappear)) {
      fail(file, line, 'LIFECYCLE', '使用了定时器，aboutToDisappear 里必须清理（clearTimerHandle / clearIntervalHandle / clearTimeout / clearInterval）')
    }
  }
}

/* ───────── 组件属性必须真实存在于 SDK 声明 ───────── */
/**
 * 本机没有鸿蒙 SDK，无法编译验证。tools/sdk-decls 里是官方 interface_sdk-js 的组件声明，
 * 用它核对每个链式属性调用（.xxx(）是否真实存在，防止凭印象写出不存在的属性。
 * 只检查链式属性行，JS 内置方法与工程自己的方法不在检查范围内。
 */
const DECL_DIR = join(ROOT, 'tools', 'sdk-decls')
const DECL_FALLBACK = new Set([
  // 字符串 / 数组 / JSON 等内置方法，也会出现在链式写法里
  'replace', 'trim', 'split', 'join', 'slice', 'substring', 'toLowerCase', 'toUpperCase', 'toFixed', 'padStart',
  'filter', 'map', 'forEach', 'indexOf', 'includes', 'find', 'some', 'every', 'push', 'reverse', 'sort', 'concat',
  'stringify', 'parse', 'then', 'catch', 'finally', 'toString', 'valueOf', 'entries', 'keys',
])
let DECLARED_METHODS = null

function loadDeclaredMethods() {
  if (DECLARED_METHODS !== null) {
    return DECLARED_METHODS
  }
  DECLARED_METHODS = new Set()
  if (!existsSync(DECL_DIR)) {
    return DECLARED_METHODS
  }
  for (const f of readdirSync(DECL_DIR)) {
    // 只收组件与通用属性声明；模块声明（@ohos.*）里的方法名不属于组件属性
    if (!f.endsWith('.d.ts') || f.startsWith('@ohos.')) {
      continue
    }
    const s = readFileSync(join(DECL_DIR, f), 'utf8')
    for (const m of s.matchAll(/^\s{2}([a-zA-Z_][a-zA-Z0-9_]*)\s*(?:<[^>]*>)?\s*\(/gm)) {
      DECLARED_METHODS.add(m[1])
    }
  }
  return DECLARED_METHODS
}

function checkDeclaredApi(file, text) {
  const declared = loadDeclaredMethods()
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const t = commentRangesSafe(lines[i])
    // 只检查行首的链式属性（".name(" 前面只有空白）；"this.x("、"Math.max(" 是方法调用，不在此列
    const m = /^\s*\.\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/.exec(t)
    if (m === null) {
      continue
    }
    if (!declared.has(m[1]) && !DECL_FALLBACK.has(m[1])) {
      fail(file, i + 1, 'API', `SDK 声明里找不到属性 .${m[1]}()，请核对官方参考`)
    }
  }
}

/* ───────── Kit 模块成员与事件名必须真实存在于模块声明 ───────── */
/** 工程里的导入名 → 模块声明文件 */
const MODULE_DECL = {
  http: '@ohos.net.http', webSocket: '@ohos.net.webSocket', preferences: '@ohos.data.preferences',
  window: '@ohos.window', display: '@ohos.display', pasteboard: '@ohos.pasteboard', hilog: '@ohos.hilog',
  util: '@ohos.util', asset: '@ohos.security.asset', webview: '@ohos.web.webview', media: '@ohos.multimedia.media',
}
const MODULE_TEXT = new Map()

function moduleText(name) {
  if (MODULE_TEXT.has(name)) {
    return MODULE_TEXT.get(name)
  }
  const path = join(DECL_DIR, MODULE_DECL[name] + '.d.ts')
  const text = existsSync(path) ? readFileSync(path, 'utf8') : ''
  MODULE_TEXT.set(name, text)
  return text
}

/** 顶层名字：interface / type / enum / namespace / class / function / const */
function hasTopLevel(decl, name) {
  return new RegExp('\\b(?:interface|type|enum|namespace|class|function|const|let)\\s+' + name + '\\b').test(decl)
}

/** 本文件从官方 Kit/模块导入的命名空间集合（避免把 `media` / `asset` 变量误当模块） */
function importedNamespaces(text) {
  const names = new Set()
  for (const line of text.split('\n')) {
    const t = commentRangesSafe(line)
    if (!/^import\s+\{/.test(t)) {
      continue
    }
    const from = /from\s+['"](@kit\.[A-Za-z]+|@ohos\.[A-Za-z0-9_.]+)['"]/.exec(t)
    if (from === null) {
      continue
    }
    const inner = /\{([^}]*)\}/.exec(t)
    if (inner === null) {
      continue
    }
    for (const part of inner[1].split(',')) {
      const cleaned = part.trim()
      if (cleaned.length === 0) {
        continue
      }
      const alias = cleaned.includes(' as ') ? cleaned.split(' as ')[1].trim() : cleaned
      names.add(alias)
    }
  }
  return names
}

function checkModuleApi(file, text) {
  const namespaces = importedNamespaces(text)
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const t = commentRangesSafe(lines[i])
    if (/\$r\(\s*['"]app\.media\./.test(t)) {
      continue
    }
    for (const m of t.matchAll(/\b(http|webSocket|preferences|window|display|pasteboard|hilog|util|asset|webview|media)\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
      if (!namespaces.has(m[1])) {
        continue
      }
      const decl = moduleText(m[1])
      if (decl.length === 0) {
        continue
      }
      if (!hasTopLevel(decl, m[2])) {
        fail(file, i + 1, 'API', `模块 ${MODULE_DECL[m[1]]} 里找不到 "${m[2]}"（${m[1]}.${m[2]}）`)
      }
    }
  }
}

/**
 * 事件名字符串：xxx.on('event', …) 的字面量必须出现在该变量所属模块声明的 on(type: 'event' 里。
 * 变量归属靠声明识别：`const x: ns.Type = …` 的类型标注，或 `const x = await ns.createYyy()` 的工厂函数。
 */
function checkEventNames(file, text) {
  const owners = moduleOwners(text)
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const t = commentRangesSafe(lines[i])
    const m = /\b([A-Za-z_][A-Za-z0-9_]*)\.(on|off)\(\s*'([a-zA-Z]+)'\s*,/.exec(t)
    if (m === null) {
      continue
    }
    const ns = owners.get(m[1])
    if (ns === undefined || MODULE_DECL[ns] === undefined) {
      continue
    }
    const decl = moduleText(ns)
    if (decl.length > 0 && !decl.includes(`'${m[3]}'`)) {
      fail(file, i + 1, 'API', `模块 ${MODULE_DECL[ns]} 没有事件 '${m[3]}'`)
    }
  }
}

/** 变量名 → 所属模块名。来源：`const x: ns.Type` / `private x: ns.Type` / `const x = await ns.createYyy()` */
function moduleOwners(text) {
  const owners = new Map()
  for (const raw of text.split('\n')) {
    const t = commentRangesSafe(raw)
    let m = /\b(?:const|let)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?::\s*([A-Za-z_][A-Za-z0-9_]*)\.|=\s*(?:await\s+)?([A-Za-z_][A-Za-z0-9_]*)\.create)/.exec(t)
    if (m !== null) {
      owners.set(m[1], m[2] ?? m[3])
      continue
    }
    m = /\bprivate\s+(?:readonly\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([A-Za-z_][A-Za-z0-9_]*)\.[A-Za-z]/.exec(t)
    if (m !== null) {
      owners.set(m[1], m[2])
    }
  }
  return owners
}

/** 变量名 → 声明里标注的类型名（来自 `const x: ns.Type` 或类字段 `private x: ns.Type`） */
function typedOwners(text) {
  const owners = new Map()
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const t = commentRangesSafe(lines[i])
    let m = /\b(?:const|let)\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)/.exec(t)
    if (m === null) {
      m = /\bprivate\s+(?:readonly\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)/.exec(t)
    }
    if (m !== null) {
      if (!owners.has(m[1])) {
        owners.set(m[1], [])
      }
      // 同名变量可能在不同作用域里类型不同：记录每次声明所在的行
      owners.get(m[1]).push({ line: i, typed: m[2] + '.' + m[3] })
    }
  }
  return owners
}

/** 去掉声明文件里的注释，保留换行 */
function stripDecl(decl) {
  return decl.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '')
}

/** 类型名 → 成员名集合。声明格式：两空格缩进的 `interface X {`，四空格缩进的成员 */
const DECL_MEMBERS = new Map()

function membersOf(ns, typeName) {
  const key = ns + '.' + typeName
  if (DECL_MEMBERS.has(key)) {
    return DECL_MEMBERS.get(key)
  }
  const set = new Set()
  const code = stripDecl(moduleText(ns)).split('\n')
  let inside = false
  let depth = 0
  for (const line of code) {
    if (!inside) {
      if (new RegExp('^\\s{2}(?:interface|class|declare class)\\s+' + typeName + '\\b').test(line)) {
        inside = true
        // 类型行自身就带着开头的 '{'
        depth = 1
      }
      continue
    }
    for (const ch of line) {
      if (ch === '{') {
        depth += 1
      } else if (ch === '}') {
        depth -= 1
      }
    }
    if (depth === 0) {
      break
    }
    const m = /^\s{4}(?:readonly\s+|static\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\??\s*(?:\(|:)/.exec(line)
    if (m !== null) {
      set.add(m[1])
    }
  }
  DECL_MEMBERS.set(key, set)
  return set
}

/**
 * 实例成员：带类型标注的变量，其 `.成员` 访问必须出现在该类型的声明里。
 * 一个变量取"它上方最近一次声明"的类型，避免不同作用域里的同名变量互相串扰。
 * 只核对声明文件里能找到的类型；找不到的类型（工程自己的类）不检查。
 */
function checkInstanceMembers(file, text) {
  const owners = typedOwners(text)
  if (owners.size === 0) {
    return
  }
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const t = commentRangesSafe(lines[i])
    for (const m of t.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\.([a-zA-Z_][a-zA-Z0-9_]*)/g)) {
      const decls = owners.get(m[1])
      if (decls === undefined) {
        continue
      }
      let typed = ''
      for (const d of decls) {
        if (d.line < i) {
          typed = d.typed
        }
      }
      if (typed.length === 0) {
        continue
      }
      const dot = typed.indexOf('.')
      const ns = typed.slice(0, dot)
      const typeName = typed.slice(dot + 1)
      if (MODULE_DECL[ns] === undefined) {
        continue
      }
      const members = membersOf(ns, typeName)
      if (members.size === 0) {
        continue
      }
      if (!members.has(m[2])) {
        fail(file, i + 1, 'API', `类型 ${typed} 的声明里没有成员 "${m[2]}"`)
      }
    }
  }
}

/* ───────── ArkTS 严格红线（任务书：0 个 any、无解构坑、无对象展开、无访问器） ───────── */
function checkArktsStrict(file, text) {
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const t = commentRangesSafe(lines[i]).trim()
    if (t.length === 0) {
      continue
    }
    // 对象展开：ArkTS 不支持展开对象字面量
    if (/\{\s*\.\.\.[A-Za-z_(]/.test(t)) {
      fail(file, i + 1, 'ARKTS', '不支持对象展开，请显式复制字段')
    }
    // any 类型
    if (/:\s*any\b|\bas\s+any\b|<\s*any\s*>/.test(t)) {
      fail(file, i + 1, 'ARKTS', '禁止使用 any')
    }
    // 解构声明：const { a } = x / const [a, b] = x / 函数参数里的解构
    if (/^\b(?:const|let|var)\s+[{[]/.test(t)) {
      fail(file, i + 1, 'ARKTS', '不支持解构声明，请逐个赋值')
    }
    // 访问器：ArkTS 的普通类不支持 get/set 访问器（@Computed 的 getter 不在此列）
    if (/^\s*(?:get|set)\s+[A-Za-z_][A-Za-z0-9_]*\s*\(/.test(lines[i]) && !/@Computed/.test(lines[i - 1] ?? '')) {
      fail(file, i + 1, 'ARKTS', '类中不支持 getter/setter 访问器，请改成普通方法')
    }
    if (/\bas\s+unknown\s+as\b/.test(t)) {
      fail(file, i + 1, 'ARKTS', '不支持双重类型断言，请引入明确的中间类型或适配函数')
    }
  }
}

/* ───────── 路由页入口：main_pages.json 登记页面必须有 @Entry（页面生命周期/返回键才生效） ───────── */
function checkPageEntry(file, text) {
  const code = strip(text).code
  if (!/(^|\n)\s*@Entry\b/.test(code)) {
    fail(file, 1, 'PAGE', '路由页缺少 @Entry 装饰器（main_pages.json 登记的页面必须是页面入口组件）')
  }
}

/* ───────── 审计规则自检：规则本身失效时直接失败，避免"假绿" ───────── */
const SELF_CASES = [
  {
    name: 'PAGE 路由页缺少 @Entry',
    src: '@ComponentV2\nexport struct A { build() { Column() { } } }',
    rule: 'PAGE',
    expect: true,
  },
  {
    name: 'PAGE 路由页含 @Entry（不报）',
    src: '@Entry\n@ComponentV2\nexport struct A { build() { Column() { } } }',
    rule: 'PAGE',
    expect: false,
  },
  {
    name: 'CONTRAST 卡片内 textMuted（闭合后写底色）',
    src: "struct A { build() { Column() { Text('x').fontColor(this.theme.tokens.textMuted) }.backgroundColor(this.theme.tokens.surface) } }",
    rule: 'CONTRAST',
    expect: true,
  },
  {
    name: 'CONTRAST 文字自带卡片底色',
    src: "struct A { build() { Column() { Text('x').fontColor(this.theme.tokens.textMuted).backgroundColor(this.theme.tokens.surface) } } }",
    rule: 'CONTRAST',
    expect: true,
  },
  {
    name: 'CONTRAST 页面背景上的 textMuted 不报',
    src: "struct A { build() { Column() { Text('x').fontColor(this.theme.tokens.textMuted) }.backgroundColor(this.theme.tokens.bg) } }",
    rule: 'CONTRAST',
    expect: false,
  },
  {
    name: 'CONTRAST 兄弟卡片不影响卡片外文字',
    src: "struct A { build() { Column() { Row() { Text('x') }.backgroundColor(this.theme.tokens.surface) Text('y').fontColor(this.theme.tokens.textMuted) } } }",
    rule: 'CONTRAST',
    expect: false,
  },
  {
    name: 'CONTRAST 卡片内 textSecondary 不报',
    src: "struct A { build() { Column() { Text('x').fontColor(this.theme.tokens.textSecondary) }.backgroundColor(this.theme.tokens.surface) } }",
    rule: 'CONTRAST',
    expect: false,
  },
  {
    name: 'STRUCT 未闭合花括号',
    src: "struct A { build() { Column() { Text('x') } }",
    rule: 'STRUCT',
    expect: true,
  },
  {
    name: 'STRUCT 字符串里的括号不计入',
    src: "struct A { build() { Text('}{') } }",
    rule: 'STRUCT',
    expect: false,
  },
  {
    name: 'COLOR 页面裸色值',
    src: "struct A { build() { Column().backgroundColor('#FF0000') } }",
    rule: 'COLOR',
    expect: true,
  },
  {
    name: 'COLOR 注释里的色值不报',
    src: "struct A { build() { Column() /* #FF0000 */ } }",
    rule: 'COLOR',
    expect: false,
  },
  {
    name: 'DEP 第三方依赖',
    src: "import { x } from 'some-third-party-lib'",
    rule: 'DEP',
    expect: true,
  },
  {
    name: 'KIT 命名空间导入 Kit',
    src: "import * as ArkUI from '@kit.ArkUI'",
    rule: 'KIT',
    expect: true,
  },
  {
    name: 'GARBAGE 无关文字',
    src: "const s = 'абв'",
    rule: 'GARBAGE',
    expect: true,
  },
  {
    name: 'RENDER @Reusable 装饰 V2 组件',
    src: '@Reusable @ComponentV2 struct A { build() { Column() { } } }',
    rule: 'RENDER',
    expect: true,
  },
  {
    name: 'RENDER LazyForEach',
    src: 'struct A { build() { List() { LazyForEach(ds, (i: number) => { ListItem() { } }) } } }',
    rule: 'RENDER',
    expect: true,
  },
  {
    name: 'RENDER Repeat 缺少 virtualScroll',
    src: 'struct A { build() { List() { Repeat<string>(this.a).each((ri: RepeatItem<string>) => { ListItem() { } }) } } }',
    rule: 'RENDER',
    expect: true,
  },
  {
    name: 'RENDER Repeat 键含下标',
    src: 'struct A { build() { List() { Repeat<string>(this.a).each((ri: RepeatItem<string>) => { ListItem() { } }).key((s: string, index: number): string => s + index).virtualScroll({ totalCount: 3 }) } } }',
    rule: 'RENDER',
    expect: true,
  },
  {
    name: 'RENDER 合规的 Repeat 不报',
    src: 'struct A { build() { List() { Repeat<string>(this.a).each((ri: RepeatItem<string>) => { ListItem() { } }).key((s: string): string => s).virtualScroll({ totalCount: 3 }) } } }',
    rule: 'RENDER',
    expect: false,
  },
  {
    name: 'RENDER Repeat 链上写 cachedCount（API 12 不存在）',
    src: 'struct A { build() { List() { Repeat<string>(this.a).each((ri: RepeatItem<string>) => { ListItem() { } }).key((s: string): string => s).virtualScroll({ totalCount: 3 }).cachedCount(8) } } }',
    rule: 'RENDER',
    expect: true,
  },
  {
    name: 'RENDER Repeat 之后其它 List 的 cachedCount 不误报',
    src: 'struct A { build() { Column() { List() { Repeat<string>(this.a).each((ri: RepeatItem<string>) => { ListItem() { } }).virtualScroll({ totalCount: 3 }) }.cachedCount(8) } } }',
    rule: 'RENDER',
    expect: false,
  },
  {
    name: 'IMPORT 引用不存在的模块',
    src: "import { x } from './DoesNotExist'",
    rule: 'IMPORT',
    expect: true,
  },
  {
    name: 'IMPORT 本地命名导入不存在',
    src: "import { NotExported } from './components/CinemaTopBar'",
    rule: 'IMPORT',
    expect: true,
  },
  {
    name: 'IMPORT 本地命名导入存在（不报）',
    src: "import { CinemaTopBar } from './components/CinemaTopBar'",
    rule: 'IMPORT',
    expect: false,
  },
  {
    name: 'API 不存在的组件属性',
    src: "struct A { build() { Column() { }\n.thisDoesNotExist(1) } }",
    rule: 'API',
    expect: true,
  },
  {
    name: 'API 参数里调用自身方法不算属性（不报）',
    src: "struct A { build() { Column() { }\n.bindSheet(this.show, this.content, this.options()) } }",
    rule: 'API',
    expect: false,
  },
  {
    name: 'API 模块里不存在的类型',
    src: "import { window } from '@kit.ArkUI'\nconst w: window.NoSuchWindow = null",
    rule: 'API',
    expect: true,
  },
  {
    name: 'API 模块里真实存在的类型（不报）',
    src: "import { window } from '@kit.ArkUI'\nconst w: window.Window = null",
    rule: 'API',
    expect: false,
  },
  {
    name: 'API 同名局部变量不当作模块（不报）',
    src: "interface M { kind: string }\nconst media: M = { kind: 'x' }\nconst k = media.kind",
    rule: 'API',
    expect: false,
  },
  {
    name: 'API 编造的事件名',
    src: "import { webSocket } from '@kit.NetworkKit'\nconst ws: webSocket.WebSocket = null\nws.on('closing', () => { })",
    rule: 'API',
    expect: true,
  },
  {
    name: 'API 真实存在的事件名（不报）',
    src: "import { webSocket } from '@kit.NetworkKit'\nconst ws: webSocket.WebSocket = null\nws.on('close', () => { })",
    rule: 'API',
    expect: false,
  },
  {
    name: 'API 实例上不存在的成员',
    src: "import { window } from '@kit.ArkUI'\nconst props: window.WindowProperties = mainWindow.getWindowProperties()\nconst a = props.avoidArea",
    rule: 'API',
    expect: true,
  },
  {
    name: 'API 实例上真实存在的成员（不报）',
    src: "import { window } from '@kit.ArkUI'\nconst props: window.WindowProperties = mainWindow.getWindowProperties()\nconst r = props.windowRect",
    rule: 'API',
    expect: false,
  },
  {
    name: 'API 工程自己类型的成员不检查（不报）',
    src: 'const e: MyEngine = new MyEngine()\nconst n = e.anythingAtAll',
    rule: 'API',
    expect: false,
  },
  {
    name: 'API 同名变量在不同作用域类型不同（不报）',
    src: 'const a: window.WindowProperties = f()\nconst r = a.windowRect\nconst a: window.SystemBarProperties = g()\nconst c = a.statusBarColor',
    rule: 'API',
    expect: false,
  },
  {
    name: 'API 同名变量后半段的错误成员仍能报出',
    src: 'const a: window.WindowProperties = f()\nconst a: window.SystemBarProperties = g()\nconst c = a.windowRect',
    rule: 'API',
    expect: true,
  },
  {
    name: 'API 播放器编造的成员',
    src: 'const p: media.AVPlayer = null',
    rule: 'API',
    expect: false,
  },
  {
    name: 'ARKTS 对象展开',
    src: 'const b = { ...a, x: 1 }',
    rule: 'ARKTS',
    expect: true,
  },
  {
    name: 'ARKTS any 类型',
    src: 'const a: any = 1',
    rule: 'ARKTS',
    expect: true,
  },
  {
    name: 'ARKTS 解构声明',
    src: 'const { a, b } = obj',
    rule: 'ARKTS',
    expect: true,
  },
  {
    name: 'ARKTS 普通类的 getter 访问器',
    src: 'class A {\n  get size(): number {\n    return 1\n  }\n}',
    rule: 'ARKTS',
    expect: true,
  },
  {
    name: 'ARKTS @Computed 的 getter 不报',
    src: 'struct A {\n  @Computed\n  get size(): number {\n    return 1\n  }\n}',
    rule: 'ARKTS',
    expect: false,
  },
  {
    name: 'ARKTS 双重类型断言',
    src: 'const n = x as unknown as number',
    rule: 'ARKTS',
    expect: true,
  },
  {
    name: 'ARKTS 正常的对象字面量不报',
    src: 'const a: Shape = { x: 1, y: 2 }',
    rule: 'ARKTS',
    expect: false,
  },
  {
    name: 'LIFECYCLE 用播放器但没有 aboutToDisappear',
    src: 'struct A {\n  @Local p = appPlayer()\n  build() { Column() { } }\n}',
    rule: 'LIFECYCLE',
    expect: true,
  },
  {
    name: 'LIFECYCLE 用播放器但 aboutToDisappear 未 release',
    src: 'struct A {\n  @Local p = appPlayer()\n  aboutToDisappear(): void {\n    this.p.stopSync()\n  }\n  build() { Column() { } }\n}',
    rule: 'LIFECYCLE',
    expect: true,
  },
  {
    name: 'LIFECYCLE 用播放器并 release（不报）',
    src: 'struct A {\n  @Local p = appPlayer()\n  aboutToDisappear(): void {\n    this.p.release()\n  }\n  build() { Column() { } }\n}',
    rule: 'LIFECYCLE',
    expect: false,
  },
  {
    name: 'LIFECYCLE 用定时器但离开未清理',
    src: 'struct A {\n  aboutToAppear(): void {\n    setTimerHandle(() => { }, 10)\n  }\n  build() { Column() { } }\n}',
    rule: 'LIFECYCLE',
    expect: true,
  },
  {
    name: 'LIFECYCLE 用定时器并在 aboutToDisappear 清理（不报）',
    src: 'struct A {\n  aboutToAppear(): void {\n    setIntervalHandle(() => { }, 10)\n  }\n  aboutToDisappear(): void {\n    clearIntervalHandle(1)\n  }\n  build() { Column() { } }\n}',
    rule: 'LIFECYCLE',
    expect: false,
  },
  {
    name: 'LIFECYCLE 定时器在配套 class 里（struct 不直接调，不报）',
    src: 'class P {\n  start(): void {\n    setIntervalHandle(() => { }, 10)\n  }\n}\nstruct A {\n  build() { Column() { } }\n}',
    rule: 'LIFECYCLE',
    expect: false,
  },
]

function selfCheck() {
  const virtual = join(ETS_DIR, '__self_check__.ets')
  let broken = 0
  for (const c of SELF_CASES) {
    errors.length = 0
    checkStructure(virtual, c.src)
    checkGarbage(virtual, c.src)
    checkRawColor(virtual, c.src)
    checkImports(virtual, c.src)
    checkLocalImports(virtual, c.src)
    checkCardTextContrast(virtual, c.src)
    checkRendering(virtual, c.src)
    checkDeclaredApi(virtual, c.src)
    checkModuleApi(virtual, c.src)
    checkEventNames(virtual, c.src)
    checkInstanceMembers(virtual, c.src)
    checkArktsStrict(virtual, c.src)
    checkLifecycle(virtual, c.src)
    if (c.rule === 'PAGE') {
      checkPageEntry(virtual, c.src)
    }
    const hit = errors.some((e) => e.includes(`[${c.rule}]`))
    if (hit !== c.expect) {
      broken += 1
      console.log(`✗ 规则自检失败：${c.name}（期望${c.expect ? '报' : '不报'}，实际${hit ? '报' : '不报'}）`)
    }
  }
  errors.length = 0
  return broken
}

/* ───────── 主入口（被直接运行时才执行） ───────── */
function main() {
  const broken = selfCheck()
  const files = walk(ETS_DIR, [])
  for (const f of files) {
    const text = readFileSync(f, 'utf8')
    checkStructure(f, text)
    checkGarbage(f, text)
    checkRawColor(f, text)
    checkImports(f, text)
    checkLocalImports(f, text)
    checkCardTextContrast(f, text)
    checkRendering(f, text)
    checkDeclaredApi(f, text)
    checkModuleApi(f, text)
    checkEventNames(f, text)
    checkInstanceMembers(f, text)
    checkArktsStrict(f, text)
    checkLifecycle(f, text)
  }
  const pagesJson = join(ROOT, 'entry', 'src', 'main', 'resources', 'base', 'profile', 'main_pages.json')
  if (existsSync(pagesJson)) {
    const pages = JSON.parse(readFileSync(pagesJson, 'utf8')).src
    for (const p of pages) {
      const target = join(ETS_DIR, `${p}.ets`)
      if (!existsSync(target)) {
        fail(pagesJson, 1, 'PAGE', `main_pages.json 登记的页面不存在：${p}`)
        continue
      }
      checkPageEntry(target, readFileSync(target, 'utf8'))
    }
  }
  for (const e of errors) {
    console.log(`✗ ${e}`)
  }
  console.log(`规则自检 ${SELF_CASES.length} 例，失败 ${broken} 个；审计文件 ${files.length} 个，问题 ${errors.length} 个`)
  if (errors.length > 0 || broken > 0 || loadDeclaredMethods().size === 0) {
    if (loadDeclaredMethods().size === 0) {
      console.log('✗ 缺少 SDK 声明文件：请先运行 node tools/fetch-sdk-decls.mjs tools/sdk-decls')
    }
    process.exit(1)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}

export {
  strip, walk, ETS_DIR, errors, warnings, checks, fail, rel,
  checkStructure, checkGarbage, checkRawColor, checkImports, checkLocalImports, checkCardTextContrast,
  checkPageEntry,
}
