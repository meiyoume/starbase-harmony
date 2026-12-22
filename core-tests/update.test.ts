import { describe, it, expect } from 'vitest'
import {
  HARMONY_CNB_REPO_URL, HARMONY_CNB_RELEASES_PAGE, HARMONY_GITHUB_UPDATE_API, cnbAssetUrl, isTrustedAssetUrl, cnbFromGithub, mirrorUrls,
  compareVersion, shouldUpdate, pickAsset, decideUpdate, parseCnbReleasesPage, parseGithubRelease, cleanInline, notesList, checkUpdate, expectedSha256,
} from '../core/src/main/ets/update/update-policy'

function AssetInfoOf(name: string, url: string, digest = ''): { name: string; url: string; size: number; digest: string } {
  return { name, url, size: 0, digest }
}

const cnb = (tag: string, name: string): string => cnbAssetUrl(tag, name)

describe('trusted asset urls', () => {
  it('only accepts release download paths under the two trusted repos', () => {
    expect(isTrustedAssetUrl(cnb('v1.0.0', 'starbase-1.0.0.hap'))).toBe(true)
    expect(isTrustedAssetUrl('https://github.com/meiyoume/starbase-harmony/releases/download/v1.0.0/starbase-1.0.0.hap')).toBe(true)
    // 非资产路径（issues / 发布页本身）不放行
    expect(isTrustedAssetUrl(`${HARMONY_CNB_REPO_URL}/-/issues`)).toBe(false)
    expect(isTrustedAssetUrl('https://github.com/meiyoume/starbase-harmony/issues/1')).toBe(false)
    expect(isTrustedAssetUrl(`${HARMONY_CNB_REPO_URL}/-/releases`)).toBe(false)
    // 别人的仓库、外观相似的域名
    expect(isTrustedAssetUrl('https://cnb.cool/evil/starbase-harmony/-/releases/download/v1/starbase.hap')).toBe(false)
    expect(isTrustedAssetUrl('https://github.com.evil.com/meiyoume/starbase-harmony/releases/download/v1/a.hap')).toBe(false)
    expect(isTrustedAssetUrl('http://github.com/meiyoume/starbase-harmony/releases/download/v1/a.hap')).toBe(false)
    expect(isTrustedAssetUrl('')).toBe(false)
  })

  it('rewrites github asset urls to the cnb direct link', () => {
    expect(cnbFromGithub('https://github.com/meiyoume/starbase-harmony/releases/download/v1.2.3/starbase-1.2.3.hap')).toBe(cnb('v1.2.3', 'starbase-1.2.3.hap'))
    expect(cnbFromGithub('https://github.com/meiyoume/starbase-harmony/releases/download/v1.2.3/starbase-1.2.3.hap?download=1')).toBe(cnb('v1.2.3', 'starbase-1.2.3.hap'))
    // 已经是 CNB 地址原样返回
    expect(cnbFromGithub(cnb('v1.0.0', 'a.hap'))).toBe(cnb('v1.0.0', 'a.hap'))
    expect(cnbFromGithub('https://github.com/meiyoume/other/releases/download/v1/a.hap')).toBe('')
    expect(cnbFromGithub('https://github.com/meiyoume/starbase-harmony/issues/1')).toBe('')
    expect(cnbFromGithub('')).toBe('')
  })

  it('lists download mirrors with cnb first and the original url last', () => {
    const gh = 'https://github.com/meiyoume/starbase-harmony/releases/download/v1.0.0/starbase-1.0.0.hap'
    const urls = mirrorUrls(gh)
    expect(urls[0]).toBe(cnb('v1.0.0', 'starbase-1.0.0.hap'))
    expect(urls[urls.length - 1]).toBe(gh)
    expect(urls.some((u) => u.startsWith('https://gh-proxy.com/'))).toBe(true)
    expect(mirrorUrls(cnb('v1.0.0', 'a.hap'))).toEqual([cnb('v1.0.0', 'a.hap'), cnb('v1.0.0', 'a.hap')])
  })

  it('extracts a valid sha256 from a digest field', () => {
    const h = 'a'.repeat(64)
    expect(expectedSha256(`sha256:${h}`)).toBe(h)
    expect(expectedSha256(`SHA256:${h.toUpperCase()}`)).toBe(h)
    expect(expectedSha256('sha512:abc')).toBe('')
    expect(expectedSha256('sha256:short')).toBe('')
    expect(expectedSha256('')).toBe('')
  })
})

