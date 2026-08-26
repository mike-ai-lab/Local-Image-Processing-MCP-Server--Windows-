"""
TCP bridge to the 3ds Max MAXScript MCP server.

Protocol: newline-delimited JSON (same as SketchUp bridge).
  → Send: {"jsonrpc":"2.0","method":"...","params":{...},"id":1}\n
  ← Recv: {"jsonrpc":"2.0","id":1,"result":...}\n

The MAXScript server must be loaded in 3ds Max:
  Drag mcp_bridge.ms into the viewport, or run:
  fileIn @"C:\\path\\to\\3dsmax_extension\\mcp_bridge.ms"
"""

from __future__ import annotations

import json
import logging
import socket
import time
from typing import Any

logger = logging.getLogger("local-image-agent")

MAX_HOST        = "127.0.0.1"
MAX_PORT        = 9877
CONNECT_TIMEOUT = 10.0
RECV_TIMEOUT    = 120.0
MAX_RETRIES     = 1


class MaxNotRunning(RuntimeError):
    """Raised when 3ds Max bridge is not reachable."""


class MaxError(RuntimeError):
    """Raised when the MAXScript side returns an error."""


def _new_connection() -> socket.socket:
    try:
        sock = socket.create_connection((MAX_HOST, MAX_PORT), timeout=CONNECT_TIMEOUT)
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        return sock
    except (ConnectionRefusedError, OSError) as exc:
        raise MaxNotRunning(
            f"Cannot connect to 3ds Max on {MAX_HOST}:{MAX_PORT}. "
            "Make sure 3ds Max is open and the MCP bridge is loaded "
            "(run fileIn on mcp_bridge.ms, or drag it into the viewport)."
        ) from exc


def _receive_response(sock: socket.socket, timeout: float) -> dict:
    sock.settimeout(timeout)
    buf = b""
    while True:
        try:
            chunk = sock.recv(65536)
            if not chunk:
                break
            buf += chunk
            while b"\n" in buf:
                line, buf = buf.split(b"\n", 1)
                line = line.strip()
                if not line:
                    continue
                try:
                    return json.loads(line.decode("utf-8"))
                except json.JSONDecodeError:
                    continue
        except socket.timeout:
            break
        except (ConnectionError, OSError) as e:
            raise MaxError(f"Connection error: {e}") from e

    for line in buf.split(b"\n"):
        line = line.strip()
        if not line:
            continue
        try:
            return json.loads(line.decode("utf-8"))
        except json.JSONDecodeError:
            pass

    raise MaxError("No valid JSON response received from 3ds Max.")


def _send_command(method: str, params: dict | None = None,
                  timeout: float = RECV_TIMEOUT) -> Any:
    request = {"jsonrpc": "2.0", "method": method, "params": params or {}, "id": 1}
    payload = (json.dumps(request) + "\n").encode("utf-8")
    last_exc: Exception | None = None

    for attempt in range(MAX_RETRIES + 1):
        sock = None
        try:
            sock = _new_connection()
            sock.sendall(payload)
            response = _receive_response(sock, RECV_TIMEOUT)

            if "error" in response:
                err = response["error"]
                raise MaxError(f"3ds Max error: {err.get('message', err)}")

            return response.get("result")

        except MaxNotRunning:
            raise
        except MaxError:
            raise
        except Exception as exc:
            last_exc = exc
            logger.warning("3ds Max bridge error (attempt %d/%d): %s",
                           attempt + 1, MAX_RETRIES + 1, exc)
            if attempt < MAX_RETRIES:
                time.sleep(0.5)
        finally:
            if sock:
                try:
                    sock.close()
                except Exception:
                    pass

    raise MaxError(f"Failed after {MAX_RETRIES + 1} attempts: {last_exc}")


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def run_maxscript(code: str, timeout: float = RECV_TIMEOUT) -> Any:
    """Execute arbitrary MAXScript in 3ds Max. Returns raw result."""
    return _send_command("eval_ms", {"code": code}, timeout=timeout)


def run_maxscript_json(expression: str, timeout: float = RECV_TIMEOUT) -> Any:
    """
    Execute MAXScript that returns a JSON string, parse it back in Python.
    Wrap your result in a JSON string on the MAXScript side using:
      "{\"key\":\"value\"}"
    Or use the helper: MCPBridge._toJson value
    """
    raw = run_maxscript(expression, timeout=timeout)
    if isinstance(raw, str):
        stripped = raw.strip()
        if stripped.startswith("{") or stripped.startswith("["):
            try:
                parsed = json.loads(stripped)
                if isinstance(parsed, dict) and "ms_error" in parsed:
                    raise MaxError(f"MAXScript error: {parsed.get('message', parsed)}")
                return parsed
            except json.JSONDecodeError:
                pass
    return raw


def send_named_command(name: str, arguments: dict | None = None,
                       timeout: float = RECV_TIMEOUT) -> Any:
    return _send_command("tools/call",
                         {"name": name, "arguments": arguments or {}},
                         timeout=timeout)


def is_running() -> bool:
    try:
        sock = socket.create_connection((MAX_HOST, MAX_PORT), timeout=CONNECT_TIMEOUT)
        sock.close()
        return True
    except OSError:
        return False
