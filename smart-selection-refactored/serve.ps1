# serve.ps1 — Launch Selection Studio
# Starts server.py (port 7790) and opens browser automatically.
# If double-click closes instantly, run this instead:
#   python launch.py
# from inside the smart-selection-refactored folder.

$root = $PSScriptRoot
Write-Host "Starting Selection Studio at http://127.0.0.1:7790"
Write-Host "Press Ctrl+C to stop."

if (Get-Command python -ErrorAction SilentlyContinue) {
    python "$root\launch.py"
} else {
    Write-Host "Python not found. Install Python 3.9+ then run: python launch.py"
    pause
}
