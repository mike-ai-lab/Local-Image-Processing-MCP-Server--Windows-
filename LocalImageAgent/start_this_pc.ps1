#Requires -Version 5.1
# Launcher for this machine (HP laptop / Administrator)
# Uses a separate ngrok domain from the NVIDIA PC

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PythonExe = Join-Path $ScriptDir ".venv\Scripts\pythonw.exe"
$TrayPy    = Join-Path $ScriptDir "tray.py"
$NgrokExe  = Join-Path $ScriptDir "ngrok\ngrok.exe"
$Domain    = "earful-sandal-reoccupy.ngrok-free.dev"
$AuthToken = "3HkdvaWKWXmNyh9KTEC18C5cViA_68HjRPvsBj9cY4YUX5hKGh"

Write-Host ""
Write-Host "  LocalImageAgent — This PC (HP Laptop)" -ForegroundColor Cyan
Write-Host "  MCP URL: https://$Domain/mcp" -ForegroundColor Green
Write-Host ""

# Save authtoken for this machine's ngrok config
& $NgrokExe config add-authtoken $AuthToken | Out-Null

# Kill any existing server/ngrok on this machine
Stop-Process -Name "python","pythonw","ngrok" -Force -ErrorAction SilentlyContinue
Start-Sleep 1

# Set domain env var so tray.py picks it up
$env:MCP_NGROK_DOMAIN = $Domain

# Start headless
Start-Process $PythonExe -ArgumentList "`"$TrayPy`"" -WindowStyle Hidden

Write-Host "  Server starting... MCP will be live at:" -ForegroundColor DarkGray
Write-Host "  https://$Domain/mcp" -ForegroundColor Green
Write-Host ""
