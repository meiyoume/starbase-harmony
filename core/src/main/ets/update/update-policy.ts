/**
 * 更新链路的纯逻辑（对齐安卓 update/UpdatePolicy.kt）。
 * CNB 国内直连优先，GitHub 仅兜底；所有下载地址必须过可信前缀白名单。
 */

/** CNB 国内镜像（同 tag 同附件、免登录直连，下载首选） */
export const HARMONY_CNB_REPO_URL = 'https://cnb.cool/meiyoume/starbase-harmony'
export const HARMONY_CNB_RELEASES_PAGE = `${HARMONY_CNB_REPO_URL}/-/releases`
const TRUSTED_CNB_PREFIX = `${HARMONY_CNB_REPO_URL}/`
/** GitHub 兜底仓库 */
export const HARMONY_GITHUB_REPO_URL = 'https://github.com/meiyoume/starbase-harmony'
const TRUSTED_GITHUB_PREFIX = `${HARMONY_GITHUB_REPO_URL}/`
export const HARMONY_GITHUB_UPDATE_API = `https://api.github.com/repos/meiyoume/starbase-harmony/releases/latest`
/** GitHub 加速镜像（原始地址放最后，镜像全挂时能救场） */
const MIRROR_PREFIXES: readonly string[] = ['https://gh-proxy.com/', 'https://ghfast.top/', 'https://ghproxy.net/']

/** 鸿蒙应用包后缀 */
const PACKAGE_EXT = '.hap'
const PACKAGE_PREFIX = 'starbase-'

export interface AssetInfo {
  name: string
  url: string
  size: number
  /** GitHub API 的 digest 字段（形如 `sha256:xxxx`），没有就空串 */
  digest: string
}

/** 期望的 sha256（小写 64 位）；没有或不合法返回空串 */
export function expectedSha256(digest: string): string {
  const k = digest.indexOf(':')
  if (k <= 0 || digest.substring(0, k).toLowerCase() !== 'sha256') {
    return ''
  }
  const s = digest.substring(k + 1).trim().toLowerCase()
  return s.length === 64 ? s : ''
}

export function cnbAssetUrl(tag: string, name: string): string {
  return `${HARMONY_CNB_REPO_URL}/-/releases/download/${tag}/${name}?share=true`
}

/** 下载地址是否可信：严格前缀匹配，且前缀之后必须是 releases/download/ 路径 */
export function isTrustedAssetUrl(url: string): boolean {
  if (url.length === 0) {
    return false
  }
  if (url.startsWith(TRUSTED_CNB_PREFIX)) {
    return url.substring(TRUSTED_CNB_PREFIX.length).startsWith('-/releases/download/')
  }
  if (!url.startsWith(TRUSTED_GITHUB_PREFIX)) {
    return false
  }
  return url.substring(TRUSTED_GITHUB_PREFIX.length).startsWith('releases/download/')
}

/** GitHub 资产地址 → CNB 直链；不是可信的 GitHub 资产返回空串 */
export function cnbFromGithub(githubUrl: string): string {
  if (!isTrustedAssetUrl(githubUrl)) {
    return ''
  }
  if (githubUrl.startsWith(TRUSTED_CNB_PREFIX)) {
    return githubUrl
  }
  const rest = githubUrl.substring(TRUSTED_GITHUB_PREFIX.length)
  if (!rest.startsWith('releases/download/')) {
    return ''
  }
  return `${HARMONY_CNB_REPO_URL}/-/releases/download/${rest.substring('releases/download/'.length).split('?')[0]}?share=true`
}

/** 下载镜像候选（CNB 直连最前） */
export function mirrorUrls(originalUrl: string): string[] {
  const out: string[] = []
  const cnb = cnbFromGithub(originalUrl)
  if (cnb.length > 0) {
    out.push(cnb)
  }
  if (originalUrl.startsWith('https://github.com/') || originalUrl.startsWith('http://github.com/')) {
    for (const p of MIRROR_PREFIXES) {
      out.push(p + originalUrl)
    }
  }
  out.push(originalUrl)
  return out
}

