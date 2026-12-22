import { describe, it, expect } from 'vitest'
import {
  CCTV_DESKTOP_UA, CCTV_ERROR_HINT_MS, CCTV_FINALIZE, CCTV_ISOLATOR_VERSION, CCTV_MOBILE_UA,
  CCTV_MOBILE_UA_RETRY_MS, CCTV_SCRIPT, CCTV_STATUS, cctvHasVideoFromStatusJson, isAllowedCctvNavigation,
} from '../core/src/main/ets/live/cctv-isolator'

describe('cctv DOM isolator', () => {
  it('script carries shield, pin, observer and overlay dismissal strategies', () => {
    expect(CCTV_ISOLATOR_VERSION).toBe(1)
    expect(CCTV_SCRIPT).toContain('__sbx_shield')
    expect(CCTV_SCRIPT).toContain('body *{visibility:hidden !important;}')
    expect(CCTV_SCRIPT).toContain('MutationObserver')
    expect(CCTV_SCRIPT).toContain('100vw')
    expect(CCTV_SCRIPT).toContain('100vh')
    expect(CCTV_SCRIPT).toContain('object-fit')
    expect(CCTV_SCRIPT).toContain('document.querySelectorAll(\'video\')')
    expect(CCTV_SCRIPT).toContain('version: 1')
    expect(CCTV_SCRIPT).toContain('v.muted = false')
    expect(CCTV_FINALIZE).toContain('__SBX__.isolate')
    expect(CCTV_STATUS).toContain('__SBX__.status')
  })

  it('status json parsing only accepts the exact hasVideo marker', () => {
    expect(cctvHasVideoFromStatusJson('{"hasVideo":true,"videoWidth":1920}')).toBe(true)
    expect(cctvHasVideoFromStatusJson('{"hasVideo":false}')).toBe(false)
    expect(cctvHasVideoFromStatusJson('{"hasVideo":trueish}')).toBe(false)
    expect(cctvHasVideoFromStatusJson(null)).toBe(false)
    expect(cctvHasVideoFromStatusJson(undefined)).toBe(false)
    expect(cctvHasVideoFromStatusJson('')).toBe(false)
  })

  it('navigation stays inside cctv.com and UA / retry constants are stable', () => {
    expect(isAllowedCctvNavigation('https://tv.cctv.com/live/cctv1/')).toBe(true)
    expect(isAllowedCctvNavigation('https://cctv.com/')).toBe(true)
    expect(isAllowedCctvNavigation('https://evil.example/cctv.com')).toBe(false)
    expect(isAllowedCctvNavigation('https://www.cctv.com:443/live')).toBe(true)
    expect(isAllowedCctvNavigation('javascript:alert(1)')).toBe(false)
    expect(isAllowedCctvNavigation('https://ads.example/download')).toBe(false)
    expect(CCTV_DESKTOP_UA).toContain('Chrome/126')
    expect(CCTV_MOBILE_UA).toContain('Mobile Safari')
    expect(CCTV_MOBILE_UA_RETRY_MS).toBe(8000)
    expect(CCTV_ERROR_HINT_MS).toBe(18000)
  })
})
