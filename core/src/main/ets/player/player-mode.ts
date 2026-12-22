/**
 * 播放页竖屏小窗 ↔ 横屏全屏 的纯状态机（对齐安卓 PlayerModeLogic.kt）。
 * 返回分层：锁定 → 同步面板 → 选集/抽屉面板 → 退全屏 → 退出播放器。
 */
export enum BackAction {
  IGNORE = 'ignore',
  CLOSE_SYNC_PANEL = 'close_sync_panel',
  CLOSE_PANEL = 'close_panel',
  EXIT_FULLSCREEN = 'exit_fullscreen',
  EXIT_PLAYER = 'exit_player',
}

export function initialFullscreen(): boolean {
  return false
}

export function afterFullscreenClick(): boolean {
  return true
}

export function afterExitFullscreen(): boolean {
  return false
}

export function onPlayerBack(
  isFullscreen: boolean,
  locked: boolean,
  panelOpen: boolean,
  syncPanelOpen: boolean,
): BackAction {
  if (locked) {
    return BackAction.IGNORE
  }
  if (syncPanelOpen) {
    return BackAction.CLOSE_SYNC_PANEL
  }
  if (panelOpen) {
    return BackAction.CLOSE_PANEL
  }
  if (isFullscreen) {
    return BackAction.EXIT_FULLSCREEN
  }
  return BackAction.EXIT_PLAYER
}

/**
 * 全屏态由壳层持有：横持平板进播放页不强锁竖屏；远端切集不翻回竖屏。
 * 返回"此刻应当处于全屏吗"。
 */
export function shouldHoldFullscreen(deviceLandscape: boolean, userFullscreen: boolean): boolean {
  return userFullscreen || deviceLandscape
}