describe('version comparison and asset selection', () => {
  it('compares numeric parts only', () => {
    expect(compareVersion('1.6.7', '1.6.6')).toBe(1)
    expect(compareVersion('1.6.6', '1.6.7')).toBe(-1)
    expect(compareVersion('v2.0.0', '2.0.0')).toBe(0)
    expect(compareVersion('2.0.0-alpha.1', '2.0.0')).toBe(0)
    expect(compareVersion('1.10.0', '1.9.9')).toBe(1)
    expect(compareVersion('1.2', '1.2.0')).toBe(0)
    expect(compareVersion('1.2.1', '1.2')).toBe(1)
    expect(compareVersion('', '1.0.0')).toBe(-1)
    expect(shouldUpdate('1.0.0', 'v1.0.1')).toBe(true)
    expect(shouldUpdate('1.0.1', 'v1.0.0')).toBe(false)
    expect(shouldUpdate('1.0.0', 'v1.0.0')).toBe(false)
  })

  it('prefers the exact versioned package, then any starbase-*.hap', () => {
    const a1 = AssetInfoOf('starbase-1.0.1.hap', cnb('v1.0.1', 'starbase-1.0.1.hap'))
    const a2 = AssetInfoOf('starbase-1.0.0.hap', cnb('v1.0.0', 'starbase-1.0.0.hap'))
    const other = AssetInfoOf('other-1.0.1.hap', cnb('v1.0.1', 'other-1.0.1.hap'))
    const untrusted = AssetInfoOf('starbase-1.0.1.hap', 'https://evil.example.com/starbase-1.0.1.hap')
    const apk = AssetInfoOf('starbase-1.0.1.apk', cnb('v1.0.1', 'starbase-1.0.1.apk'))
    expect(pickAsset([a2, a1, other], '1.0.1')).toBe(a1)
    // 没有精确命中时退回任意 starbase-*.hap；别的包名一律不选
    expect(pickAsset([a2, other], '1.0.1')).toBe(a2)
    expect(pickAsset([other], '1.0.1')).toBeNull()
    expect(pickAsset([a2, other], '1.0.0')).toBe(a2)
    expect(pickAsset([a2, other], '1.0.2')).toBe(a2)
    expect(pickAsset([untrusted], '1.0.1')).toBeNull()
    expect(pickAsset([apk], '1.0.1')).toBeNull()
    expect(pickAsset([], '1.0.1')).toBeNull()
  })

  it('decides by version first so an old release never prompts a downgrade', () => {
    const old = AssetInfoOf('starbase-0.9.0.hap', cnb('v0.9.0', 'starbase-0.9.0.hap'))
    expect(decideUpdate('1.0.0', 'v0.9.0', [old])).toEqual({ kind: 'up_to_date' })
    expect(decideUpdate('1.0.0', 'v1.0.0', [old])).toEqual({ kind: 'up_to_date' })
    expect(decideUpdate('1.0.0', '', [old])).toEqual({ kind: 'up_to_date' })
    // 版本更高且 release 里有 starbase- 包（即便是旧文件名）→ 可更新；只有无关包 → no_asset
    expect(decideUpdate('1.0.0', 'v1.1.0', [old])).toEqual({ kind: 'update', asset: old })
    const unrelated = AssetInfoOf('tool-1.1.0.hap', cnb('v1.1.0', 'tool-1.1.0.hap'))
    expect(decideUpdate('1.0.0', 'v1.1.0', [unrelated])).toEqual({ kind: 'no_asset' })
    expect(decideUpdate('1.0.0', 'v1.1.0', [])).toEqual({ kind: 'no_asset' })
    const fresh = AssetInfoOf('starbase-1.1.0.hap', cnb('v1.1.0', 'starbase-1.1.0.hap'))
    expect(decideUpdate('1.0.0', 'v1.1.0', [old, fresh])).toEqual({ kind: 'update', asset: fresh })
  })
})

describe('release sources', () => {
  const page = (tags: string[], extra = ''): string =>
    tags.map((t) => `<a href="/meiyoume/starbase-harmony/-/releases/tag/${t}">${t}</a>`).join('') + extra

  it('parses the cnb releases page and picks the highest semantic tag', () => {
    const html = page(['v1.0.1', 'v1.10.0', 'v1.9.0'], 'starbase-1.10.0.hap')
    expect(parseCnbReleasesPage(html)).toEqual({
      tag: 'v1.10.0', versionName: '1.10.0', assetName: 'starbase-1.10.0.hap', assetUrl: cnb('v1.10.0', 'starbase-1.10.0.hap'),
    })
    // 同一个 tag 出现多次不影响
    expect(parseCnbReleasesPage(page(['v1.0.0', 'v1.0.0'], 'starbase-1.0.0.hap'))?.tag).toBe('v1.0.0')
  })

  it('returns null when the page has no usable tag or no matching package', () => {
    expect(parseCnbReleasesPage('')).toBeNull()
    expect(parseCnbReleasesPage('<html>nothing</html>')).toBeNull()
    expect(parseCnbReleasesPage(page(['nightly', 'latest'], 'x'))).toBeNull()
    // 最新 tag 没有对应安装包 → 不提示
    expect(parseCnbReleasesPage(page(['v1.2.0', 'v1.1.0'], 'starbase-1.1.0.hap'))).toBeNull()
    expect(parseCnbReleasesPage(page(['v1.2.0'], 'starbase-1.2.0.hap.sha256'))?.assetName).toBe('starbase-1.2.0.hap')
  })

  it('parses the github latest release json', () => {
    const gh = parseGithubRelease({
      tag_name: 'v1.2.0', body: '- 新增\n', assets: [
        { name: 'starbase-1.2.0.hap', browser_download_url: 'https://github.com/meiyoume/starbase-harmony/releases/download/v1.2.0/starbase-1.2.0.hap', size: 1, digest: `sha256:${'a'.repeat(64)}` },
        { name: 'notes.txt', browser_download_url: 'https://github.com/meiyoume/starbase-harmony/releases/download/v1.2.0/notes.txt' },
        'junk',
      ],
    })
    expect(gh?.tag).toBe('v1.2.0')
    expect(gh?.assets).toHaveLength(2)
    expect(gh?.assets[0]).toEqual({ name: 'starbase-1.2.0.hap', url: 'https://github.com/meiyoume/starbase-harmony/releases/download/v1.2.0/starbase-1.2.0.hap', size: 1, digest: `sha256:${'a'.repeat(64)}` })
    expect(gh?.assets[1]).toEqual({ name: 'notes.txt', url: 'https://github.com/meiyoume/starbase-harmony/releases/download/v1.2.0/notes.txt', size: 0, digest: '' })
    expect(gh?.notes).toBe('- 新增\n')
    expect(parseGithubRelease({})).toBeNull()
    expect(parseGithubRelease(null)).toBeNull()
    expect(parseGithubRelease('x')).toBeNull()
    expect(parseGithubRelease([1])).toBeNull()
  })
})

