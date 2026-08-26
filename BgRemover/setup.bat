@echo off
cd /d "%~dp0"
echo Setting up Background Remover...

python -m venv .venv
if errorlevel 1 (
    echo ERROR: Python not found. Please install Python 3.10+
    pause
    exit /b 1
)

.venv\Scripts\pip.exe install -r requirements.txt -q
if errorlevel 1 (
    echo ERROR: Failed to install dependencies
    pause
    exit /b 1
)

echo.
echo Setup complete! You can now run "BG Remover.bat" to launch the tool.
pause
