/**
 * 清晰度轨道"当前项"的唯一判定与转码档位映射（对齐安卓 TrackSelection.kt）。
 * 轨道列表为 (名称, 是否原画) 的混排；"当前轨"是一个唯一下标，不是布尔量。
 */
export interface TrackRef {
  readonly name: string
  readonly isOriginal: boolean
}

/** 返回唯一"当前轨"下标；无法确定返回 -1 */
export function currentTrackIndex(tracks: readonly TrackRef[], currentName: string, onOriginal: boolean): number {
  if (tracks.length === 0) {
    return -1
  }
  const name = currentName.trim()
  if (name.length > 0) {
    const exact = tracks.findIndex((t) => t.name === name && t.isOriginal === onOriginal)
    if (exact >= 0) {
      return exact
    }
    const byName = tracks.findIndex((t) => t.name === name)
    if (byName >= 0) {
      return byName
    }
  }
  return tracks.findIndex((t) => t.isOriginal === onOriginal)
}

export function isCurrentTrack(
  index: number,
  tracks: readonly TrackRef[],
  currentName: string,
  onOriginal: boolean,
): boolean {
  return index >= 0 && index === currentTrackIndex(tracks, currentName, onOriginal)
}

/** 转码轨的 (列表下标, 转码档位, 名称)；原画轨不计入档位 */
export function transcodeRows(tracks: readonly TrackRef[]): Array<{ listIndex: number; tier: number; name: string }> {
  const out: Array<{ listIndex: number; tier: number; name: string }> = []
  let n = 0
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i]
    if (!t.isOriginal) {
      out.push({ listIndex: i, tier: n, name: t.name })
      n++
    }
  }
  return out
}

/** 把请求的转码档位钳进 [0, count-1]；没有转码轨时返回 -1 */
export function transcodeIndexFor(requested: number, trackCount: number): number {
  if (trackCount <= 0) {
    return -1
  }
  return requested < 0 ? 0 : requested > trackCount - 1 ? trackCount - 1 : requested
}
