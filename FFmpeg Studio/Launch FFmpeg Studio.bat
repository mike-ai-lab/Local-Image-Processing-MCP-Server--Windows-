@echo off
set ROOT=C:\Users\Administrator\Local Image Processing MCP Server (Windows)\FFmpeg Studio
start "FFmpeg Studio Server" /min pythonw "%ROOT%\server.py"
timeout /t 1 /nobreak >nul
start "" http://127.0.0.1:8765/
