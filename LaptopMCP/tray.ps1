# LaptopMCP launcher — runs server + ngrok silently in background
$dir    = Split-Path -Parent $MyInvocation.MyCommand.Path
$python = "$dir\.venv\Scripts\python.exe"
$server = "$dir\server.py"
$ngrok  = "$dir\ngrok\ngrok.exe"
$token  = "3HkdvaWKWXmNyh9KTEC18C5cViA_68HjRPvsBj9cY4YUX5hKG"
$domain = "earful-sandal-reoccupy.ngrok-free.dev"
$port   = 8766

# Kill anything on port 8766 quietly
try {
    $pids = (netstat -ano 2>$null | Select-String ":$port ") -replace '.*\s+(\d+)$','$1' | Where-Object { $_ -match '^\d+$' } | Select-Object -Unique
    foreach ($p in $pids) { taskkill /F /PID $p 2>$null | Out-Null }
} catch {}

# Auth ngrok quietly
try { & $ngrok config add-authtoken $token 2>&1 | Out-Null } catch {}

# Start server as detached hidden process
$serverProc = Start-Process -FilePath $python -ArgumentList "`"$server`"" -PassThru -WindowStyle Hidden
Write-Host "Server started (PID $($serverProc.Id))"

# Wait up to 20s for port to be ready
$ready = $false
for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep 1
    try {
        $t = New-Object System.Net.Sockets.TcpClient
        $t.Connect("127.0.0.1", $port)
        $t.Close()
        $ready = $true
        break
    } catch {}
}

if (-not $ready) {
    Write-Host "ERROR: server did not come up on port $port"
    exit 1
}

Write-Host "Port $port ready"

# Ensure only one endpoint owns the configured ngrok domain.
Get-Process ngrok -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 500

# Start ngrok as detached hidden process
$ngrokProc = Start-Process -FilePath $ngrok -ArgumentList "http $port --domain=$domain --request-header-add=ngrok-skip-browser-warning:true" -PassThru -WindowStyle Hidden
Write-Host "ngrok started (PID $($ngrokProc.Id))"
Write-Host "MCP URL: https://$domain/mcp"
