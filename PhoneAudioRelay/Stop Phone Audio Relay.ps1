$ErrorActionPreference='SilentlyContinue'
$Server='C:\Users\Administrator\Local Image Processing MCP Server (Windows)\PhoneAudioRelay\server.py'
Get-CimInstance Win32_Process | Where-Object {
    $_.Name -eq 'python.exe' -and $_.CommandLine -like "*$Server*"
} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Write-Host 'Phone Audio Relay stopped.'
