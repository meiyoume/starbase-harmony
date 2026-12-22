import { AppStorageV2 } from '@kit.ArkUI'
import { PreferenceStore } from '../platform/PreferenceStore'

const KEY_FAVORITES = 'favorites_v1'

export type FavoriteKind = 'vod' | 'live'

/** 我的收藏里的一条：影视资源（夸克分享）或电视频道 */
export interface FavoriteItem {
  readonly id: string
  readonly kind: FavoriteKind
  readonly title: string
  readonly subtitle: string
  readonly poster: string
  /** 影视：分享链接；电视：频道线路地址（首线） */
  readonly url: string
  /** 影视提取码；电视为空 */
  readonly password: string
  /** 电视：频道分组；影视：来源名 */
  readonly extra: string
  /** 电视：频道 id（live_channel.id）；影视：shareId */
  readonly refId: string
  readonly savedAt: number
}

export function vodFavoriteId(shareId: string): string {
  return `vod:${shareId}`
}

export function liveFavoriteId(channelId: string): string {
  return `live:${channelId}`
}

function parseFavorites(raw: string): FavoriteItem[] {
  const out: FavoriteItem[] = []
  if (raw.trim().length === 0) {
    return out
  }
  try {
    const parsed = JSON.parse(raw) as Object
    if (!Array.isArray(parsed)) {
      return out
    }
    const arr = parsed as Object[]
    for (const rawItem of arr) {
      if (rawItem === null || typeof rawItem !== 'object') {
        continue
      }
      const o = rawItem as Record<string, Object>
      const id = typeof o['id'] === 'string' ? o['id'] as string : ''
      if (id.length === 0) {
        continue
      }
      const kindVal = typeof o['kind'] === 'string' ? o['kind'] as string : 'vod'
      const kind: FavoriteKind = kindVal === 'live' ? 'live' : 'vod'
      const item: FavoriteItem = {
        id: id,
        kind: kind,
        title: typeof o['title'] === 'string' ? o['title'] as string : '',
        subtitle: typeof o['subtitle'] === 'string' ? o['subtitle'] as string : '',
        poster: typeof o['poster'] === 'string' ? o['poster'] as string : '',
        url: typeof o['url'] === 'string' ? o['url'] as string : '',
        password: typeof o['password'] === 'string' ? o['password'] as string : '',
        extra: typeof o['extra'] === 'string' ? o['extra'] as string : '',
        refId: typeof o['refId'] === 'string' ? o['refId'] as string : '',
        savedAt: typeof o['savedAt'] === 'number' ? o['savedAt'] as number : 0,
      }
      out.push(item)
    }
  } catch (e) {
    return []
  }
  return out
}

/**
 * 我的收藏（影视资源 / 电视频道双分段，持久化到偏好存储）。
 * 冷启动只读本地，不联网。
 */
@ObservedV2
export class FavoritesStore {
  @Trace items: FavoriteItem[] = []

  private prefs: PreferenceStore | null = null

  async init(prefs: PreferenceStore): Promise<void> {
    this.prefs = prefs
    this.items = parseFavorites(prefs.getString(KEY_FAVORITES, '[]'))
  }

  find(id: string): FavoriteItem | null {
    for (const it of this.items) {
      if (it.id === id) {
        return it
      }
    }
    return null
  }

  isFavorite(id: string): boolean {
    return this.find(id) !== null
  }

  itemsOf(kind: FavoriteKind): FavoriteItem[] {
    const out: FavoriteItem[] = []
    for (const it of this.items) {
      if (it.kind === kind) {
        out.push(it)
      }
    }
    return out
  }

  /** 收藏或取消收藏，返回操作后是否处于已收藏态 */
  async toggle(item: FavoriteItem): Promise<boolean> {
    if (this.isFavorite(item.id)) {
      await this.remove(item.id)
      return false
    }
    const next: FavoriteItem[] = [item]
    for (const it of this.items) {
      next.push(it)
    }
    this.items = next
    await this.persist()
    return true
  }

  async remove(id: string): Promise<void> {
    this.items = this.items.filter((it) => it.id !== id)
    await this.persist()
  }

  async clearKind(kind: FavoriteKind): Promise<void> {
    this.items = this.items.filter((it) => it.kind !== kind)
    await this.persist()
  }

  private async persist(): Promise<void> {
    const p = this.prefs
    if (p !== null) {
      await p.putString(KEY_FAVORITES, JSON.stringify(this.items))
    }
  }
}

/** 取全局收藏（唯一真相来源；AppStorageV2.connect 幂等） */
export function appFavorites(): FavoritesStore {
  const v: FavoritesStore | undefined = AppStorageV2.connect(FavoritesStore, 'favorites', () => new FavoritesStore())
  return v === undefined ? new FavoritesStore() : v
}
