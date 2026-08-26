#Requires -Version 5.1
<# 
  MCP Server Watchdog
  Monitors port 8765 and restarts main_http.py if it stops responding.
  Registers itself as a Task Scheduler task that runs at login + every minute.
  Usage: .\mcp_watchdog.ps1           — start watchdog loop (run once manually)
         .\mcp_watchdog.ps1 -Install  — register as scheduled task
         .\mcp_watchdog.ps1 -Uninstall — remove scheduled task
#>
param(
    [switch]$Install,
    [switch]$Uninstall
)

$Base    = "C:\Users\PC\WinSvcHost.Runtime\LocalImageAgent"
$Python  = "$Base\.venv\Scripts\python.exe"
$Script  = "$Base\src\main_http.py"
$Port    = 8765
$TaskName = "LocalImageAgent-MCP-Watchdog"
$LogFile  = "$Base\mcp_watchdog.log"

function Write-Log($msg) {
    $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    "$ts  $msg" | Tee-Object -FilePath $LogFile -Append | Write-Host
}

# ── Install as scheduled task ─────────────────────────────────────────────────
if ($Install) {
    $action  = New-ScheduledTaskAction `
        -Execute "powershell.exe" `
        -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Base\mcp_watchdog.ps1`""
    $trigger1 = New-ScheduledTaskTrigger -AtLogOn
    $trigger2 = New-ScheduledTaskTrigger -RepetitionInterval (New-TimeSpan -Minutes 1) -Once -At (Get-Date)
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
    $principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -RunLevel Highest

    Register-ScheduledTask -TaskName $TaskName -Action $action `
        -Trigger $trigger1,$trigger2 -Settings $settings `
        -Principal $principal -Force | Out-Null

    Write-Host "[OK] Watchdog registered as scheduled task: $TaskName" -ForegroundColor Green
    Write-Host "     Runs at login + checks every 60 seconds." -ForegroundColor Gray
    exit 0
}

# ── Uninstall ─────────────────────────────────────────────────────────────────
if ($Uninstall) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "[OK] Watchdog task removed." -ForegroundColor Yellow
    exit 0
}

# ── Watchdog loop ─────────────────────────────────────────────────────────────
Write-Log "MCP watchdog started. Monitoring port $Port..."

function Is-McpAlive {
    try {
        $tcp = New-Object System.Net.Sockets.TcpClient
        $tcp.ConnectAsync("127.0.0.1", $Port).Wait(1000) | Out-Null
        $alive = $tcp.Connected
        $tcp.Close()
        return $alive
    } catch { return $false }
}

function Start-McpServer {
    Write-Log "Starting main_http.py on port $Port..."
    Start-Process -FilePath $Python `
        -ArgumentList "-u `"$Script`"" `
        -WorkingDirectory $Base `
        -WindowStyle Hidden
    Start-Sleep -Seconds 5
    if (Is-McpAlive) {
        Write-Log "MCP server started successfully."
    } else {
        Write-Log "WARNING: MCP server may not have started (port $Port not responding yet)."
    }
}

# Initial start if not running
if (-not (Is-McpAlive)) {
    Write-Log "MCP server not found on port $Port — starting..."
    Start-McpServer
}

# Watch loop — check every 30 seconds
while ($true) {
    Start-Sleep -Seconds 30
    if (-not (Is-McpAlive)) {
        Write-Log "MCP server down — restarting..."
        Start-McpServer
    }
}
