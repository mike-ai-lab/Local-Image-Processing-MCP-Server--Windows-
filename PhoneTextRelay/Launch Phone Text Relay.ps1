$ErrorActionPreference = 'SilentlyContinue'
$root = $PSScriptRoot
$py   = 'C:\Users\Administrator\AppData\Local\Programs\Python\Python313\python.exe'
$tray = Join-Path $root 'tray.py'

# Kill ALL existing tray.py instances for this relay (prevents accumulation)
$existing = Get-CimInstance Win32_Process | Where-Object {
    $_.CommandLine -like '*PhoneTextRelay*tray.py*' -or
    $_.CommandLine -like '*PhoneTextRelay*server.py*'
}
foreach ($p in $existing) {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
}

# Brief pause to let ports free up
Start-Sleep -Milliseconds 500

# Launch tray (which manages server.py itself)
Start-Process -FilePath $py `
              -ArgumentList "`"$tray`"" `
              -WorkingDirectory $root `
              -WindowStyle Hidden
