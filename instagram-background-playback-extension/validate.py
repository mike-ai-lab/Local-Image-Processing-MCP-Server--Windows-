"""
Instagram Background Playback — Local Validation Script
=========================================================
Validates the extension without needing a running Chrome instance.
Checks:
  1. File structure completeness
  2. manifest.json schema validity
  3. JavaScript syntax (via node if available, else regex heuristics)
  4. web_accessible_resources correctness
  5. content_scripts run_at setting
  6. Icon files present and non-zero
  7. No broken cross-file references
  8. Log directory exists
"""
import json, os, sys, subprocess, re

ROOT = os.path.dirname(os.path.abspath(__file__))
LOG_PATH = os.path.join(ROOT, 'logs', 'debug.log')
PASS = '  ✓'
FAIL = '  ✗'
WARN = '  ⚠'

errors = []
warnings = []

def ok(msg):   print(f'{PASS} {msg}')
def fail(msg): print(f'{FAIL} {msg}'); errors.append(msg)
def warn(msg): print(f'{WARN} {msg}'); warnings.append(msg)

# ── 1. Required files ─────────────────────────────────────────────────────
REQUIRED_FILES = [
    'manifest.json',
    'background.js',
    'popup.html',
    'popup.js',
    'content.js',
    'page-context.js',
    'log_relay.js',
    'icons/icon16.png',
    'icons/icon48.png',
    'icons/icon128.png',
    'logs',
]

print('\n── 1. File structure ────────────────────────────────────────────────')
for rel in REQUIRED_FILES:
    path = os.path.join(ROOT, rel)
    if os.path.exists(path):
        ok(rel)
    else:
        fail(f'Missing: {rel}')

# ── 2. Icon file sizes ────────────────────────────────────────────────────
print('\n── 2. Icon sizes ────────────────────────────────────────────────────')
for name in ('icon16.png', 'icon48.png', 'icon128.png'):
    p = os.path.join(ROOT, 'icons', name)
    if os.path.exists(p):
        size = os.path.getsize(p)
        if size > 10:
            ok(f'{name} ({size} bytes)')
        else:
            fail(f'{name} is too small ({size} bytes) — likely corrupt')

# ── 3. manifest.json ──────────────────────────────────────────────────────
print('\n── 3. manifest.json ─────────────────────────────────────────────────')
manifest_path = os.path.join(ROOT, 'manifest.json')
try:
    with open(manifest_path, encoding='utf-8') as f:
        manifest = json.load(f)
    ok('Valid JSON')
except Exception as e:
    fail(f'manifest.json parse error: {e}')
    manifest = {}

if manifest.get('manifest_version') == 3:
    ok('manifest_version = 3')
else:
    fail(f'manifest_version should be 3, got: {manifest.get("manifest_version")}')

if 'https://www.instagram.com/*' in manifest.get('host_permissions', []):
    ok('host_permissions includes instagram.com')
else:
    fail('Missing host_permission for https://www.instagram.com/*')

cs_list = manifest.get('content_scripts', [])
if cs_list:
    cs = cs_list[0]
    if cs.get('run_at') == 'document_start':
        ok('content_script run_at = document_start')
    else:
        fail(f'content_script run_at should be document_start, got: {cs.get("run_at")}')
    for js_file in cs.get('js', []):
        p = os.path.join(ROOT, js_file)
        if os.path.exists(p):
            ok(f'content_script JS file exists: {js_file}')
        else:
            fail(f'content_script JS file missing: {js_file}')
else:
    fail('No content_scripts defined in manifest')

war = manifest.get('web_accessible_resources', [])
pc_accessible = any(
    'page-context.js' in entry.get('resources', [])
    for entry in war
)
if pc_accessible:
    ok('page-context.js is in web_accessible_resources')
else:
    fail('page-context.js not found in web_accessible_resources')

# ── 4. JavaScript syntax via Node.js ─────────────────────────────────────
print('\n── 4. JavaScript syntax ─────────────────────────────────────────────')
JS_FILES = ['background.js', 'content.js', 'page-context.js', 'popup.js', 'log_relay.js']

node_available = False
try:
    result = subprocess.run(['node', '--version'], capture_output=True, text=True, timeout=5)
    if result.returncode == 0:
        node_available = True
        ok(f'Node.js available: {result.stdout.strip()}')
except Exception:
    warn('Node.js not found — falling back to heuristic syntax check')

for js_file in JS_FILES:
    path = os.path.join(ROOT, js_file)
    if not os.path.exists(path):
        continue
    if node_available:
        r = subprocess.run(
            ['node', '--check', path],
            capture_output=True, text=True, timeout=10
        )
        if r.returncode == 0:
            ok(f'{js_file}: syntax OK')
        else:
            fail(f'{js_file}: syntax error — {r.stderr.strip()}')
    else:
        # Heuristic: count braces/brackets
        with open(path, encoding='utf-8') as f:
            src = f.read()
        opens  = src.count('{') + src.count('(') + src.count('[')
        closes = src.count('}') + src.count(')') + src.count(']')
        diff = abs(opens - closes)
        if diff <= 2:  # Allow 1–2 off for template literals
            ok(f'{js_file}: brace balance OK (diff={diff})')
        else:
            warn(f'{js_file}: brace imbalance detected (diff={diff}) — install Node.js for accurate check')

