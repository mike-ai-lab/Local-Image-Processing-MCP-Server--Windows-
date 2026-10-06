# Instagram Background Playback — Chrome Extension v2

Keeps Instagram videos and Reels playing when the tab is hidden or Chrome is minimized, with optional native-style in-page media controls.

## Installation

1. Open `chrome://extensions`.
2. Enable Developer mode.
3. Click **Load unpacked**.
4. Select this `instagram-background-playback-extension` folder.
5. Open Instagram and play a Reel/video.

After source changes, refresh the extension from `chrome://extensions`. Existing Instagram tabs normally need no page reload for runtime state changes; the extension can bootstrap its content script into an already-open Instagram tab when the popup is opened.

## Popup Controls

Click the extension toolbar icon to open the popup.

- **Background Playback** — master ON/OFF switch.
- **Speed** — 0.25x–3x playback rate.
- **Volume** — controlled by Instagram's native video control; the extension intentionally does not duplicate it.
- **Auto-scroll Reels** — advances to the next Reel when the current Reel ends.

Preferences are stored with `chrome.storage.local` and remain synchronized with the in-page controls.

## In-Page Controls

When enabled, controls appear directly over the active Instagram video/Reel:

- Playback speed selector
- Auto-scroll toggle
- Minimal seek line
- Seek handle appears on hover

Instagram's native volume and play/pause controls are intentionally left untouched.

Controls follow the active video's position and update when Instagram changes Reels, videos, layout, or viewport size.

Disabling the master switch removes the controls immediately and disables the background-playback interception without requiring an Instagram reload. Re-enabling restores them dynamically.

## Background Playback

The page-context script protects against Instagram visibility/focus pauses by:

- spoofing `document.visibilityState` and `document.hidden`
- suppressing visibility/lifecycle events while enabled
- selectively intercepting `HTMLMediaElement.prototype.pause()`
- distinguishing recent user gestures from visibility-related pauses
- guarding dynamically created videos
- monitoring Instagram SPA navigation

Legitimate user pause/play controls remain available.

## Debugging

### Live overlay

On Instagram press **Ctrl+Shift+F9** to toggle the debug overlay.

### Persistent log

Run:

```powershell
python debug_server.py
```

Logs are written continuously to:

`logs\debug.log`

Live PowerShell view:

```powershell
Get-Content logs\debug.log -Wait
```

The extension logs meaningful state transitions, video detection/replacement, control changes, Reel transitions, errors, and lifecycle events. High-frequency `timeupdate` events are not logged individually.

### Chrome DevTools

On Instagram, press F12 and filter the Console for `[IBP-`.

The service worker is `background.js`; inspect it from `chrome://extensions` if needed.

## Validation

Run:

```powershell
python validate.py
```

The validator checks the MV3 manifest, popup/background files, JavaScript syntax, cross-file references, playback interception, state relay, enhancement features, icons, and logging directory. Validation results are appended to `logs\debug.log`.

## Project Structure

```
instagram-background-playback-extension/
├── manifest.json
├── background.js
├── content.js
├── page-context.js
├── popup.html
├── popup.js
├── log_relay.js
├── debug_server.py
├── validate.py
├── generate_icons.py
├── icons/
│   ├── icon16.png
│   ├── icon48.png
│   └── icon128.png
└── logs/
    └── debug.log
```

## Important Runtime Notes

- Live Instagram testing still requires a logged-in Instagram session.
- The extension does not control Windows/device volume.
- Chrome autoplay policy can still prevent a programmatic resume in some edge cases.
- Instagram DOM or media implementation changes may require future selector/interception adjustments.
