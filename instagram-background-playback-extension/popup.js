/**
 * Instagram Background Playback — Popup Script
 *
 * Reads current state from chrome.storage, renders it,
 * and sends STATE_UPDATE messages to background.js on any change.
 */

'use strict';

const $ = (id) => document.getElementById(id);

// ── Elements ─────────────────────────────────────────────────────────────────
const enabledChk   = $('enabled');
const speedRange   = $('speed');
const speedVal     = $('speedVal');
const autoScrollChk = $('autoScroll');
const controlsBody = $('controlsBody');
const statusDot    = $('statusDot');
const statusText   = $('statusText');

// ── Load state from storage ──────────────────────────────────────────────────
chrome.storage.local.get(
  { enabled: true, speed: 1.0, autoScroll: false },
  (state) => {
    applyState(state);
    updateStatus(state.enabled);
  }
);

function applyState(state) {
  enabledChk.checked       = !!state.enabled;
  speedRange.value         = state.speed;
  speedVal.textContent     = `${Number(state.speed).toFixed(2).replace(/\.?0+$/, '')}×`;
  autoScrollChk.checked    = !!state.autoScroll;
  controlsBody.classList.toggle('disabled', !state.enabled);
}

function updateStatus(enabled) {
  // Query active Instagram tab to verify content script is alive
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs && tabs[0];
    const onInstagram = tab && tab.url && tab.url.includes('instagram.com');

    if (!enabled) {
      statusDot.className = 'status-dot inactive';
      statusText.textContent = 'Disabled';
      return;
    }
    if (!onInstagram) {
      statusDot.className = 'status-dot';
      statusText.textContent = 'Not on Instagram';
      return;
    }

    // Ping the content script
    chrome.tabs.sendMessage(tab.id, { ibp: true, type: 'PING' }, (resp) => {
      if (chrome.runtime.lastError || !resp) {
        chrome.runtime.sendMessage({ ibp: true, type: 'ENSURE_CONTENT' }, (ensure) => {
          if (chrome.runtime.lastError || !ensure?.ok) {
            statusDot.className = 'status-dot inactive';
            statusText.textContent = 'Content script unavailable';
            return;
          }
          setTimeout(() => updateStatus(enabled), 150);
        });
      } else {
        statusDot.className = 'status-dot active';
        statusText.textContent = `Active · ${resp.videoCount ?? 0} video(s) tracked`;
      }
    });
  });
}

// ── Helpers ──────────────────────────────────────────────────────────────────
function getState() {
  return {
    enabled:    enabledChk.checked,
    speed:      parseFloat(speedRange.value),
    autoScroll: autoScrollChk.checked,
  };
}

function pushState() {
  const state = getState();
  controlsBody.classList.toggle('disabled', !state.enabled);
  updateStatus(state.enabled);
  chrome.runtime.sendMessage({ ibp: true, type: 'STATE_UPDATE', state });
}

// ── Event listeners ──────────────────────────────────────────────────────────
enabledChk.addEventListener('change', pushState);
autoScrollChk.addEventListener('change', pushState);

speedRange.addEventListener('input', () => {
  const v = parseFloat(speedRange.value);
  speedVal.textContent = `${v.toFixed(2).replace(/\.?0+$/, '')}×`;
});
speedRange.addEventListener('change', pushState);

// Keep the popup synchronized when an in-page control changes a preference.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  const current = {};
  for (const key of ['enabled', 'speed', 'autoScroll']) {
    if (changes[key]) current[key] = changes[key].newValue;
  }
  if (Object.keys(current).length) {
    chrome.storage.local.get({ enabled: true, speed: 1, autoScroll: false }, applyState);
  }
});
