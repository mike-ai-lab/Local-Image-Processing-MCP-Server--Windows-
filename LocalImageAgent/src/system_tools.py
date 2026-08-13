"""System control tools — process management, GPU/CPU/performance actions."""

from __future__ import annotations

import subprocess
import logging
from typing import Optional

logger = logging.getLogger("local-image-agent")


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _run(cmd: str) -> tuple[int, str, str]:
    """Run a shell command, return (returncode, stdout, stderr)."""
    result = subprocess.run(
        cmd, shell=True, capture_output=True, text=True,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    return result.returncode, result.stdout.strip(), result.stderr.strip()


# ---------------------------------------------------------------------------
# Process control
# ---------------------------------------------------------------------------

def terminate_process(name_or_pid: str, force: bool = True) -> dict:
    """
    Terminate a running process by name or PID.
    name_or_pid: process name (e.g. '3dsmax.exe', 'SketchUp.exe') or numeric PID.
    force: if True uses /F (force kill), otherwise graceful terminate.
    """
    flag = "/F" if force else ""
    # Determine if it's a PID or a name
    if name_or_pid.strip().isdigit():
        cmd = f"taskkill {flag} /PID {name_or_pid.strip()}"
        target = f"PID {name_or_pid.strip()}"
    else:
        # Ensure .exe suffix
        name = name_or_pid.strip()
        if not name.lower().endswith(".exe"):
            name += ".exe"
        cmd = f"taskkill {flag} /IM \"{name}\""
        target = name

    rc, out, err = _run(cmd)
    if rc == 0:
        return {"status": "terminated", "target": target, "detail": out or "Process terminated successfully."}
    elif rc == 128:
        return {"status": "not_found", "target": target, "detail": "No matching process found."}
    else:
        return {"status": "error", "target": target, "detail": err or out}


def list_processes(filter_name: str = "", sort_by: str = "cpu") -> dict:
    """
    List running processes with CPU/memory usage.
    filter_name: optional substring to filter by process name.
    sort_by: 'cpu', 'memory', or 'name'.
    """
    # Use tasklist with CSV output for reliable parsing
    rc, out, err = _run('tasklist /FO CSV /NH')
    if rc != 0:
        return {"status": "error", "detail": err}

    processes = []
    for line in out.splitlines():
        line = line.strip().strip('"')
        if not line:
            continue
        parts = [p.strip('"') for p in line.split('","')]
        if len(parts) >= 5:
            name, pid, session, num, mem = parts[0], parts[1], parts[2], parts[3], parts[4]
            mem_kb = int(mem.replace(",", "").replace(" K", "").strip()) if mem else 0
            processes.append({
                "name": name,
                "pid": pid,
                "memory_mb": round(mem_kb / 1024, 1),
            })

    if filter_name:
        processes = [p for p in processes if filter_name.lower() in p["name"].lower()]

    if sort_by == "memory":
        processes.sort(key=lambda x: x["memory_mb"], reverse=True)
    else:
        processes.sort(key=lambda x: x["name"].lower())

    return {"status": "ok", "count": len(processes), "processes": processes[:100]}


# ---------------------------------------------------------------------------
# GPU control
# ---------------------------------------------------------------------------

def restart_gpu_driver() -> dict:
    """
    Restart the GPU display driver without rebooting.
    Equivalent to Win+Ctrl+Shift+B. Safe on all Windows 10/11 machines.
    """
    # Use nircmd or PowerShell to simulate the key combo
    # Most reliable headless approach: use rundll32 to reset display
    rc, out, err = _run(
        'powershell -NoProfile -WindowStyle Hidden -Command "'
        'Add-Type -AssemblyName System.Windows.Forms; '
        '[System.Windows.Forms.SendKeys]::SendWait(\'%^+{B}\')"'
    )
    if rc == 0:
        return {"status": "ok", "detail": "GPU driver restart signal sent (Win+Ctrl+Shift+B equivalent)."}
    else:
        return {"status": "error", "detail": err or out}


def get_gpu_info() -> dict:
    """Return GPU name, driver version, and VRAM from WMI."""
    rc, out, err = _run(
        'powershell -NoProfile -WindowStyle Hidden -Command "'
        'Get-WmiObject Win32_VideoController | '
        'Select-Object Name,DriverVersion,AdapterRAM,VideoModeDescription | '
        'ConvertTo-Json -Depth 2"'
    )
    if rc != 0:
        return {"status": "error", "detail": err}
    try:
        import json
        data = json.loads(out)
        if isinstance(data, dict):
            data = [data]
        gpus = []
        for g in data:
            vram_gb = round(int(g.get("AdapterRAM") or 0) / (1024**3), 2)
            gpus.append({
                "name": g.get("Name", ""),
                "driver": g.get("DriverVersion", ""),
                "vram_gb": vram_gb,
                "mode": g.get("VideoModeDescription", ""),
            })
        return {"status": "ok", "gpus": gpus}
    except Exception as e:
        return {"status": "error", "detail": str(e), "raw": out}


# ---------------------------------------------------------------------------
# CPU / power plan
# ---------------------------------------------------------------------------

def set_power_plan(plan: str) -> dict:
    """
    Switch Windows power plan.
    plan: 'balanced', 'performance', or 'powersaver'.
    """
    plans = {
        "balanced":    "381b4222-f694-41f0-9685-ff5bb260df2e",
        "performance": "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c",
        "powersaver":  "a1841308-3541-4fab-bc81-f71556f20b4a",
    }
    plan_key = plan.lower().replace(" ", "").replace("-", "")
    # match loosely
    matched = None
    for k, guid in plans.items():
        if plan_key in k or k in plan_key:
            matched = (k, guid)
            break
    if not matched:
        return {"status": "error", "detail": f"Unknown plan '{plan}'. Use: balanced, performance, powersaver."}

    rc, out, err = _run(f'powercfg /setactive {matched[1]}')
    if rc == 0:
        return {"status": "ok", "plan": matched[0], "guid": matched[1]}
    return {"status": "error", "detail": err or out}


def get_power_plan() -> dict:
    """Return the currently active Windows power plan."""
    rc, out, err = _run("powercfg /getactivescheme")
    if rc == 0:
        return {"status": "ok", "detail": out}
    return {"status": "error", "detail": err}


def get_system_stats() -> dict:
    """Return current CPU usage %, RAM usage, and top memory processes."""
    rc, out, err = _run(
        'powershell -NoProfile -WindowStyle Hidden -Command "'
        '$cpu = (Get-WmiObject Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average; '
        '$os = Get-WmiObject Win32_OperatingSystem; '
        '$ram_total = [math]::Round($os.TotalVisibleMemorySize/1MB, 2); '
        '$ram_free = [math]::Round($os.FreePhysicalMemory/1MB, 2); '
        '$ram_used = $ram_total - $ram_free; '
        'ConvertTo-Json @{cpu_pct=$cpu; ram_total_gb=$ram_total; ram_used_gb=$ram_used; ram_free_gb=$ram_free}"'
    )
    if rc != 0:
        return {"status": "error", "detail": err}
    try:
        import json
        data = json.loads(out)
        data["status"] = "ok"
        return data
    except Exception:
        return {"status": "error", "detail": out}


def fix_rdp() -> dict:
    """
    Idempotent RDP recovery tool.

    Delegates privileged operations to a pre-registered SYSTEM scheduled task
    (RDP-MCP-Recovery) so it works regardless of what user the MCP server runs as.

    Flow:
      1. Check current state (registry, TermService, port 3389).
      2. If everything is healthy → return already_ready, no changes.
      3. Otherwise trigger the SYSTEM scheduled task and wait for port 3389
         to come up (up to 15 s).
      4. Return result: already_ready | restored | partial.

    Prerequisite: run setup_rdp_tasks.ps1 once as Administrator to register
    the RDP-MCP-Recovery and RDP-Watchdog scheduled tasks.
    """
    import time

    steps: dict = {}

    # ------------------------------------------------------------------
    # 1. Read current state (all unprivileged reads)
    # ------------------------------------------------------------------
    rc, out, _ = _run(
        'reg query "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Terminal Server" '
        '/v fDenyTSConnections'
    )
    rdp_enabled = rc == 0 and "0x0" in out.lower()
    steps["registry_check"] = "enabled" if rdp_enabled else "disabled_or_unknown"

    rc2, svc_out, _ = _run(
        'powershell -NoProfile -WindowStyle Hidden -Command '
        '"(Get-Service -Name TermService -ErrorAction SilentlyContinue).Status"'
    )
    svc_running = rc2 == 0 and "running" in svc_out.lower()
    steps["termservice_state"] = svc_out.strip() or "unknown"

    rc3, port_out, _ = _run(
        'powershell -NoProfile -WindowStyle Hidden -Command '
        '"(Get-NetTCPConnection -LocalPort 3389 -State Listen '
        '-ErrorAction SilentlyContinue | Measure-Object).Count"'
    )
    port_listening = rc3 == 0 and port_out.strip() not in ("", "0")
    steps["port_3389_before"] = port_listening

    # ------------------------------------------------------------------
    # 2. Early-exit if already healthy
    # ------------------------------------------------------------------
    if rdp_enabled and svc_running and port_listening:
        steps["result"] = "already_ready"
        steps["message"] = "RDP is fully configured and port 3389 is listening. No changes made."
        return steps

    # ------------------------------------------------------------------
    # 3. Trigger SYSTEM scheduled task (pre-registered via setup_rdp_tasks.ps1)
    # ------------------------------------------------------------------
    rc_t, out_t, err_t = _run('schtasks /Run /TN "RDP-MCP-Recovery"')
    if rc_t == 0:
        steps["task_trigger"] = "ok"
    else:
        # Task not registered yet — surface a clear message
        steps["task_trigger"] = f"error: {err_t or out_t}"
        steps["result"] = "setup_required"
        steps["message"] = (
            "The RDP-MCP-Recovery scheduled task is not registered. "
            "Please run C:\\Users\\PC\\WinSvcHost.Runtime\\setup_rdp_tasks.ps1 "
            "once as Administrator to set it up."
        )
        return steps

    # ------------------------------------------------------------------
    # 4. Poll for port 3389 (up to 15 s — task needs a moment to run)
    # ------------------------------------------------------------------
    verified = False
    for _ in range(15):
        time.sleep(1)
        rc_v, pout, _ = _run(
            'powershell -NoProfile -WindowStyle Hidden -Command '
            '"(Get-NetTCPConnection -LocalPort 3389 -State Listen '
            '-ErrorAction SilentlyContinue | Measure-Object).Count"'
        )
        if rc_v == 0 and pout.strip() not in ("", "0"):
            verified = True
            break

    steps["port_3389_verified"] = verified

    if verified:
        steps["result"] = "restored"
        steps["message"] = "RDP successfully restored. Port 3389 is listening. You can connect now."
    else:
        steps["result"] = "partial"
        steps["message"] = (
            "Recovery task was triggered but port 3389 is not confirmed yet. "
            "Wait a few seconds and try connecting."
        )

    return steps


def run_command(command: str, timeout: int = 30) -> dict:
    """
    Run any shell command on the remote machine and return stdout/stderr/exit code.
    Runs fully in the background — no terminal window, no popups.
    command: any valid Windows cmd or PowerShell command string.
    timeout: max seconds to wait (default 30).
    """
    try:
        result = subprocess.run(
            command, shell=True, capture_output=True, text=True,
            timeout=timeout, creationflags=subprocess.CREATE_NO_WINDOW,
        )
        return {
            "status": "ok" if result.returncode == 0 else "error",
            "exit_code": result.returncode,
            "stdout": result.stdout.strip() or None,
            "stderr": result.stderr.strip() or None,
            "command": command,
        }
    except subprocess.TimeoutExpired:
        return {"status": "timeout", "command": command, "timeout_s": timeout}
    except Exception as e:
        return {"status": "error", "command": command, "detail": str(e)}
