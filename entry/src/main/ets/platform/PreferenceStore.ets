import { preferences } from '@kit.ArkData'
import { Context } from '@kit.AbilityKit'

/**
 * 非敏感数据的持久化（设置 / 观看记录 / 账号摘要 / 一起看绑定）。
 * 敏感凭据（夸克 Cookie）不在这里 —— 走 AssetStoreKit 的系统加密存储。
 */
export class PreferenceStore {
  private readonly store: preferences.Preferences

  private constructor(store: preferences.Preferences) {
    this.store = store
  }

  static async open(context: Context, name: string): Promise<PreferenceStore> {
    const options: preferences.Options = { name: name }
    const store = await preferences.getPreferences(context, options)
    return new PreferenceStore(store)
  }

  getString(key: string, fallback: string): string {
    const v = this.store.getSync(key, fallback)
    return typeof v === 'string' ? v : fallback
  }

  getNumber(key: string, fallback: number): number {
    const v = this.store.getSync(key, fallback)
    return typeof v === 'number' ? v : fallback
  }

  getBool(key: string, fallback: boolean): boolean {
    const v = this.store.getSync(key, fallback)
    return typeof v === 'boolean' ? v : fallback
  }

  async putString(key: string, value: string): Promise<void> {
    await this.store.put(key, value)
    await this.store.flush()
  }

  async putNumber(key: string, value: number): Promise<void> {
    await this.store.put(key, value)
    await this.store.flush()
  }

  async putBool(key: string, value: boolean): Promise<void> {
    await this.store.put(key, value)
    await this.store.flush()
  }

  async remove(key: string): Promise<void> {
    await this.store.delete(key)
    await this.store.flush()
  }

  async clearAll(): Promise<void> {
    await this.store.clear()
    await this.store.flush()
  }
}