/** 版本号比较（只比较数字段，容忍 `v` 前缀和 `-alpha.1` 这类后缀）；>0 表示 a 更新 */
export function compareVersion(a: string, b: string): number {
  const pa = numericParts(a)
  const pb = numericParts(b)
  const n = Math.max(pa.length, pb.length)
  for (let i = 0; i < n; i++) {
    const x = i < pa.length ? pa[i] : 0
    const y = i < pb.length ? pb[i] : 0
    if (x !== y) {
      return x > y ? 1 : -1
    }
  }
  return 0
}

function numericParts(v: string): number[] {
  if (v.trim().length === 0) {
    return []
  }
  const core = v.trim().replace(/^v/, '').split('-')[0].split('+')[0]
  const out: number[] = []
  for (const p of core.split('.')) {
    if (/^\d+$/.test(p)) {
      out.push(Number(p))
    }
  }
  return out
}

/** 是否值得提示更新：优先按版本号数字比较 */
export function shouldUpdate(currentName: string, remoteName: string): boolean {
  return compareVersion(remoteName, currentName) > 0
}

/** 在一个 release 的资产里挑出鸿蒙安装包；没有返回 null */
export function pickAsset(assets: ReadonlyArray<AssetInfo>, versionName: string): AssetInfo | null {
  const packages = assets.filter((a) => a.name.toLowerCase().endsWith(PACKAGE_EXT) && isTrustedAssetUrl(a.url))
  if (packages.length === 0) {
    return null
  }
  const v = versionName.trim().replace(/^v/, '')
  const exact = packages.find((a) => a.name.toLowerCase() === `${PACKAGE_PREFIX}${v}${PACKAGE_EXT}`)
  if (exact !== undefined) {
    return exact
  }
  // 只认 starbase- 前缀的包；release 里没有匹配的安装包就返回 null
  return packages.find((a) => a.name.toLowerCase().startsWith(PACKAGE_PREFIX)) ?? null
}

export type UpdateDecision =
  | { readonly kind: 'update'; readonly asset: AssetInfo }
  | { readonly kind: 'up_to_date' }
  | { readonly kind: 'no_asset' }

/** 检查更新的唯一判定入口：先判版本（防降级），再挑资产 */
export function decideUpdate(currentName: string, remoteTag: string, assets: ReadonlyArray<AssetInfo>): UpdateDecision {
  const tag = remoteTag.trim()
  if (tag.length === 0 || !shouldUpdate(currentName, tag)) {
    return { kind: 'up_to_date' }
  }
  const asset = pickAsset(assets, tag.replace(/^v/, ''))
  return asset === null ? { kind: 'no_asset' } : { kind: 'update', asset }
}

export interface CnbRelease {
  tag: string
  versionName: string
  assetName: string
  assetUrl: string
}

/**
 * 从 CNB 发布页 HTML 解析最新版本。
 * CNB 无可匿名调用的 releases API，但发布页 SSR 出全部 tag 与附件名；
 * 取语义化版本号最大的 tag，安装包直链确定性拼出。
 */
export function parseCnbReleasesPage(html: string): CnbRelease | null {
  if (html.trim().length === 0) {
    return null
  }
  const tags = new Set<string>()
  for (const m of html.matchAll(/\/releases\/tag\/([A-Za-z0-9._-]+)/g)) {
    if (m[1] !== undefined) {
      tags.add(m[1])
    }
  }
  let bestTag = ''
  let bestVer = ''
  for (const tag of tags) {
    const m = /(\d+\.\d+\.\d+)/.exec(tag)
    if (m === null || m[1] === undefined) {
      continue
    }
    if (bestVer.length === 0 || compareVersion(m[1], bestVer) > 0) {
      bestVer = m[1]
      bestTag = tag
    }
  }
  if (bestTag.length === 0 || bestVer.length === 0) {
    return null
  }
  const packageName = `${PACKAGE_PREFIX}${bestVer}${PACKAGE_EXT}`
  if (html.indexOf(packageName) < 0) {
    return null
  }
  return { tag: bestTag, versionName: bestVer, assetName: packageName, assetUrl: cnbAssetUrl(bestTag, packageName) }
}