# ── 5. Cross-file references ──────────────────────────────────────────────
print('\n── 5. Cross-file references ─────────────────────────────────────────')
content_path = os.path.join(ROOT, 'content.js')
if os.path.exists(content_path):
    with open(content_path, encoding='utf-8') as f:
        content_src = f.read()
    if 'page-context.js' in content_src:
        ok('content.js references page-context.js')
    else:
        fail('content.js does not reference page-context.js')
    if 'chrome.runtime.getURL' in content_src:
        ok('content.js uses chrome.runtime.getURL for injection')
    else:
        fail('content.js does not use chrome.runtime.getURL')

page_path = os.path.join(ROOT, 'page-context.js')
if os.path.exists(page_path):
    with open(page_path, encoding='utf-8') as f:
        page_src = f.read()
    checks = [
        ('visibilityState',       'Spoof visibilityState'),
        ('document.hidden',       'Spoof document.hidden'),
        ('visibilitychange',      'Suppress visibilitychange'),
        ('HTMLMediaElement.prototype.pause', 'Wrap pause()'),
        ('MutationObserver',      'MutationObserver for dynamic videos'),
        ('pushState',             'SPA navigation watcher'),
        ('__IBP_ACTIVE',          'Duplicate-init guard'),
    ]
    for token, desc in checks:
        if token in page_src:
            ok(f'page-context.js: {desc}')
        else:
            fail(f'page-context.js: MISSING — {desc} (token: {token})')

# ── 5b. Enhancement integration checks ───────────────────────────────────
print('\n── 5b. Enhancement integration ─────────────────────────────────────')
for rel in ('background.js', 'popup.html', 'popup.js'):
    if os.path.exists(os.path.join(ROOT, rel)):
        ok(f'{rel}: present')
    else:
        fail(f'{rel}: missing')
for token, desc in [
    ('STATE_FROM_PAGE', 'page preference relay'),
    ('ENSURE_CONTENT', 'no-reload content bootstrap'),
    ('chrome.storage', 'persistent preference storage'),
    ('playbackRate', 'speed control'),
    ('currentTime', 'seek control'),
    ('Instagram owns volume', 'Instagram-native volume retained; no duplicate extension volume'),
    ('scrollToNextReel', 'auto-scroll control'),
]:
    if token in (page_src if os.path.exists(page_path) else '') or token in (open(os.path.join(ROOT, 'background.js'), encoding='utf-8').read() if os.path.exists(os.path.join(ROOT, 'background.js')) else '') or token in (open(os.path.join(ROOT, 'content.js'), encoding='utf-8').read() if os.path.exists(os.path.join(ROOT, 'content.js')) else ''):
        ok(f'integration: {desc}')
    else:
        fail(f'integration: MISSING — {desc} ({token})')

# ── 6. Logs directory ─────────────────────────────────────────────────────
print('\n── 6. Logs directory ────────────────────────────────────────────────')
logs_dir = os.path.join(ROOT, 'logs')
if os.path.isdir(logs_dir):
    ok(f'logs/ directory exists: {logs_dir}')
else:
    os.makedirs(logs_dir, exist_ok=True)
    ok(f'logs/ directory created: {logs_dir}')

# ── Summary ───────────────────────────────────────────────────────────────
print('\n── Summary ──────────────────────────────────────────────────────────')
if errors:
    print(f'  {len(errors)} ERROR(S):')
    for e in errors:
        print(f'    ✗ {e}')
else:
    print('  All checks passed — extension is structurally valid.')

if warnings:
    print(f'  {len(warnings)} WARNING(S):')
    for w in warnings:
        print(f'    ⚠ {w}')

# Write validation result to debug.log
os.makedirs(os.path.dirname(LOG_PATH), exist_ok=True)
import datetime
with open(LOG_PATH, 'a', encoding='utf-8') as f:
    ts = datetime.datetime.now().isoformat()
    f.write(f'\n{ts} [VALIDATE] ==== Validation Run ====\n')
    f.write(f'{ts} [VALIDATE] Errors:   {len(errors)}\n')
    f.write(f'{ts} [VALIDATE] Warnings: {len(warnings)}\n')
    for e in errors:
        f.write(f'{ts} [VALIDATE] ERROR: {e}\n')
    for w in warnings:
        f.write(f'{ts} [VALIDATE] WARN: {w}\n')
    f.write(f'{ts} [VALIDATE] Result: {"FAIL" if errors else "PASS"}\n')

print(f'\n  Validation log written to: {LOG_PATH}')
sys.exit(1 if errors else 0)
