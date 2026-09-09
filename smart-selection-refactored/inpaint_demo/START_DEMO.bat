@echo off
echo.
echo  Inpaint Model Demo
echo  ==================
echo.
echo  Checking / installing dependencies...
echo.

cd /d "%~dp0"

:: Use the parent venv if it exists
if exist "..\venv\Scripts\python.exe" (
    set PYTHON=..\venv\Scripts\python.exe
) else if exist "..\\.venv\Scripts\python.exe" (
    set PYTHON=..\.venv\Scripts\python.exe
) else (
    set PYTHON=python
)

:: Install extras (silently skip if already installed)
%PYTHON% -m pip install simple-lama-inpainting opencv-python --quiet

echo.
echo  Starting demo server on http://127.0.0.1:7791
echo  Close this window to stop.
echo.
start "" "http://127.0.0.1:7791"
%PYTHON% server_demo.py
pause
