@echo off
echo Starting Selection Studio...
python "%~dp0launch.py"
if errorlevel 1 (
    echo.
    echo ERROR: Python not found or server failed to start.
    echo Make sure Python 3.9+ is installed and run:
    echo   pip install flask flask-cors rembg onnxruntime pillow
    pause
)
