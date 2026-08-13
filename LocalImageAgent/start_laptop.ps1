$env:MCP_NGROK_DOMAIN = "earful-sandal-reoccupy.ngrok-free.dev"
$env:NGROK_AUTHTOKEN  = "3HkdvaWKWXmNyh9KTEC18C5cViA_68HjRPvsBj9cY4YUX5hKG"

$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$python = "$dir\.venv\Scripts\pythonw.exe"

Start-Process $python -ArgumentList "`"$dir\tray.py`"" -WindowStyle Hidden
Write-Host "Laptop MCP server starting on https://earful-sandal-reoccupy.ngrok-free.app/mcp"
