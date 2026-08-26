@echo off
cd /d "%~dp0"
echo Starting Background Studio...
.venv\Scripts\python.exe app.py
if errorlevel 1 (
    echo.
    echo ERROR: Server failed to start. Check above for details.
    pause
)
