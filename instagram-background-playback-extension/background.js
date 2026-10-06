/**
 * Instagram Background Playback — Service Worker
 *
 * Responsibilities:
 *  1. Initialize default state in chrome.storage on install
 *  2. Relay state-change messages from popup → active Instagram tabs
 *  3. Respond to content-script state queries
 */

'use strict';

const DEFAULT_STATE = {
  enabled: true,
  autoScroll: false,
  speed: 1.0,
};

// ── On install: seed storage with defaults ───────────────────────────────────
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(DEFAULT_STATE, (stored) => {
    const toSet = {};
    for (const [k, v] of Object.entries(DEFAULT_STATE)) {
      if (stored[k] === undefined) toSet[k] = v;
    }
    if (Object.keys(toSet).length) {
      chrome.storage.local.set(toSet);
    }
    console.log('[IBP-bg] Installed, state:', { ...DEFAULT_STATE, ...stored });
  });
});

// ── Message handler ──────────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.ibp) return false;

  // Popup → background: broadcast a state update to all Instagram tabs
  if (msg.type === 'STATE_UPDATE') {
    chrome.storage.local.set(msg.state, () => {
      broadcastToInstagramTabs({ ibp: true, type: 'STATE_UPDATE', state: msg.state });
      sendResponse({ ok: true });
    });
    return true; // async
  }

  // In-page controls → background: persist and broadcast their changed preferences
  if (msg.type === 'STATE_FROM_PAGE') {
    const next = { ...DEFAULT_STATE, ...(msg.state || {}) };
    chrome.storage.local.set(next, () => {
      broadcastToInstagramTabs({ ibp: true, type: 'STATE_UPDATE', state: next });
      sendResponse({ ok: true, state: next });
    });
    return true;
  }

  // Ensure an already-open Instagram tab gets the content script without a page reload.
  if (msg.type === 'ENSURE_CONTENT' && sender.tab && sender.tab.id) {
    chrome.scripting.executeScript({ target: { tabId: sender.tab.id }, files: ['content.js'] })
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  // Content script → background: get current state
  if (msg.type === 'GET_STATE') {
    chrome.storage.local.get(DEFAULT_STATE, (state) => {
      sendResponse({ ok: true, state });
    });
    return true; // async
  }

  return false;
});

// ── Broadcast to all instagram.com tabs ─────────────────────────────────────
function broadcastToInstagramTabs(msg) {
  chrome.tabs.query({ url: 'https://www.instagram.com/*' }, (tabs) => {
    for (const tab of tabs) {
      chrome.tabs.sendMessage(tab.id, msg).catch(() => {
        // Tab may not have the content script yet — ignore
      });
    }
  });
}
