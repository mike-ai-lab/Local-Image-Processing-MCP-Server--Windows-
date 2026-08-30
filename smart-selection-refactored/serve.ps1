# serve.ps1 — Start a local HTTP server for smart-selection-refactored
# Required because ES modules and external Web Workers don't work over file://
# Run this from inside the smart-selection-refactored\ folder.
# Then open http://localhost:8080 in your browser.
#
# LAUNCH STEPS:
#   1. Open PowerShell
#   2. cd to this folder
#   3. Run:  python -m http.server 8080
#   4. Open: http://localhost:8080
#   (Or just run this script — it does the same thing)

$port = 8080
$root = $PSScriptRoot

Write-Host "Starting server at http://localhost:$port"
Write-Host "Press Ctrl+C to stop."

if (Get-Command python -ErrorAction SilentlyContinue) {
    python -m http.server $port --directory $root
} elseif (Get-Command python3 -ErrorAction SilentlyContinue) {
    python3 -m http.server $port --directory $root
} else {
    Write-Host "Python not found. Install Python or run: npx serve . -l $port"
}
