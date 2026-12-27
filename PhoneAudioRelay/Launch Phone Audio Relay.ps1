$ErrorActionPreference='Stop'
$Root=Split-Path -Parent $PSCommandPath;$Python=Join-Path $Root '.venv\Scripts\python.exe';$Server=Join-Path $Root 'server.py';$Port=8080;$Log=Join-Path $Root 'relay_startup.log';$Err=Join-Path $Root 'relay_startup.log.err'
try{
$admin=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if(-not $admin){Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',$PSCommandPath);exit}
if(-not(Get-NetFirewallRule -DisplayName 'Phone Audio Relay 8080' -ErrorAction SilentlyContinue)){New-NetFirewallRule -DisplayName 'Phone Audio Relay 8080' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8080 -Profile Any|Out-Null}
Get-CimInstance Win32_Process|?{$_.Name -eq 'python.exe' -and $_.CommandLine -like "*$Server*"}|%{Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue}
$env:PYTHONUTF8='1';$env:PYTHONIOENCODING='utf-8';Start-Process $Python -ArgumentList @($Server,'--device','13') -WorkingDirectory $Root -WindowStyle Hidden|Out-Null;Start-Sleep 4
if(-not(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)){throw 'Relay failed to bind port 8080'}
Add-Content $Log "$(Get-Date) Phone Audio Relay READY";Start-Process 'https://127.0.0.1:8080'
}catch{Add-Content $Err "$(Get-Date) START ERROR: $($_.Exception.Message)"}
