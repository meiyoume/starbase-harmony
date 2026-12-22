// 从 openharmony/interface_sdk-js 下载 ArkUI 组件声明与工程用到的模块声明，供核对 API 是否真实存在
// 用法：node fetch-sdk-decls.mjs <输出目录>
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const outDir = process.argv[2]
if (!outDir) {
  console.log('usage: node fetch-sdk-decls.mjs <outDir>')
  process.exit(1)
}
mkdirSync(outDir, { recursive: true })

// ArkUI 组件与通用属性声明
const COMPONENTS = [
  'common', 'common_ts_ets_api', 'enums', 'units', 'text_common', 'text', 'text_input', 'text_area',
  'column', 'row', 'stack', 'blank', 'list', 'list_item', 'grid', 'gridItem', 'scroll', 'swiper',
  'image', 'image_common', 'loading_progress', 'xcomponent', 'repeat', 'for_each', 'lazy_for_each',
  'button', 'toggle', 'progress', 'divider', 'refresh', 'symbolglyph', 'web', 'shape', 'gesture', 'tabs', 'tab_content',
  'navigation', 'nav_destination', 'custom_dialog_controller', 'action_sheet', 'alert_dialog',
]
// 工程实际 import 的模块声明（Kit 的 .d.ts 只是转发入口，真正的签名在这些文件里）
const MODULES = [
  '@ohos.net.http', '@ohos.net.webSocket', '@ohos.data.preferences', '@ohos.app.ability.UIAbility',
  '@ohos.app.ability.common', '@ohos.arkui.UIContext', '@ohos.arkui.node', '@ohos.arkui.StateManagement',
  '@ohos.window', '@ohos.display', '@ohos.pasteboard', '@ohos.hilog', '@ohos.util', '@ohos.security.asset',
  '@ohos.web.webview', '@ohos.multimedia.media', '@ohos.app.ability.EnvironmentCallback',
  '@ohos.app.ability.Configuration', '@ohos.app.ability.ConfigurationConstant',
]

const PROXY = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || 'http://127.0.0.1:7897'
// OpenHarmony 主仓在 Gitee（国内直连）；GitHub Raw 作为备用
const SOURCES = [
  { base: 'https://gitee.com/openharmony/interface_sdk-js/raw/master/api/', proxy: '' },
  { base: 'https://raw.githubusercontent.com/openharmony/interface_sdk-js/master/api/', proxy: PROXY },
]

let ok = 0
const failed = []
async function get(path, name) {
  for (const src of SOURCES) {
    const res = await fetch(src.base + path, { proxy: src.proxy, signal: AbortSignal.timeout(120000) }).catch(() => null)
    const body = res === null ? '' : await res.text()
    if (res !== null && res.ok && body.length > 200) {
      writeFileSync(join(outDir, name + '.d.ts'), body)
      ok += 1
      return
    }
  }
  failed.push(name)
}
for (const name of COMPONENTS) {
  await get(`@internal/component/ets/${name}.d.ts`, name)
}
for (const name of MODULES) {
  await get(`${name}.d.ts`, name)
}
console.log(`downloaded ${ok}/${COMPONENTS.length + MODULES.length}`)
if (failed.length > 0) {
  console.log('failed: ' + failed.join(', '))
  process.exit(1)
}
