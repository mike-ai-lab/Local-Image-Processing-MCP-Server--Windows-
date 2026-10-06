/**
 * Instagram Background Playback — Content Script (v2)
 *
 * Runs at document_start in the ISOLATED world.
 * 1. Injects page-context.js into the PAGE world.
 * 2. Loads initial state from storage and forwards it to page-context.
 * 3. Listens for STATE_UPDATE messages from background.js and relays them.
 * 4. Responds to PING from popup.
 * 5. Relays LOG messages from page-context → console.
 */

(function () {
  'use strict';

  const LOG_PREFIX = '[IBP-content]';

  function log(...args)  { console.log(LOG_PREFIX, ...args); }
  function logErr(...args) { console.error(LOG_PREFIX, ...args); }

  // ── Inject page-context.js into the PAGE world ───────────────────────────
  function injectPageScript() {
    try {
      const script = document.createElement('script');
      script.src = chrome.runtime.getURL('page-context.js');
      script.type = 'text/javascript';
      script.addEventListener('load', () => {
        script.remove();
        log('page-context.js injected OK');
        // After injection, push current state into the page
        pushStateToPage();
      });
      script.addEventListener('error', (e) => {
        logErr('Failed to load page-context.js:', e);
      });
      const target = document.head || document.documentElement;
      target.prepend(script);
      log('Injecting page-context.js …');
    } catch (err) {
      logErr('injectPageScript error:', err);
    }
  }

  // ── Load state from storage and post it to page world ────────────────────
  function pushStateToPage() {
    chrome.runtime.sendMessage({ ibp: true, type: 'GET_STATE' }, (resp) => {
      if (chrome.runtime.lastError) {
        logErr('GET_STATE error:', chrome.runtime.lastError.message);
        return;
      }
      if (resp && resp.state) {
        log('Pushing initial state to page:', resp.state);
        window.postMessage({ source: 'IBP_CONTENT', type: 'STATE_UPDATE', state: resp.state }, '*');
      }
    });
  }

  // ── Listen for page-world logs and preference changes ─────────────────────
  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== 'IBP_PAGE') return;
    const msg = event.data;
    if (msg.type === 'STATE_FROM_PAGE') {
      chrome.runtime.sendMessage({ ibp: true, type: 'STATE_FROM_PAGE', state: msg.state }, (resp) => {
        if (chrome.runtime.lastError) logErr('STATE_FROM_PAGE error:', chrome.runtime.lastError.message);
      });
      return;
    }
    if (msg.type === 'LOG')       console.log('[IBP-page]', msg.payload);
    else if (msg.type === 'LOG_ERROR') console.error('[IBP-page]', msg.payload);
    // Relay log entries to debug_server if running
    else if (msg.type === 'LOG_ENTRY') window.__ibpLogEntry && window.__ibpLogEntry(msg.payload);
  });

  // ── Listen for state updates from background / popup ─────────────────────
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.ibp) return false;

    if (msg.type === 'STATE_UPDATE') {
      log('Relaying STATE_UPDATE to page:', msg.state);
      window.postMessage({ source: 'IBP_CONTENT', type: 'STATE_UPDATE', state: msg.state }, '*');
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'PING') {
      // Ask page world how many videos are tracked
      const videoCount = document.querySelectorAll('video').length;
      sendResponse({ ok: true, videoCount });
      return false;
    }

    return false;
  });

  log('Content script v2 initialised at', document.readyState);
  injectPageScript();
})();
