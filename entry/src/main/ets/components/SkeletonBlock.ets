import { AppStorageV2 } from '@kit.ArkUI'
import { ThemeStore, appTheme } from '../store/ThemeStore'
import { setIntervalHandle, clearIntervalHandle } from '../platform/PlatformTimer'

/**
 * 骨架屏共用的呼吸状态：全屏所有骨架块读同一个值，一次状态变化带动全部重绘。
 * 不给每个骨架块各起一个定时器 —— 那会让一屏十几个块各自触发重绘，违反"高频状态隔离"红线。
 */
@ObservedV2
export class SkeletonPulse {
  /** 在 1 与 0.45 之间往返 */
  @Trace dim: boolean = false

  private timer: number = -1

  /** 由骨架屏宿主在 aboutToAppear 调用；重复调用无副作用 */
  start(): void {
    if (this.timer !== -1) {
      return
    }
    // 每个半程 900ms，到期翻转状态，由 .animation() 补间，形成往返呼吸
    this.timer = setIntervalHandle(() => {
      this.dim = !this.dim
    }, 900)
  }

  /** 由骨架屏宿主在 aboutToDisappear 调用；宿主销毁即释放定时器 */
  stop(): void {
    if (this.timer !== -1) {
      clearIntervalHandle(this.timer)
      this.timer = -1
    }
    this.dim = false
  }
}

/** 取全局呼吸状态（唯一真相来源；AppStorageV2.connect 幂等） */
export function skeletonPulse(): SkeletonPulse {
  const v: SkeletonPulse | undefined = AppStorageV2.connect(SkeletonPulse, 'skeletonPulse', () => new SkeletonPulse())
  return v === undefined ? new SkeletonPulse() : v
}

/**
 * 骨架块：数据到达前的占位，本身无状态、不持有定时器。
 * 颜色取自语义色板的 skeletonBase；透明度跟共享呼吸状态走，由 .animation() 补间。
 */
@ComponentV2
export struct SkeletonBlock {
  @Param blockWidth: Length = '100%'
  @Param blockHeight: Length = 16
  @Param radius: number = 6
  @Local theme: ThemeStore = appTheme()
  @Local pulse: SkeletonPulse = skeletonPulse()

  build() {
    Column()
      .width(this.blockWidth)
      .height(this.blockHeight)
      .borderRadius(this.radius)
      .backgroundColor(this.theme.tokens.skeletonBase)
      .opacity(this.pulse.dim ? 0.45 : 1)
      .animation({
        duration: 900,
        curve: Curve.EaseInOut,
        iterations: 1,
        playMode: PlayMode.Normal,
      })
  }
}
