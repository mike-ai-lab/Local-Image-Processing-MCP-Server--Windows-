@echo off
setlocal
cd /d "%~dp0"
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"
set "PYTHON=%~dp0.venv\Scripts\python.exe"
set "SERVER=%~dp0server.py"
set "LOG=%~dp0relay_bat.log"
set "ERR=%~dp0relay_bat.err"
if not exist "%PYTHON%" goto NO_PYTHON
for /f "tokens=5" %%P in ('netstat -ano ^| findstr ":8080 .*LISTENING"') do taskkill /PID %%P /F >nul 2>&1
start "Phone Audio Relay" /b "%PYTHON%" "%SERVER%" --device 13 1>>"%LOG%" 2>>"%ERR%"
set /a N=0
:WAIT
set /a N+=1
netstat -ano | findstr ":8080 .*LISTENING" >nul
if %ERRORLEVEL%==0 goto READY
if %N% GEQ 10 goto FAIL
timeout /t 1 /nobreak >nul
goto WAIT
:READY
echo %date% %time% Phone Audio Relay READY>>"%LOG%"
start "" "https://127.0.0.1:8080"
exit /b 0
:FAIL
echo %date% %time% ERROR: Relay failed to bind port 8080>>"%ERR%"
exit /b 2
:NO_PYTHON
echo %date% %time% ERROR: Python not found: %PYTHON%>>"%ERR%"
exit /b 1

