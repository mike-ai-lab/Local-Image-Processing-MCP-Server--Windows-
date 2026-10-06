/**
 * Instagram Background Playback — Page Context Script (v2)
 *
 * Executes in the PAGE WORLD.
 *
 * Features:
 *  1. Visibility API spoofing
 *  2. Event suppression (visibilitychange / blur / pagehide / freeze)
 *  3. HTMLMediaElement.prototype.pause wrap
 *  4. Video tracking + resume guard
 *  5. SPA navigation watcher
 *  6. In-page controls (minimal seek line, speed, auto-scroll)
 *  7. State sync from content script (enable/disable all of the above)
 *  8. Debug overlay (Ctrl+Shift+F9)
 */

(function (window, document) {
  'use strict';

  // ── Guard: run only once ─────────────────────────────────────────────────
  if (window.__IBP_ACTIVE) {
    window.postMessage({ source: 'IBP_PAGE', type: 'LOG', payload: 'Already active — skip re-init' }, '*');
    return;
  }
  window.__IBP_ACTIVE = true;

  // ══════════════════════════════════════════════════════════════════════════
  // LOGGING
  // ══════════════════════════════════════════════════════════════════════════
  const MAX_LOG = 2000;
  const logBuffer = [];
  window.__IBP_LOG_BUFFER = logBuffer;

  function ts() { return new Date().toISOString(); }

  function _log(level, args) {
    const line = `${ts()} [${level}] ${args.join(' ')}`;
    logBuffer.push(line);
    if (logBuffer.length > MAX_LOG) logBuffer.shift();
    window.postMessage({ source: 'IBP_PAGE', type: level === 'ERROR' ? 'LOG_ERROR' : 'LOG', payload: line }, '*');
  }

  function log(...a)  { _log('INFO',  a); }
  function warn(...a) { _log('WARN',  a); }
  function err(...a)  { _log('ERROR', a); }

  log('page-context.js v2 executing');

  // ══════════════════════════════════════════════════════════════════════════
  // STATE  (synced from popup/storage via content script)
  // ══════════════════════════════════════════════════════════════════════════
  const state = {
    enabled:    true,
    autoScroll: false,
    speed:      1.0,
  };

  // ══════════════════════════════════════════════════════════════════════════
  // 1. VISIBILITY API SPOOFING
  // ══════════════════════════════════════════════════════════════════════════
  (function spoofVisibilityAPI() {
    try {
      const proto = Document.prototype;
      const vsDesc = Object.getOwnPropertyDescriptor(proto, 'visibilityState');
      const hdDesc = Object.getOwnPropertyDescriptor(proto, 'hidden');

      if (vsDesc) {
        Object.defineProperty(document, 'visibilityState', {
          get() { return state.enabled ? 'visible' : (vsDesc.get ? vsDesc.get.call(this) : 'visible'); },
          configurable: true,
        });
        log('visibilityState spoofed');
      }
      if (hdDesc) {
        Object.defineProperty(document, 'hidden', {
          get() { return state.enabled ? false : (hdDesc.get ? hdDesc.get.call(this) : false); },
          configurable: true,
        });
        log('document.hidden spoofed');
      }
    } catch (e) { err('spoofVisibilityAPI:', e.message); }
  })();

  // ══════════════════════════════════════════════════════════════════════════
  // 2. EVENT SUPPRESSION
  // ══════════════════════════════════════════════════════════════════════════
  const SUPPRESSED = ['visibilitychange', 'pagehide', 'freeze'];

  SUPPRESSED.forEach((name) => {
    [document, window].forEach((target) => {
      target.addEventListener(name, (e) => {
        if (!state.enabled) return;
        e.stopImmediatePropagation();
        log(`Suppressed: ${name}`);
      }, { capture: true });
    });
  });

  window.addEventListener('blur', (e) => {
    if (!state.enabled) return;
    if (e.target === window || e.target === document) {
      e.stopImmediatePropagation();
      log('Suppressed: window blur');
    }
  }, { capture: true });

  log('Event suppressors installed');

  // ══════════════════════════════════════════════════════════════════════════
  // 3. pause() WRAP
  // ══════════════════════════════════════════════════════════════════════════
  let lastUserGesture = 0;
  ['click', 'keydown', 'touchend', 'pointerdown'].forEach((ev) => {
    document.addEventListener(ev, () => { lastUserGesture = Date.now(); }, { capture: true, passive: true });
  });

  const nativePause = HTMLMediaElement.prototype.pause;
  function getRealHidden() {
    try {
      const d = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden');
      return d ? d.get.call(document) : false;
    } catch (_) { return false; }
  }

  HTMLMediaElement.prototype.pause = function patchedPause() {
    if (!state.enabled) return nativePause.call(this);
    const age = Date.now() - lastUserGesture;
    const userDid = age <= 600;
    const realHidden = getRealHidden();
    if (!userDid && realHidden) {
      log(`Suppressed visibility pause | src=${this.currentSrc ? this.currentSrc.slice(0, 60) : '?'}`);
      return;
    }
    log(`Allowing pause | userInitiated=${userDid} | realHidden=${realHidden}`);
    return nativePause.call(this);
  };

  log('pause() wrapped');

  // ══════════════════════════════════════════════════════════════════════════
  // 4. VIDEO TRACKING + RESUME GUARD
  // ══════════════════════════════════════════════════════════════════════════
  const trackedVideos = new WeakSet();

  function onVideoPaused() {
    if (!state.enabled) return;
    const v = this;
    if (!getRealHidden()) return;
    setTimeout(() => {
      if (v.paused && getRealHidden() && state.enabled) {
        v.play().then(() => log('Resume guard: re-played')).catch((e) => warn('Resume guard play():', e.message));
      }
    }, 80);
  }

  function attachVideoGuard(video) {
    if (trackedVideos.has(video)) return;
    trackedVideos.add(video);
    video.addEventListener('pause', onVideoPaused.bind(video));
    log(`Guard attached: ${video.currentSrc ? video.currentSrc.slice(0, 80) : '(no src yet)'}`);
  }

  function scanForVideos(root) {
    (root || document).querySelectorAll('video').forEach(attachVideoGuard);
  }

  if (document.readyState !== 'loading') scanForVideos();
  else document.addEventListener('DOMContentLoaded', () => scanForVideos(), { once: true });

  const mo = new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.tagName === 'VIDEO') attachVideoGuard(node);
        else if (node.querySelectorAll) node.querySelectorAll('video').forEach(attachVideoGuard);
      }
    }
  });
  mo.observe(document.documentElement, { childList: true, subtree: true });
  log('MutationObserver installed');

  // ══════════════════════════════════════════════════════════════════════════
  // 5. SPA NAVIGATION WATCHER
  // ══════════════════════════════════════════════════════════════════════════
  const origPush    = history.pushState.bind(history);
  const origReplace = history.replaceState.bind(history);

  function onNav(url) {
    log(`SPA nav: ${url}`);
    setTimeout(() => { scanForVideos(); controls.onNavigation(); }, 350);
  }

  history.pushState    = (...a) => { origPush(...a);    onNav(a[2] || location.href); };
  history.replaceState = (...a) => { origReplace(...a); onNav(a[2] || location.href); };
  window.addEventListener('popstate', () => onNav(location.href));

  log('SPA watcher installed');

  // ══════════════════════════════════════════════════════════════════════════
  // 6. IN-PAGE CONTROLS
  //    Visual design: compact sidebar attached to right edge of the Reel,
  //    matching Instagram's native right-side action rail — speed and auto-skip only
  //    + auto-scroll below, seek bar at bottom.
  // ══════════════════════════════════════════════════════════════════════════
  const controls = (function buildControls() {
    const CTRL_ID = '__ibp_controls';
    const SEEK_ID = '__ibp_seekbar';
    const SPEED_MENU_ID = '__ibp_speed_menu';
    const Z = '2147483640';

    let rootEl = null;         // the whole controls container
    let seekEl = null;         // seek bar container
    let activeVideo = null;
    let seekInterval = null;
    let autoScrollTimer = null;
    let destroyed = false;

    // ── Styles ─────────────────────────────────────────────────────────────
    const STYLE_ID = '__ibp_style';
    function injectStyles() {
      if (document.getElementById(STYLE_ID)) return;
      const s = document.createElement('style');
      s.id = STYLE_ID;
      s.textContent = `
        #${CTRL_ID} {
          position: fixed;
          z-index: ${Z};
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 18px;
          pointer-events: auto;
          user-select: none;
        }
        #${CTRL_ID} .ibp-btn {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 3px;
          cursor: pointer;
          color: #fff;
          text-shadow: 0 1px 3px rgba(0,0,0,0.9);
          -webkit-tap-highlight-color: transparent;
        }
        #${CTRL_ID} .ibp-icon {
          min-width: 34px; height: 34px;
          background: transparent;
          border-radius: 50%;
          display: flex; align-items: center; justify-content: center;
          font-size: 15px;
          font-weight: 600;
          transition: transform 0.1s, opacity 0.15s;
          cursor: pointer;
          color: #fff;
          text-shadow: 0 1px 4px rgba(0,0,0,0.95);
        }
        #${CTRL_ID} .ibp-icon:hover { transform: scale(1.08); opacity: 0.85; }
        #${CTRL_ID} .ibp-label {
          font-size: 11px;
          font-family: -apple-system, sans-serif;
          font-weight: 600;
          color: #fff;
          text-shadow: 0 1px 4px rgba(0,0,0,0.95);
          white-space: nowrap;
        }
        #${CTRL_ID} .ibp-toggle-icon {
          width: 32px; height: 18px;
          background: rgba(255,255,255,0.28);
          border-radius: 9px;
          position: relative;
          transition: background 0.2s;
          cursor: pointer;
        }
        #${CTRL_ID} .ibp-toggle-icon::after {
          content: '';
          position: absolute;
          width: 14px; height: 14px;
          background: #fff;
          border-radius: 50%;
          top: 2px; left: 2px;
          transition: left 0.2s;
        }
        #${CTRL_ID} .ibp-toggle-icon.on { background: #833ab4; }
        #${CTRL_ID} .ibp-toggle-icon.on::after { left: 16px; }

        /* Speed menu */
        #${SPEED_MENU_ID} {
          position: fixed;
          z-index: ${parseInt(Z)+1};
          background: rgba(20,20,20,0.95);
          border-radius: 10px;
          padding: 6px 0;
          min-width: 80px;
          box-shadow: 0 4px 20px rgba(0,0,0,0.6);
          border: 1px solid rgba(255,255,255,0.1);
          backdrop-filter: blur(8px);
        }
        #${SPEED_MENU_ID} .ibp-sp-item {
          padding: 8px 18px;
          color: #ddd;
          font-size: 13px;
          font-family: -apple-system, sans-serif;
          cursor: pointer;
          text-align: center;
          transition: background 0.1s;
          font-weight: 500;
        }
        #${SPEED_MENU_ID} .ibp-sp-item:hover { background: rgba(255,255,255,0.1); }
        #${SPEED_MENU_ID} .ibp-sp-item.active { color: #fff; font-weight: 700; }

        /* Minimal seek line: sits exactly on the active video's bottom edge. */
        #${SEEK_ID} {
          position: fixed;
          z-index: ${Z};
          height: 12px;
          pointer-events: none;
          user-select: none;
        }
        #${SEEK_ID} input[type=range] {
          -webkit-appearance: none;
          appearance: none;
          display: block;
          width: 100%;
          height: 3px;
          margin: 4px 0 0;
          padding: 0;
          border: 0;
          border-radius: 0;
          background: rgba(255,255,255,0.58);
          outline: none;
          cursor: pointer;
          pointer-events: auto;
        }
        #${SEEK_ID} input[type=range]::-webkit-slider-thumb {
          -webkit-appearance: none;
          width: 11px; height: 11px;
          border-radius: 50%;
          background: #fff;
          cursor: pointer;
          box-shadow: 0 1px 4px rgba(0,0,0,0.55);
          opacity: 0;
          transition: opacity 0.12s ease;
        }
        #${SEEK_ID}:hover input[type=range]::-webkit-slider-thumb,
        #${SEEK_ID} input[type=range]:active::-webkit-slider-thumb { opacity: 1; }
        #${SEEK_ID} input[type=range]::-moz-range-thumb {
          width: 11px; height: 11px;
          border: 0;
          border-radius: 50%;
          background: #fff;
          cursor: pointer;
          box-shadow: 0 1px 4px rgba(0,0,0,0.55);
          opacity: 0;
        }
        #${SEEK_ID}:hover input[type=range]::-moz-range-thumb,
        #${SEEK_ID} input[type=range]:active::-moz-range-thumb { opacity: 1; }

        /* No extension-owned volume control: Instagram already provides one. */
      `;
      document.head.appendChild(s);
    }

    // ── Utility ─────────────────────────────────────────────────────────────
    function fmt(sec) {
      if (!isFinite(sec) || isNaN(sec)) return '0:00';
      const m = Math.floor(sec / 60);
      const s = Math.floor(sec % 60);
      return `${m}:${s.toString().padStart(2, '0')}`;
    }

    // ── Find the currently visible Reel/video ────────────────────────────────
    function findActiveVideo() {
      const videos = Array.from(document.querySelectorAll('video'));
      if (!videos.length) return null;

      function visibleRatio(v) {
        if (!v.offsetParent) return 0;
        const r = v.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return 0;
        const visibleH = Math.max(0, Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0));
        const visibleW = Math.max(0, Math.min(r.right, window.innerWidth) - Math.max(r.left, 0));
        return (visibleH * visibleW) / (r.width * r.height);
      }

      // Prefer a playing video only when it is actually visible in the viewport.
      const playing = videos
        .filter(v => !v.paused && v.readyState >= 2)
        .sort((a, b) => visibleRatio(b) - visibleRatio(a))[0];
      if (playing && visibleRatio(playing) >= 0.35) return playing;

      // Otherwise, choose the most visible video. Hidden/preloaded Instagram videos
      // are deliberately ignored so controls never appear on an empty page.
      let best = null, bestRatio = 0;
      for (const v of videos) {
        const ratio = visibleRatio(v);
        if (ratio > bestRatio) { bestRatio = ratio; best = v; }
      }
      return bestRatio >= 0.35 ? best : null;
    }

    // ── Minimal seek line ────────────────────────────────────────────────────
    function createSeekBar() {
      const wrap = document.createElement('div');
      wrap.id = SEEK_ID;
      const seek = document.createElement('input');
      seek.type = 'range';
      seek.min = 0;
      seek.max = 100;
      seek.step = 0.1;
      seek.value = 0;
      wrap.appendChild(seek);
      document.body.appendChild(wrap);

      seek.addEventListener('input', () => {
        if (!activeVideo || !activeVideo.duration) return;
        const t = (parseFloat(seek.value) / 100) * activeVideo.duration;
        activeVideo.currentTime = t;
        log(`Seek → ${fmt(t)}`);
      });

      return { wrap, seek };
    }

    // ── Side controls DOM ────────────────────────────────────────────────────
    function createSideControls() {
      const wrap = document.createElement('div');
      wrap.id = CTRL_ID;

      const speedBtn = makeBtn('1×', 'Speed');
      let speedMenu = null;
      speedBtn.icon.addEventListener('click', (e) => {
        e.stopPropagation();
        if (speedMenu) { speedMenu.remove(); speedMenu = null; return; }
        speedMenu = document.createElement('div');
        speedMenu.id = SPEED_MENU_ID;
        const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
        SPEEDS.forEach((s) => {
          const item = document.createElement('div');
          item.className = 'ibp-sp-item' + (s === state.speed ? ' active' : '');
          item.textContent = s === 1 ? '1×' : `${s}×`;
          item.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.speed = s;
            if (activeVideo) activeVideo.playbackRate = s;
            persistPageState();
            speedBtn.label.textContent = `${s}×`;
            speedMenu.querySelectorAll('.ibp-sp-item').forEach((el) => el.classList.remove('active'));
            item.classList.add('active');
            speedMenu.remove(); speedMenu = null;
            log(`Speed → ${s}x`);
          });
          speedMenu.appendChild(item);
        });
        document.body.appendChild(speedMenu);
        const r = speedBtn.icon.getBoundingClientRect();
        speedMenu.style.left = `${Math.max(8, r.left - speedMenu.offsetWidth - 8)}px`;
        speedMenu.style.top = `${r.top - speedMenu.offsetHeight / 2}px`;
      });

      const asBtn = makeBtn(null, 'Auto-skip');
      const asToggle = document.createElement('div');
      asToggle.className = 'ibp-toggle-icon' + (state.autoScroll ? ' on' : '');
      asBtn.icon.replaceWith(asToggle);
      asToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        state.autoScroll = !state.autoScroll;
        asToggle.classList.toggle('on', state.autoScroll);
        persistPageState();
        if (state.autoScroll) startAutoScroll(); else stopAutoScroll();
        log(`Auto-scroll → ${state.autoScroll}`);
      });

      wrap.appendChild(speedBtn.wrap);
      wrap.appendChild(makeToggleRow(asToggle, 'Auto-skip'));
      document.body.appendChild(wrap);
      return { wrap, speedBtn, asToggle };
    }

    /* legacy volume/control implementation removed; Instagram owns volume and play/pause */
    function makeBtn(iconText, labelText) {
      const wrap = document.createElement('div');
      wrap.className = 'ibp-btn';
      const icon = document.createElement('div');
      icon.className = 'ibp-icon';
      if (iconText) icon.textContent = iconText;
      const label = document.createElement('div');
      label.className = 'ibp-label';
      label.textContent = labelText;
      wrap.appendChild(icon);
      wrap.appendChild(label);
      return { wrap, icon, label };
    }

    function makeToggleRow(toggleEl, labelText) {
      const wrap = document.createElement('div');
      wrap.className = 'ibp-btn';
      wrap.appendChild(toggleEl);
      const label = document.createElement('div');
      label.className = 'ibp-label';
      label.textContent = labelText;
      wrap.appendChild(label);
      return wrap;
    }

    // ── Seek bar update loop ─────────────────────────────────────────────────
    let seekDom = null;
    let sideDom = null;

    function startSeekUpdater() {
      stopSeekUpdater();
      if (!activeVideo) return;

      function onTimeUpdate() {
        if (!seekDom || !activeVideo) return;
        const cur = activeVideo.currentTime;
        const dur = activeVideo.duration || 0;
        if (dur > 0) {
          const pct = (cur / dur) * 100;
          seekDom.seek.value = pct;
          seekDom.seek.style.background =
            'linear-gradient(to right, rgba(255,255,255,0.92) ' + pct + '%, rgba(255,255,255,0.45) ' + pct + '%)';
        }
      }

      activeVideo.addEventListener('timeupdate', onTimeUpdate);
      activeVideo.addEventListener('durationchange', onTimeUpdate);
      activeVideo.addEventListener('play',  onTimeUpdate);
      activeVideo.addEventListener('pause', onTimeUpdate);
      activeVideo.addEventListener('ended', onVideoEnded);

      // Store cleanup ref
      activeVideo._ibpCleanup = () => {
        activeVideo.removeEventListener('timeupdate', onTimeUpdate);
        activeVideo.removeEventListener('durationchange', onTimeUpdate);
        activeVideo.removeEventListener('play',  onTimeUpdate);
        activeVideo.removeEventListener('pause', onTimeUpdate);
        activeVideo.removeEventListener('ended', onVideoEnded);
      };

      onTimeUpdate(); // immediate update
    }

    function stopSeekUpdater() {
      if (activeVideo && activeVideo._ibpCleanup) {
        activeVideo._ibpCleanup();
        activeVideo._ibpCleanup = null;
      }
    }

    // ── Auto-scroll ──────────────────────────────────────────────────────────
    function onVideoEnded() {
      if (!state.autoScroll || !state.enabled) return;
      log('Reel ended — auto-scrolling to next');
      scrollToNextReel();
    }

    function persistPageState() {
      window.postMessage({
        source: 'IBP_PAGE',
        type: 'STATE_FROM_PAGE',
        state: {
          enabled: state.enabled,
          autoScroll: state.autoScroll,
          speed: state.speed,
        },
      }, '*');
    }

    function scrollToNextReel() {
      // Strategy 1: find Instagram's "next" button
      const nextBtns = document.querySelectorAll(
        'button[aria-label*="Next"], button[aria-label*="next"], ' +
        'svg[aria-label*="Next"], [data-testid*="next"]'
      );
      for (const btn of nextBtns) {
        const el = btn.closest('button') || btn;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          el.click();
          log('Auto-scroll: clicked Next button');
          return;
        }
      }

      // Strategy 2: scroll down by one viewport height (Reels snap scrolling)
      window.scrollBy({ top: window.innerHeight, behavior: 'smooth' });
      log('Auto-scroll: scrolled viewport');
    }

    // Auto-scroll is event-driven: onVideoEnded() performs the transition.
    // This hook cancels any stale timer when the toggle is enabled again.
    function startAutoScroll() { stopAutoScroll(); }
    function stopAutoScroll() {
      if (autoScrollTimer) { clearTimeout(autoScrollTimer); autoScrollTimer = null; }
    }

    // ── Watch for video changes ──────────────────────────────────────────────
    let videoPoller = null;

    function startVideoPoller() {
      if (videoPoller) return;
      videoPoller = setInterval(() => {
        const v = findActiveVideo();
        if (v !== activeVideo) {
          setActiveVideo(v);
        }
        if (activeVideo) positionControls();
      }, 800);
    }

    function removeVideoControls() {
      document.getElementById(CTRL_ID)?.remove();
      document.getElementById(SEEK_ID)?.remove();
      document.getElementById(SPEED_MENU_ID)?.remove();
      seekDom = null;
      sideDom = null;
    }

    function ensureVideoControls() {
      if (!activeVideo || !document.body) return;
      if (!seekDom) seekDom = createSeekBar();
      if (!sideDom) sideDom = createSideControls();
    }

    function positionControls() {
      if (!activeVideo || !sideDom || !seekDom) return;
      const r = activeVideo.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;

      // Match Instagram's right-side action rail: outside the video edge,
      // vertically centered around the native interaction area.
      // Anchor horizontally to Instagram's existing right-side action rail when detectable.
      // If Instagram changes its DOM, fall back to the video edge rather than a page coordinate.
      const native = Array.from(document.querySelectorAll('button,[role="button"]'))
        .map(el => el.getBoundingClientRect())
        .filter(x => x.width > 0 && x.height > 0 && x.left >= r.right - 8 && x.top >= r.top && x.bottom <= r.bottom && x.width < 90)
        .sort((x, y) => x.top - y.top)[0];
      const railX = native ? native.left + native.width / 2 : r.right + 16;
      const railTop = native ? Math.max(r.top + 70, native.top - 58) : r.top + (r.height * 0.48);
      sideDom.wrap.style.left = `${Math.min(window.innerWidth - 42, Math.max(42, railX))}px`;
      sideDom.wrap.style.top = `${Math.min(window.innerHeight - 120, Math.max(70, railTop))}px`;
      sideDom.wrap.style.transform = 'translateY(-50%)';

      // Minimal seek line exactly along the bottom edge of the video.
      seekDom.wrap.style.left = `${r.left + 10}px`;
      seekDom.wrap.style.width = `${Math.max(20, r.width - 20)}px`;
      seekDom.wrap.style.top = `${r.bottom - 8}px`;
      seekDom.wrap.style.bottom = 'auto';
    }

    function setActiveVideo(v) {
      if (v === activeVideo) return;
      log(`Active video changed: ${v ? 'video attached' : 'no video'}`);
      stopSeekUpdater();
      activeVideo = v;
      removeVideoControls();
      if (v) {
        v.playbackRate = state.speed;
        ensureVideoControls();
        startSeekUpdater();
        requestAnimationFrame(positionControls);
      }
    }

    // ── Public API ───────────────────────────────────────────────────────────
    function show() {
      if (destroyed) { destroyed = false; }
      injectStyles();

      if (!document.body) {
        document.addEventListener('DOMContentLoaded', show, { once: true });
        return;
      }

      // Do not render anything until an actual video is present.
      // The poller waits for Instagram's dynamically-created active Reel/video.
      startVideoPoller();
      window.addEventListener('scroll', positionControls, { passive: true });
      window.addEventListener('resize', positionControls, { passive: true });

      const initial = findActiveVideo();
      if (initial) setActiveVideo(initial);

      log('Controls shown');
    }

    function hide() {
      stopSeekUpdater();
      if (videoPoller) { clearInterval(videoPoller); videoPoller = null; }
      stopAutoScroll();
      document.getElementById(CTRL_ID)?.remove();
      document.getElementById(SEEK_ID)?.remove();
      document.getElementById(SPEED_MENU_ID)?.remove();
      window.removeEventListener('scroll', positionControls);
      window.removeEventListener('resize', positionControls);
      seekDom = null; sideDom = null;
      log('Controls hidden');
    }

    function applyState(s) {
      const wasEnabled = state.enabled;

      state.enabled    = s.enabled    ?? state.enabled;
      state.autoScroll = s.autoScroll ?? state.autoScroll;
      state.speed      = s.speed      ?? state.speed;

      if (state.enabled && !wasEnabled) {
        show();
      } else if (!state.enabled && wasEnabled) {
        hide();
      }

      // Apply only extension-owned playback speed. Instagram owns volume/play-pause.
      if (activeVideo) activeVideo.playbackRate = state.speed;

      // Sync toggle state in side controls
      if (sideDom) {
        sideDom.asToggle.classList.toggle('on', state.autoScroll);
        sideDom.speedBtn.label.textContent = `${state.speed}×`;
      }

      if (!state.autoScroll) stopAutoScroll();

      log(`State applied: enabled=${state.enabled} speed=${state.speed} autoScroll=${state.autoScroll}`);
    }

    function onNavigation() {
      if (!state.enabled) return;
      setActiveVideo(null);
      setTimeout(() => {
        const v = findActiveVideo();
        setActiveVideo(v);
      }, 400);
    }

    return { show, hide, applyState, onNavigation };
  })();

  // ══════════════════════════════════════════════════════════════════════════
  // 7. STATE SYNC — listen for messages from content script
  // ══════════════════════════════════════════════════════════════════════════
  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data) return;
    const msg = event.data;
    if (msg.source !== 'IBP_CONTENT' || msg.type !== 'STATE_UPDATE') return;
    log(`Received STATE_UPDATE from content script`);
    controls.applyState(msg.state);
  });

  // ══════════════════════════════════════════════════════════════════════════
  // 8. Page Lifecycle resume
  // ══════════════════════════════════════════════════════════════════════════
  document.addEventListener('resume', () => {
    log('Page Lifecycle resume — rescanning videos');
    scanForVideos();
  });

  // ══════════════════════════════════════════════════════════════════════════
  // 9. DEBUG OVERLAY (Ctrl+Shift+F9)
  // ══════════════════════════════════════════════════════════════════════════
  (function buildDebugPanel() {
    let panel = null, visible = false;

    function create() {
      panel = document.createElement('div');
      panel.id = '__ibp_debug_panel';
      panel.style.cssText = [
        'position:fixed', 'bottom:10px', 'left:10px', 'z-index:2147483647',
        'width:500px', 'max-height:280px', 'overflow-y:auto',
        'background:rgba(0,0,0,0.9)', 'color:#0f0', 'font:11px monospace',
        'padding:8px', 'border-radius:8px', 'pointer-events:auto',
        'white-space:pre-wrap', 'word-break:break-all',
      ].join(';');
      const hdr = document.createElement('div');
      hdr.style.cssText = 'color:#ff0;margin-bottom:4px;font-weight:bold';
      hdr.textContent = 'IBP Debug Log — Ctrl+Shift+F9 to hide';
      const pre = document.createElement('pre');
      pre.id = '__ibp_debug_pre';
      pre.style.cssText = 'margin:0;';
      panel.appendChild(hdr);
      panel.appendChild(pre);
      document.body.appendChild(panel);
    }

    function refresh() {
      const pre = document.getElementById('__ibp_debug_pre');
      if (pre) { pre.textContent = logBuffer.slice(-100).join('\n'); panel.scrollTop = panel.scrollHeight; }
    }

    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.shiftKey && e.key === 'F9') {
        if (!visible) {
          if (!panel || !document.getElementById('__ibp_debug_panel')) create();
          refresh(); panel.style.display = 'block'; visible = true;
        } else {
          if (panel) panel.style.display = 'none'; visible = false;
        }
      }
    });

    setInterval(() => { if (visible) refresh(); }, 1000);
  })();

  // ══════════════════════════════════════════════════════════════════════════
  // INIT — show controls once DOM is ready (default state = enabled)
  // ══════════════════════════════════════════════════════════════════════════
  if (document.body) {
    controls.show();
  } else {
    document.addEventListener('DOMContentLoaded', () => controls.show(), { once: true });
  }

  log('Instagram Background Playback v2 fully initialised ✓');

})(window, document);
