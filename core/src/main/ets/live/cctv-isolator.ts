/**
 * 央视官方直播页 DOM 隔离脚本（对齐安卓 CctvIsolator.kt / PC page-isolator.ts）。
 * 策略：① 黑底护罩先上；② 找到主 <video> 后固定铺满并清掉祖先链会新建 containing block 的属性；
 * ③ 先钉后撤护罩；④ MutationObserver + 前 10 秒高频复检；⑤ 自动点掉遮罩并取消静音起播。
 */
export const CCTV_ISOLATOR_VERSION = 1

export const CCTV_DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
export const CCTV_MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'

export const CCTV_SCRIPT = `(function () {
  'use strict';
  var W = window;
  if (W.__SBX__ && W.__SBX__.version === ${CCTV_ISOLATOR_VERSION}) {
    try { W.__SBX__.isolate(); } catch (e) {}
    return;
  }
  var KEEP = 'data-sbx-keep';
  var VIDEO_CSS = [
    ['position','fixed'], ['inset','0'], ['top','0'], ['left','0'], ['right','0'], ['bottom','0'],
    ['width','100vw'], ['height','100vh'],
    ['max-width','none'], ['max-height','none'], ['min-width','0'], ['min-height','0'],
    ['object-fit','contain'], ['object-position','center center'],
    ['background','#000'], ['z-index','2147483647'],
    ['margin','0'], ['padding','0'], ['border','0'],
    ['transform','none'], ['filter','none'],
    ['visibility','visible'], ['opacity','1'], ['pointer-events','auto'],
    ['display','block']
  ];
  var ANCESTOR_RESET = [
    ['transform','none'], ['transform-style','flat'], ['translate','none'], ['scale','none'],
    ['rotate','none'], ['will-change','auto'], ['filter','none'], ['backdrop-filter','none'],
    ['perspective','none'], ['contain','none'], ['container-type','normal'],
    ['clip-path','none'], ['mask','none'], ['mask-image','none'],
    ['overflow','visible'], ['overflow-x','visible'], ['overflow-y','visible'],
    ['max-width','none'], ['max-height','none'], ['inset','auto'], ['z-index','auto'],
    ['opacity','1'], ['visibility','visible'], ['isolation','auto'], ['mix-blend-mode','normal']
  ];
  var SHIELD_ID = '__sbx_shield';
  var NOSCROLL_ID = '__sbx_noscroll';
  var shieldOn = true;
  function setImportant(el, prop, value) {
    try {
      var st = el.style;
      if (st && typeof st.getPropertyValue === 'function') {
        var cur = st.getPropertyValue(prop);
        var same = cur === value || (value === '0' && cur === '0px') || (value === '#000' && cur === 'rgb(0, 0, 0)');
        var prioOk = typeof st.getPropertyPriority !== 'function' || st.getPropertyPriority(prop) === 'important';
        if (same && prioOk) return;
      }
      st.setProperty(prop, value, 'important');
    } catch (e) {}
  }
  function ensureShield() {
    var doc = document;
    var head = doc.head || doc.documentElement;
    if (!head || doc.getElementById(SHIELD_ID)) return;
    var st = doc.createElement('style');
    st.id = SHIELD_ID;
    st.textContent =
      'html,body{background:#000 !important;overflow:hidden !important;margin:0 !important;padding:0 !important;}' +
      'html,body{width:100vw !important;height:100vh !important;max-width:100vw !important;max-height:100vh !important;scrollbar-width:none !important;}' +
      '::-webkit-scrollbar{display:none !important;width:0 !important;height:0 !important;}' +
      '::-webkit-scrollbar-thumb,::-webkit-scrollbar-track{display:none !important;}' +
      'body *{visibility:hidden !important;}';
    head.appendChild(st);
  }
  function ensureNoScroll() {
    var doc = document;
    var head = doc.head || doc.documentElement;
    if (!head || doc.getElementById(NOSCROLL_ID)) return;
    var st = doc.createElement('style');
    st.id = NOSCROLL_ID;
    st.textContent =
      'html,body{overflow:hidden !important;width:100vw !important;height:100vh !important;' +
      'max-width:100vw !important;max-height:100vh !important;margin:0 !important;padding:0 !important;scrollbar-width:none !important;}' +
      '::-webkit-scrollbar{display:none !important;width:0 !important;height:0 !important;}' +
      'body *{max-width:100vw !important;}';
    head.appendChild(st);
  }
  function liftShield() {
    if (!shieldOn) return;
    shieldOn = false;
    var st = document.getElementById(SHIELD_ID);
    if (st && st.parentNode) st.parentNode.removeChild(st);
    ensureNoScroll();
    try {
      document.documentElement.style.background = '#000';
      if (document.body) {
        document.body.style.background = '#000';
        document.body.style.overflow = 'hidden';
      }
    } catch (e) {}
  }
  function areaOf(el) {
    var w = el.clientWidth || 0, h = el.clientHeight || 0;
    return w > 0 && h > 0 ? w * h : 0;
  }
  function findMainVideo() {
    var list = document.querySelectorAll('video');
    var best = null, bestScore = -1, bestArea = -1;
    for (var i = 0; i < list.length; i++) {
      var v = list[i];
      var score = 0;
      try {
        var hasFrame = v.readyState >= 2 || (v.videoWidth || 0) > 0;
        if (hasFrame) score = 1;
        if (hasFrame && (v.videoWidth || 0) > 0 && !v.paused) score = 2;
      } catch (e) { score = 0; }
      var a = areaOf(v);
      if (a <= 0) a = (v.videoWidth || 0) * (v.videoHeight || 0);
      if (a <= 0) a = 1;
      if (score > bestScore || (score === bestScore && a > bestArea)) {
        bestScore = score; bestArea = a; best = v;
      }
    }
    return best;
  }
  function resetAncestors(v) {
    var n = v.parentElement, guard = 0;
    while (n && guard < 40) {
      for (var i = 0; i < ANCESTOR_RESET.length; i++) {
        setImportant(n, ANCESTOR_RESET[i][0], ANCESTOR_RESET[i][1]);
      }
      n = n.parentElement;
      guard++;
    }
  }
  function pinVideo(v) {
    for (var i = 0; i < VIDEO_CSS.length; i++) setImportant(v, VIDEO_CSS[i][0], VIDEO_CSS[i][1]);
    v.muted = false;
    v.volume = 1;
    try {
      var p = v.play();
      if (p && typeof p.catch === 'function') p.catch(function () {});
    } catch (e) {}
  }
  function clickPlayOverlays() {
    var nodes = document.querySelectorAll('div,button,a,span,p');
    var words = /(点击播放|立即播放|继续播放|播放视频|Click to play|Play)/i;
    for (var i = 0; i < nodes.length && i < 400; i++) {
      var el = nodes[i];
      var txt = (el.textContent || '').trim();
      if (txt.length === 0 || txt.length > 12) continue;
      if (!words.test(txt)) continue;
      try { el.click(); } catch (e) {}
    }
    var bad = document.querySelectorAll('div');
    for (var j = 0; j < bad.length && j < 400; j++) {
      var t = (bad[j].textContent || '');
      if (t.length > 200) continue;
      if (/(不支持Flash|安装Flash|Flash插件|升级浏览器)/.test(t)) {
        try { bad[j].style.setProperty('display', 'none', 'important'); } catch (e) {}
      }
    }
  }
  function isolate() {
    ensureShield();
    var v = findMainVideo();
    if (!v) { clickPlayOverlays(); return false; }
    resetAncestors(v);
    pinVideo(v);
    clickPlayOverlays();
    liftShield();
    try { v.setAttribute(KEEP, '1'); } catch (e) {}
    return true;
  }
  ensureShield();
  isolate();
  var ticks = 0;
  var timer = setInterval(function () {
    ticks++;
    isolate();
    if (ticks >= 20) clearInterval(timer);
  }, 500);
  try {
    var mo = new MutationObserver(function () { isolate(); });
    mo.observe(document.documentElement, { childList: true, subtree: true });
  } catch (e) {}
  W.__SBX__ = {
    version: ${CCTV_ISOLATOR_VERSION},
    isolate: isolate,
    status: function () {
      var v = findMainVideo();
      if (!v) return { hasVideo: false, videoWidth: 0, videoHeight: 0, muted: true, paused: true, readyState: 0 };
      return {
        hasVideo: true,
        videoWidth: v.videoWidth || 0,
        videoHeight: v.videoHeight || 0,
        muted: !!v.muted,
        paused: !!v.paused,
        readyState: v.readyState || 0
      };
    }
  };
})();`

