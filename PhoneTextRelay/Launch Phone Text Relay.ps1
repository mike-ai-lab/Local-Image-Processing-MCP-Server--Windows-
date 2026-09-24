$ErrorActionPreference='SilentlyContinue'
$root=$PSScriptRoot
$py='C:\Users\Administrator\AppData\Local\Programs\Python\Python313\python.exe'
$server=Join-Path $root 'server.py'
$url='http://127.0.0.1:8764/'
$p=Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*PhoneTextRelay*server.py*' } | Select-Object -First 1
if (-not $p) { Start-Process -FilePath $py -ArgumentList ('"' + $server + '"') -WorkingDirectory $root -WindowStyle Hidden }
Start-Sleep -Milliseconds 800
Start-Process $url
