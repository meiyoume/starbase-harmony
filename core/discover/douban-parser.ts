/**
 * 豆瓣发现接口的解析层（对齐安卓 DoubanParser.kt）。
 * 接口字段类型不稳定（数字/字符串都出现过），统一宽容解析；脏数据跳过而不是抛异常。
 */
import { arrOf, objOf, strOf } from '../quark/models'

export interface DoubanItem {
  id: string
  title: string
  /** 豆瓣评分（0 = 暂无评分，界面据此不画角标） */
  score: number
  votes: number
  year: string
  region: string
  genres: string[]
  poster: string
  url: string
}

export interface DoubanCategory {
  id: string
  label: string
}

/** 每个分类拉 18 条：3 列网格正好 6 行 */
export const DOUBAN_PAGE_LIMIT = 18
export const DOUBAN_REFERER = 'https://movie.douban.com/'

/** 8 个公开分类；「口碑大片」走 chart/top_list（真按评分排序） */
export const DOUBAN_CATEGORIES: ReadonlyArray<DoubanCategory> = [
  { id: 'acclaim', label: '口碑大片' },
  { id: 'movie', label: '热门电影' },
  { id: 'tv', label: '热门剧集' },
  { id: 'anime', label: '高分动漫' },
  { id: 'show', label: '热门综艺' },
  { id: 'new_movie', label: '院线新片' },
  { id: 'us_tv', label: '口碑美剧' },
  { id: 'jp_kr', label: '日韩精选' },
]

/** 分类 → 接口地址（与母本逐字一致；未知分类返回空串） */
export function doubanUrlOf(categoryId: string, start: number = 0): string {
  const offset = Math.max(0, Math.trunc(start))
  const n = String(DOUBAN_PAGE_LIMIT)
  switch (categoryId) {
    case 'acclaim':
    case 'top':
      return `https://movie.douban.com/j/chart/top_list?type=11&interval_id=100:90&action=&start=${offset}&limit=${n}`
    case 'movie':
      return `https://movie.douban.com/j/search_subjects?type=movie&tag=%E7%83%AD%E9%97%A8&page_limit=${n}&page_start=${offset}`
    case 'tv':
      return `https://movie.douban.com/j/search_subjects?type=tv&tag=%E7%83%AD%E9%97%A8&page_limit=${n}&page_start=${offset}`
    case 'anime':
      return `https://movie.douban.com/j/search_subjects?type=movie&tag=%E5%8A%A8%E7%94%BB&page_limit=${n}&page_start=${offset}`
    case 'show':
      return `https://movie.douban.com/j/search_subjects?type=tv&tag=%E7%BB%BC%E8%89%BA&page_limit=${n}&page_start=${offset}`
    case 'new_movie':
      return `https://movie.douban.com/j/search_subjects?type=movie&tag=%E6%9C%80%E6%96%B0&page_limit=${n}&page_start=${offset}`
    case 'us_tv':
      return `https://movie.douban.com/j/search_subjects?type=tv&tag=%E7%BE%8E%E5%89%A7&page_limit=${n}&page_start=${offset}`
    case 'jp_kr':
      return `https://movie.douban.com/j/search_subjects?type=tv&tag=%E9%9F%A9%E5%89%A7&page_limit=${n}&page_start=${offset}`
    default:
      return ''
  }
}

/** 从任意候选文本里抠出 4 位年份 */
export function doubanYearOf(candidates: ReadonlyArray<string>): string {
  for (const c of candidates) {
    const m = /(?:19|20)\d{2}/.exec(c)
    if (m !== null) {
      return m[0]
    }
  }
  return ''
}

/** 评分角标文案；0 分返回 null（界面不画角标） */
export function doubanScoreBadge(score: number): string | null {
  if (!(score > 0)) {
    return null
  }
  return score.toFixed(1)
}

/** 图片请求该带哪个 Referer：只有豆瓣图床需要 */
export function doubanRefererFor(host: string): string | null {
  return host.toLowerCase().endsWith('doubanio.com') ? DOUBAN_REFERER : null
}

/** 「口碑大片」过滤零评分条目（其它分类的新番本来就没评分，不一刀切） */
export function doubanFilterForHome(categoryId: string, items: ReadonlyArray<DoubanItem>): DoubanItem[] {
  if (categoryId !== 'acclaim' && categoryId !== 'top') {
    return items.slice()
  }
  return items.filter((it) => it.score > 0)
}

