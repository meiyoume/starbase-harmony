import { asset } from '@kit.AssetStoreKit'
import { BusinessError } from '@kit.BasicServicesKit'
import { util } from '@kit.ArkTS'
import { QuarkCredential } from 'starbase-core'

const CREDENTIAL_ALIAS = 'starbase_quark_cred_v1'
/** 关键资产已存在 */
const ERR_DUPLICATED = 24000003
/** 关键资产未找到 */
const ERR_NOT_FOUND = 24000002

/**
 * 把夸克凭据存进系统关键资产库：加密与密钥管理由系统完成，应用拿不到明文密钥。
 * 解密失败（换机恢复、密钥被清）一律按未登录处理，不抛给 UI。
 */
export class QuarkAssetStore {
  private static bytesOf(text: string): Uint8Array {
    return new util.TextEncoder().encodeInto(text)
  }

  private static textOf(bytes: Uint8Array): string {
    return new util.TextDecoder().decodeWithStream(bytes)
  }

  private static secretOf(cred: QuarkCredential): Uint8Array {
    return QuarkAssetStore.bytesOf(`${cred.cookie}\u0000${cred.userAgent}`)
  }

  private static aliasQuery(): asset.AssetMap {
    const query: asset.AssetMap = new Map()
    query.set(asset.Tag.ALIAS, QuarkAssetStore.bytesOf(CREDENTIAL_ALIAS))
    return query
  }

  private static isCode(e: Error, code: number): boolean {
    const be = e as BusinessError
    return be.code === code
  }

  /** 保存（已存在则覆盖） */
  async save(cred: QuarkCredential): Promise<void> {
    const attrs: asset.AssetMap = new Map()
    attrs.set(asset.Tag.SECRET, QuarkAssetStore.secretOf(cred))
    attrs.set(asset.Tag.ALIAS, QuarkAssetStore.bytesOf(CREDENTIAL_ALIAS))
    attrs.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED)
    attrs.set(asset.Tag.SYNC_TYPE, asset.SyncType.NEVER)
    try {
      await asset.add(attrs)
      return
    } catch (e) {
      const err = e as Error
      if (!QuarkAssetStore.isCode(err, ERR_DUPLICATED)) {
        throw err
      }
    }
    const update: asset.AssetMap = new Map()
    update.set(asset.Tag.SECRET, QuarkAssetStore.secretOf(cred))
    await asset.update(QuarkAssetStore.aliasQuery(), update)
  }

  async load(): Promise<QuarkCredential | null> {
    const query = QuarkAssetStore.aliasQuery()
    query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL)
    let found: asset.AssetMap[]
    try {
      found = await asset.query(query)
    } catch (e) {
      const err = e as Error
      if (QuarkAssetStore.isCode(err, ERR_NOT_FOUND)) {
        return null
      }
      throw err
    }
    if (found.length === 0) {
      return null
    }
    const secret = found[0].get(asset.Tag.SECRET)
    if (secret === undefined || !(secret instanceof Uint8Array)) {
      return null
    }
    const parts = QuarkAssetStore.textOf(secret).split('\u0000')
    if (parts.length !== 2 || parts[0].trim().length === 0) {
      return null
    }
    const cred: QuarkCredential = { cookie: parts[0], userAgent: parts[1] }
    return cred
  }

  async clear(): Promise<void> {
    try {
      await asset.remove(QuarkAssetStore.aliasQuery())
    } catch (e) {
      const err = e as Error
      // 本来就没有：清空也算成功
      if (!QuarkAssetStore.isCode(err, ERR_NOT_FOUND)) {
        throw err
      }
    }
  }
}
