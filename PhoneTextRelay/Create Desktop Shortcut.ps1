# Creates (or replaces) the desktop shortcut pointing to the silent VBS launcher
$vbs     = Join-Path $PSScriptRoot 'Launch Phone Text Relay Silent.vbs'
$desktop = [Environment]::GetFolderPath('Desktop')
$lnk     = Join-Path $desktop 'Phone Text Relay.lnk'

$wsh     = New-Object -ComObject WScript.Shell
$sc      = $wsh.CreateShortcut($lnk)
$sc.TargetPath       = 'wscript.exe'
$sc.Arguments        = "`"$vbs`""
$sc.WorkingDirectory = $PSScriptRoot
$sc.Description      = 'Phone Text Relay'
$sc.WindowStyle      = 7   # minimized / no window
$sc.Save()

Write-Host "Shortcut created: $lnk"