/** 豆瓣字段类型不稳定，数字/字符串都按数字取；取不到给 0 */
function numOf(o: Record<string, unknown>, key: string): number {
  const v = o[key]
  if (typeof v === 'number') {
    return Number.isFinite(v) ? v : 0
  }
  if (typeof v === 'string') {
    const n = Number(v.trim())
    return Number.isFinite(n) ? n : 0
  }
  return 0
}

function strArrOf(o: Record<string, unknown>, key: string): string[] {
  const out: string[] = []
  for (const v of arrOf(o[key])) {
    if (typeof v === 'string' && v.trim().length > 0) {
      out.push(v)
    }
  }
  return out
}

function collect(root: unknown, map: (o: Record<string, unknown>) => DoubanItem | null): DoubanItem[] {
  const out: DoubanItem[] = []
  const seen = new Set<string>()
  for (const raw of arrOf(root)) {
    const o = objOf(raw)
    if (o === null) {
      continue
    }
    const item = map(o)
    if (item === null || seen.has(item.id)) {
      continue
    }
    seen.add(item.id)
    out.push(item)
  }
  return out
}

/** `search_subjects`：`{"subjects":[{id,title,rate,url,cover,episodes_info,...}]}` */
export function parseDoubanSubjects(root: unknown): DoubanItem[] {
  const o = objOf(root)
  if (o === null) {
    return []
  }
  return collect(o['subjects'], (it) => {
    const id = strOf(it['id'])
    const title = strOf(it['title']).trim()
    if (id.length === 0 || title.length === 0) {
      return null
    }
    const poster = strOf(it['cover'])
    return {
      id,
      title,
      score: numOf(it, 'rate'),
      votes: 0,
      year: doubanYearOf([strOf(it['episodes_info']), title]),
      region: '',
      genres: [],
      poster,
      url: strOf(it['url']).length > 0 ? strOf(it['url']) : `https://movie.douban.com/subject/${id}/`,
    }
  })
}

/** `chart/top_list`：根是数组，字段最全（`cover_url` / `score` / `vote_count` / `release_date` / `regions` / `types`） */
export function parseDoubanChart(root: unknown): DoubanItem[] {
  return collect(root, (it) => {
    const id = strOf(it['id'])
    const title = strOf(it['title']).trim()
    if (id.length === 0 || title.length === 0) {
      return null
    }
    return {
      id,
      title,
      score: numOf(it, 'score'),
      votes: Math.trunc(numOf(it, 'vote_count')),
      year: doubanYearOf([strOf(it['release_date'])]),
      region: strArrOf(it, 'regions').join(' / '),
      genres: strArrOf(it, 'types'),
      poster: strOf(it['cover_url']),
      url: strOf(it['url']).length > 0 ? strOf(it['url']) : `https://movie.douban.com/subject/${id}/`,
    }
  })
}

/** 宽容 JSON 解析：风控时豆瓣会回 HTML 或空串，一律变成 null */
export function parseDoubanJson(raw: string): unknown {
  const t = raw.trim()
  if (t.length === 0) {
    return null
  }
  try {
    return JSON.parse(t) as unknown
  } catch {
    return null
  }
}

/** 按分类选择解析器：`acclaim` / `top` 走榜单，其余走 search_subjects */
export function parseDouban(categoryId: string, raw: string): DoubanItem[] {
  const root = parseDoubanJson(raw)
  return categoryId === 'acclaim' || categoryId === 'top' ? parseDoubanChart(root) : parseDoubanSubjects(root)
}

/** 磁盘缓存条目（与安卓版磁盘 JSON 格式一致：`{at, items}`） */
export interface DoubanCacheEntry {
  at: number
  items: DoubanItem[]
}

export function serializeDoubanCache(e: DoubanCacheEntry): string {
  return JSON.stringify({ at: e.at, items: e.items })
}

export function parseDoubanCache(raw: string): DoubanCacheEntry | null {
  const o = objOf(parseDoubanJson(raw))
  if (o === null) {
    return null
  }
  const items: DoubanItem[] = []
  for (const rawItem of arrOf(o['items'])) {
    const it = objOf(rawItem)
    if (it === null) {
      continue
    }
    const id = strOf(it['id'])
    if (id.length === 0) {
      continue
    }
    items.push({
      id,
      title: strOf(it['title']),
      score: numOf(it, 'score'),
      votes: Math.trunc(numOf(it, 'votes')),
      year: strOf(it['year']),
      region: strOf(it['region']),
      genres: strArrOf(it, 'genres'),
      poster: strOf(it['poster']),
      url: strOf(it['url']),
    })
  }
  return items.length > 0 ? { at: numOf(o, 'at'), items } : null
}
