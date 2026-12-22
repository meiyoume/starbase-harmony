import { AbilityConstant, Configuration, ConfigurationConstant, EnvironmentCallback } from '@kit.AbilityKit'
import { resourceManager } from '@kit.LocalizationKit'
import { AppStorageV2, window } from '@kit.ArkUI'
import { AA_NORMAL, ratioOf, resolveDark, tokensFor, type ThemeMode, type ThemeTokens } from 'starbase-core'
import { setSystemBarLight } from '../platform/SystemBridge'

/**
 * 主题状态：跟随系统深浅色，向全应用暴露语义色板。
 * 页面只允许用这里取到的语义色，不出现任何写死的颜色值。
 * dark / tokens 带 @Trace，切换主题时所有引用它们的组件自动重绘。
 */
@ObservedV2
export class ThemeStore {
  @Trace dark: boolean = true
  @Trace tokens: ThemeTokens = tokensFor(true)

  private mainWindow: window.Window | null = null
  private mode: ThemeMode = 'system'
  private systemDark: boolean = true

  /** 应用启动时调用一次：读取系统当前深浅色并注册监听 */
  init(context: Context, mainWindow: window.Window | null): void {
    this.mainWindow = mainWindow
    const dark = context.resourceManager.getConfigurationSync().colorMode === resourceManager.ColorMode.DARK
    this.systemDark = dark
    this.apply(resolveDark(this.mode, dark))
    const callback: EnvironmentCallback = {
      onConfigurationUpdated: (config: Configuration): void => {
        const mode = config.colorMode
        if (mode === undefined) {
          return
        }
        this.systemDark = mode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK
        this.apply(resolveDark(this.mode, this.systemDark))
      },
      onMemoryLevel: (level: AbilityConstant.MemoryLevel): void => {
        void level
      },
    }
    context.getApplicationContext().on('environment', callback)
  }

  /** 设置页切换主题模式：system / light / dark */
  setMode(mode: string): void {
    const m: ThemeMode = mode === 'light' || mode === 'dark' ? mode : 'system'
    this.mode = m
    this.apply(resolveDark(m, this.systemDark))
  }

  private apply(dark: boolean): void {
    this.dark = dark
    this.tokens = tokensFor(dark)
    const w = this.mainWindow
    if (w !== null) {
      setSystemBarLight(w, !dark)
    }
  }

  /** 文字颜色在背景上是否达到正文对比度（自检用） */
  contrastOk(textColor: string, surfaceColor: string): boolean {
    return ratioOf(textColor, surfaceColor) >= AA_NORMAL
  }
}

/** 应用级主题键 */
const THEME_STORAGE_KEY = 'theme'

/**
 * 取全局主题（唯一真相来源）。
 * AppStorageV2.connect 对同一类型 + 同一键是幂等的：任何组件、任何时机调用都拿到同一个实例。
 * 在 @ComponentV2 里用 @Local 持有返回值，切换深浅色时该组件自动重绘。
 */
export function appTheme(): ThemeStore {
  const v: ThemeStore | undefined = AppStorageV2.connect(ThemeStore, THEME_STORAGE_KEY, () => new ThemeStore())
  return v === undefined ? new ThemeStore() : v
}
