"""
COM bridge to AutoCAD via pywin32.

Connects to a running AutoCAD instance using Windows COM automation.
No plugin required — AutoCAD registers 'AutoCAD.Application' on install.

Usage:
    from autocad_bridge import run_lisp, get_document, AutoCADNotRunning
"""

from __future__ import annotations

import logging
import time
from typing import Any

logger = logging.getLogger("local-image-agent")

# Lazy imports — only loaded when first used
_pythoncom = None
_win32com  = None


def _ensure_imports():
    global _pythoncom, _win32com
    if _win32com is None:
        try:
            import pythoncom
            import win32com.client
            _pythoncom = pythoncom
            _win32com  = win32com
        except ImportError as e:
            raise AutoCADNotRunning(
                "pywin32 is not installed. Run: pip install pywin32"
            ) from e


class AutoCADNotRunning(RuntimeError):
    """Raised when AutoCAD cannot be reached via COM."""


class AutoCADError(RuntimeError):
    """Raised when an AutoCAD COM operation fails."""


# ---------------------------------------------------------------------------
# COM connection
# ---------------------------------------------------------------------------

def _get_app():
    """Return the running AutoCAD Application COM object."""
    _ensure_imports()
    try:
        # GetActiveObject connects to an already-running instance
        app = _win32com.client.GetActiveObject("AutoCAD.Application")
        return app
    except _pythoncom.com_error as e:
        raise AutoCADNotRunning(
            "AutoCAD is not running or COM connection failed. "
            "Make sure AutoCAD Architecture 2027 is open with a drawing loaded. "
            f"COM error: {e}"
        ) from e


def get_document():
    """Return the active AutoCAD document."""
    app = _get_app()
    try:
        doc = app.ActiveDocument
        if doc is None:
            raise AutoCADError("No active document found. Open or create a drawing first.")
        return doc
    except _pythoncom.com_error as e:
        raise AutoCADError(f"Failed to get active document: {e}") from e


def is_running() -> bool:
    """Return True if AutoCAD is reachable via COM."""
    try:
        _get_app()
        return True
    except (AutoCADNotRunning, Exception):
        return False


# ---------------------------------------------------------------------------
# LISP execution — equivalent of eval_ruby in the SketchUp bridge
# ---------------------------------------------------------------------------

def run_lisp(lisp_expr: str, timeout: float = 30.0) -> Any:
    """
    Execute an AutoLISP expression in AutoCAD.

    Strategy:
    - (getvar "X") patterns → use doc.GetVariable() directly, returns actual value
    - (setvar "X" val) patterns → use doc.SetVariable() directly
    - (+ 1 2), (defun ...) and all other forms → SendCommand via command line
      (return value not capturable via COM — AutoCAD doesn't expose Eval)

    Examples:
        run_lisp('(getvar "CLAYER")')       → {"result": "0", "status": "ok"}
        run_lisp('(setvar "OSMODE" 0)')     → {"result": 0, "status": "ok"}
        run_lisp('(command "._ZOOM" "E")') → {"status": "sent", ...}
    """
    _ensure_imports()
    doc = get_document()

    expr = lisp_expr.strip()

    # Fast path: (getvar "VARNAME") — use GetVariable directly
    import re
    getvar_match = re.match(r'^\(getvar\s+"([^"]+)"\s*\)$', expr, re.IGNORECASE)
    if getvar_match:
        varname = getvar_match.group(1)
        try:
            val = doc.GetVariable(varname)
            # Normalize COM variants
            if hasattr(val, '__iter__') and not isinstance(val, str):
                val = list(val)
            return {"status": "ok", "expression": expr, "result": val}
        except Exception as e:
            raise AutoCADError(f"GetVariable '{varname}' failed: {e}") from e

    # Fast path: (setvar "VARNAME" value) — use SetVariable directly
    setvar_match = re.match(r'^\(setvar\s+"([^"]+)"\s+(.+)\)\s*$', expr, re.IGNORECASE)
    if setvar_match:
        varname = setvar_match.group(1)
        raw_val = setvar_match.group(2).strip()
        # Parse value: number or string
        try:
            if raw_val.startswith('"') and raw_val.endswith('"'):
                val = raw_val[1:-1]
            elif '.' in raw_val:
                val = float(raw_val)
            else:
                val = int(raw_val)
            doc.SetVariable(varname, val)
            return {"status": "ok", "expression": expr, "result": val}
        except Exception as e:
            raise AutoCADError(f"SetVariable '{varname}' failed: {e}") from e

    # General LISP: send via command line (no return value capture possible via COM)
    try:
        doc.SendCommand(expr + '\n')
        time.sleep(0.15)
        return {
            "status": "sent",
            "expression": expr,
            "note": "Sent to AutoCAD command line. Return value not capturable via COM for general LISP. Use (getvar ...) / (setvar ...) forms for readable results.",
        }
    except _pythoncom.com_error as e:
        raise AutoCADError(f"SendCommand failed: {e}") from e


# ---------------------------------------------------------------------------
# Coordinate helper — AutoCAD COM uses VARIANT arrays for points
# ---------------------------------------------------------------------------

def make_point(x: float, y: float, z: float = 0.0):
    """Create a VARIANT point array for AutoCAD COM calls."""
    _ensure_imports()
    import array
    pt = _win32com.client.VARIANT(
        _pythoncom.VT_ARRAY | _pythoncom.VT_R8,
        array.array("d", [float(x), float(y), float(z)])
    )
    return pt


def point_to_list(pt) -> list[float]:
    """Convert a COM point variant/tuple to a plain [x, y, z] list."""
    try:
        return [float(pt[0]), float(pt[1]), float(pt[2])]
    except (TypeError, IndexError):
        return [0.0, 0.0, 0.0]
