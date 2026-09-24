@echo off
echo Killing all python processes on port 8766...
for /f "tokens=5" %%a in ('netstat -ano ^| findstr :8766') do (
    echo Killing PID %%a
    taskkill /F /PID %%a 2>nul
)

echo Killing any stray python/ngrok processes...
taskkill /F /IM python.exe 2>nul
taskkill /F /IM ngrok.exe 2>nul

timeout /t 2 /nobreak >nul

echo Clearing Python cache...
for /d /r "C:\Users\PC\WinSvcHost.Runtime\LocalImageAgent\LaptopMCP" %%d in (__pycache__) do (
    if exist "%%d" rmdir /s /q "%%d"
)

echo Done. Now restart the tray app manually.
pause
