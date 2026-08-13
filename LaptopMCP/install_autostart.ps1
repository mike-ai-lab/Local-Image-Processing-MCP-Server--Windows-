# Register LaptopMCP to start automatically at Windows login (Task Scheduler)
$dir    = Split-Path -Parent $MyInvocation.MyCommand.Path
$script = "$dir\tray.ps1"
$psExe  = "C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"
$args   = "-ExecutionPolicy Bypass -WindowStyle Hidden -File `"$script`""

$action  = New-ScheduledTaskAction -Execute $psExe -Argument $args -WorkingDirectory $dir
$trigger = New-ScheduledTaskTrigger -AtLogon
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit 0

Register-ScheduledTask `
    -TaskName   "LaptopMCP" `
    -Action     $action `
    -Trigger    $trigger `
    -Settings   $settings `
    -RunLevel   Highest `
    -Force

Write-Host "Autostart registered. LaptopMCP will start automatically at login."