/** 页面加载完成后再次注入的收尾脚本：只做 isolate + 取消静音，不重建 observer */
export const CCTV_FINALIZE = `(function () {
  try {
    if (window.__SBX__ && window.__SBX__.isolate) { window.__SBX__.isolate(); }
    var vs = document.querySelectorAll('video');
    for (var i = 0; i < vs.length; i++) { vs[i].muted = false; vs[i].volume = 1; }
  } catch (e) {}
})();`

/** 查询播放器状态的表达式（WebviewController.runJavaScript 用） */
export const CCTV_STATUS =
  "(function(){try{return JSON.stringify(window.__SBX__&&window.__SBX__.status?window.__SBX__.status():{hasVideo:false});}catch(e){return '{\"hasVideo\":false}';}})()"

/** 从 status JSON 里读 hasVideo（纯函数，供单测） */
export function cctvHasVideoFromStatusJson(json: string | null | undefined): boolean {
  return typeof json === 'string' && /"hasVideo"\s*:\s*true(?=\s*[,}])/.test(json)
}

/** 同域限制：央视页面内跳转放行，跳到站外（广告/下载）拦截 */
export function isAllowedCctvNavigation(url: string): boolean {
  const m = /^https?:\/\/([^/?#]+)/i.exec(url.trim())
  if (m === null || m[1] === undefined) {
    return false
  }
  const host = m[1].toLowerCase().split(':')[0]
  return host === 'cctv.com' || host.endsWith('.cctv.com')
}

/** 官方央视页失败时切换移动 UA 重载的时间阈值（毫秒） */
export const CCTV_MOBILE_UA_RETRY_MS = 8000
export const CCTV_ERROR_HINT_MS = 18000