/** GitHub releases/latest 接口的 JSON → 资产列表与 tag */
export function parseGithubRelease(json: unknown): { tag: string; assets: AssetInfo[]; notes: string } | null {
  if (json === null || typeof json !== 'object' || Array.isArray(json)) {
    return null
  }
  const o = json as Record<string, unknown>
  const tag = typeof o['tag_name'] === 'string' ? o['tag_name'] : ''
  if (tag.length === 0) {
    return null
  }
  const assets: AssetInfo[] = []
  if (Array.isArray(o['assets'])) {
    for (const a of o['assets']) {
      if (a === null || typeof a !== 'object' || Array.isArray(a)) {
        continue
      }
      const ao = a as Record<string, unknown>
      assets.push({
        name: typeof ao['name'] === 'string' ? ao['name'] : '',
        url: typeof ao['browser_download_url'] === 'string' ? ao['browser_download_url'] : '',
        size: typeof ao['size'] === 'number' ? ao['size'] : 0,
        digest: typeof ao['digest'] === 'string' ? ao['digest'] : '',
      })
    }
  }
  return { tag, assets, notes: typeof o['body'] === 'string' ? o['body'] : '' }
}

const MAX_BULLETS = 6
const MAX_BULLET_LEN = 90
/** 出现这些词的标题之后的内容一律不收（技术说明，不是给用户看的） */
const STOP_HEADINGS: readonly string[] = ['SHA256', 'SHA-256', '校验', '安装包', '镜像', '签名']

/** 去掉行内 Markdown 记号 */
export function cleanInline(s: string): string {
  let t = s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  t = t.split('**').join('').split('__').join('').split('`').join('')
  return t.trim().replace(/\s{2,}/g, ' ')
}

/** 把 release notes 的 Markdown 清洗成要点列表（最多 6 条，单条 90 字） */
export function notesList(notes: string): string[] {
  if (notes.trim().length === 0) {
    return []
  }
  const out: string[] = []
  for (const raw of notes.split('\n')) {
    const line = raw.trim()
    if (line.length === 0) {
      continue
    }
    const headingish = line.replace(/^#+/, '').trim()
    if (STOP_HEADINGS.some((w) => headingish.indexOf(w) >= 0)) {
      const looksLikeHeading = line.startsWith('#') || (line.length <= 40 && !/^[-*•]/.test(line))
      if (looksLikeHeading) {
        break
      }
    }
    const isBullet = line.startsWith('- ') || line.startsWith('* ') || line.startsWith('• ') || line.startsWith('・')
    if (!isBullet) {
      continue
    }
    const text = cleanInline(line.substring(2).trim())
    if (text.length === 0) {
      continue
    }
    out.push(text.length > MAX_BULLET_LEN ? `${text.substring(0, MAX_BULLET_LEN - 1)}…` : text)
    if (out.length >= MAX_BULLETS) {
      break
    }
  }
  return out
}

export interface UpdateCheckInput {
  /** 本地版本名（如 "1.0.0"） */
  currentName: string
  /** CNB 发布页 HTML；拉取失败给空串 */
  cnbHtml: string
  /** GitHub releases/latest 的响应；未拉取或失败给 null */
  githubJson: unknown
}

export interface UpdateCheckResult {
  decision: UpdateDecision
  /** 远端版本 tag */
  remoteTag: string
  /** 更新要点（已清洗） */
  notes: string[]
  /** 实际命中的源 */
  source: 'cnb' | 'github' | 'none'
}

/** 一次完整检查：CNB 优先，CNB 没有结果再看 GitHub；两端都没有新版本时返回 up_to_date */
export function checkUpdate(input: UpdateCheckInput): UpdateCheckResult {
  const cnb = parseCnbReleasesPage(input.cnbHtml)
  if (cnb !== null) {
    const decision = decideUpdate(input.currentName, cnb.tag, [{ name: cnb.assetName, url: cnb.assetUrl, size: 0, digest: '' }])
    return { decision, remoteTag: cnb.tag, notes: [], source: 'cnb' }
  }
  const gh = parseGithubRelease(input.githubJson)
  if (gh === null) {
    return { decision: { kind: 'up_to_date' }, remoteTag: '', notes: [], source: 'none' }
  }
  const decision = decideUpdate(input.currentName, gh.tag, gh.assets)
  return { decision, remoteTag: gh.tag, notes: decision.kind === 'update' ? notesList(gh.notes) : [], source: 'github' }
}
