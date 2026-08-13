---
inclusion: always
---

# User Environment Defaults

## Output File Location
When the user does not specify an output path, always default to:
-`C:\Users\PC\WinSvcHost.Runtime\LocalImageAgent`
- Never use `C:\Users\Public`, temp folders, Desktop, or working directory

## User Paths
- Desktop: `C:\Users\PC\Desktop`
- Downloads: `C:\Users\PC\Downloads`
- Current user home: `C:\Users\PC`

## MCP Server
- `local-image-agent` connects to the NVIDIA PC (DESKTOP-46ILDOE) via `https://pectin-parting-caution.ngrok-free.dev/mcp`
- `local-image-agent-laptop` connects to this HP laptop via `https://earful-sandal-reoccupy.ngrok-free.dev/mcp`
- The NVIDIA PC runs SketchUp, 3ds Max, V-Ray — all remote tool calls go there via `local-image-agent`
- Always use MCP tools for remote file operations, image processing, and system tasks — never suggest the user run commands manually on the remote machine