describe('release notes cleanup', () => {
  it('strips inline markdown', () => {
    expect(cleanInline('[下载](https://x) **粗体** `代码` __下划线__  a   b')).toBe('下载 粗体 代码 下划线 a b')
  })

  it('keeps bullets, drops technical sections and caps the list', () => {
    const notes = [
      '# 更新内容',
      '- 新增一起看',
      '* 修复 **播放** 卡顿',
      '普通段落不收',
      '• 第 3 条',
      '',
      '## 校验信息',
      '- SHA256: abc',
      '- 不该出现',
    ].join('\n')
    expect(notesList(notes)).toEqual(['新增一起看', '修复 播放 卡顿', '第 3 条'])
    const many = Array.from({ length: 10 }, (_, i) => `- 第 ${i} 条`).join('\n')
    expect(notesList(many)).toHaveLength(6)
    const long = `- ${'很'.repeat(120)}`
    expect(notesList(long)[0]).toHaveLength(90)
    expect(notesList(long)[0].endsWith('…')).toBe(true)
    expect(notesList('')).toEqual([])
  })

  it('does not cut the notes when a bullet merely mentions a stop word', () => {
    expect(notesList(['- 修复安装包下载失败的问题', '- 第二条'].join('\n'))).toEqual(['修复安装包下载失败的问题', '第二条'])
    expect(notesList(['安装包说明', '- 不收'].join('\n'))).toEqual([])
  })
})

describe('full update check (cnb first)', () => {
  const pageHtml = (tag: string): string => `<a href="/meiyoume/starbase-harmony/-/releases/tag/${tag}">${tag}</a> starbase-${tag.replace('v', '')}.hap`

  it('uses the cnb page when it has a newer package', () => {
    const r = checkUpdate({ currentName: '1.0.0', cnbHtml: pageHtml('v1.0.1'), githubJson: { tag_name: 'v9.9.9', assets: [] } })
    expect(r.source).toBe('cnb')
    expect(r.remoteTag).toBe('v1.0.1')
    expect(r.decision).toEqual({ kind: 'update', asset: { name: 'starbase-1.0.1.hap', url: cnb('v1.0.1', 'starbase-1.0.1.hap'), size: 0, digest: '' } })
  })

  it('falls back to github when the cnb page has nothing usable', () => {
    const r = checkUpdate({
      currentName: '1.0.0', cnbHtml: '<html>empty</html>',
      githubJson: { tag_name: 'v1.0.1', body: '- 修复崩溃', assets: [{ name: 'starbase-1.0.1.hap', browser_download_url: 'https://github.com/meiyoume/starbase-harmony/releases/download/v1.0.1/starbase-1.0.1.hap' }] },
    })
    expect(r.source).toBe('github')
    expect(r.remoteTag).toBe('v1.0.1')
    expect(r.decision.kind).toBe('update')
    expect(r.notes).toEqual(['修复崩溃'])
    if (r.decision.kind === 'update') {
      expect(mirrorUrls(r.decision.asset.url)[0]).toBe(cnb('v1.0.1', 'starbase-1.0.1.hap'))
    }
  })

  it('reports up to date when both sources are unavailable', () => {
    const r = checkUpdate({ currentName: '1.0.0', cnbHtml: '', githubJson: null })
    expect(r).toEqual({ decision: { kind: 'up_to_date' }, remoteTag: '', notes: [], source: 'none' })
  })

  it('exposes the cnb-first endpoints', () => {
    expect(HARMONY_CNB_RELEASES_PAGE).toBe('https://cnb.cool/meiyoume/starbase-harmony/-/releases')
    expect(HARMONY_GITHUB_UPDATE_API).toBe('https://api.github.com/repos/meiyoume/starbase-harmony/releases/latest')
  })
})
