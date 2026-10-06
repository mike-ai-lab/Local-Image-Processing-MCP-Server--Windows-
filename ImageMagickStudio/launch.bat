@echo off
cd /d "%~dp0"

echo Starting ImageMagick GUI Studio...

REM Check for venv, create if missing
if not exist ".venv\Scripts\python.exe" (
    echo Creating virtual environment...
    python -m venv .venv
    .venv\Scripts\pip install -q flask
)

REM Launch
start "" http://localhost:7890
.venv\Scripts\python server.py
pause
