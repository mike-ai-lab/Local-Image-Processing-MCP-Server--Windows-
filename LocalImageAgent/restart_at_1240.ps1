#Requires -Version 5.1
# Schedules a one-time restart of LocalImageAgent at 12:40 PM today.
# Run this script once — it registers the task and exits.

$ScriptDir  = Split-Path -Parent $MyInvocation.MyCommand.Path
$StartScript = Join-Path $ScriptDir "start.ps1"
$TaskName    = "LocalImageAgent_Restart_1240"

# Remove any previous instance of the task
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue

# Build the trigger: today at 12:40 PM, run once
$today   = (Get-Date).Date
$trigger = New-ScheduledTaskTrigger -Once -At ($today.AddHours(12).AddMinutes(40))

# The action: kill existing processes then launch start.ps1
$action = New-ScheduledTaskAction `
    -Execute "powershell.exe" `
    -Argument "-ExecutionPolicy Bypass -WindowStyle Hidden -Command `"Stop-Process -Name python,pythonw,ngrok -Force -ErrorAction SilentlyContinue; Start-Sleep 2; & '$StartScript'`""

# Run as current user with highest privileges
$principal = New-ScheduledTaskPrincipal `
    -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) `
    -RunLevel Highest

$settings = New-ScheduledTaskSettingsSet `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 5) `
    -DeleteExpiredTaskAfter (New-TimeSpan -Minutes 10)

Register-ScheduledTask `
    -TaskName  $TaskName `
    -Trigger   $trigger `
    -Action    $action `
    -Principal $principal `
    -Settings  $settings `
    -Force | Out-Null

Write-Host "Restart scheduled for 12:40 PM today (task: $TaskName)" -ForegroundColor Green
