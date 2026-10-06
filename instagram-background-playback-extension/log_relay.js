/**
 * Instagram Background Playback — Log Relay Content Script
 *
 * Listens for LOG / LOG_ERROR messages posted by page-context.js and
 * forwards them to the local debug server (python debug_server.py).
 *
 * This script is injected at document_start alongside content.js.
 * The debug server is optional — if it's not running, log lines are
 * silently dropped (no errors shown to the user).
 */

(function () {
  'use strict';

  const DEBUG_SERVER = 'http://localhost:9119/log';
  const PREFIX = '[IBP-relay]';

  function postToServer(line) {
    fetch(DEBUG_SERVER, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ line }),
    }).catch(() => {
      // Server not running — ignore silently
    });
  }

  window.addEventListener('message', (event) => {
    if (
      event.source !== window ||
      !event.data ||
      event.data.source !== 'IBP_PAGE'
    ) {
      return;
    }
    const { type, payload } = event.data;
    if (type === 'LOG' || type === 'LOG_ERROR') {
      postToServer(payload);
    }
  });
})();
