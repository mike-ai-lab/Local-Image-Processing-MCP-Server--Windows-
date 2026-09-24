"""
High-level AutoCAD operations via COM.

All functions return plain dicts — JSON-serialisable, no COM objects escape.
Mirrors the structure of sketchup_process.py.
"""

from __future__ import annotations

import logging
from typing import Any

from autocad_bridge import (
    get_document, make_point, point_to_list,
    run_lisp as _bridge_run_lisp,
    AutoCADNotRunning, AutoCADError,
)

logger = logging.getLogger("local-image-agent")


# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------

def _safe_str(val) -> str:
    try:
        return str(val) if val is not None else ""
    except Exception:
        return ""


def _safe_float(val, default=0.0) -> float:
    try:
        return float(val)
    except (TypeError, ValueError):
        return default


def _entity_type(e) -> str:
    try:
        return str(e.ObjectName)
    except Exception:
        return "Unknown"


def _entity_to_dict(e) -> dict:
    """Convert a modelspace entity to a plain dict with common properties."""
    info: dict[str, Any] = {
        "handle": _safe_str(getattr(e, "Handle", None)),
        "type":   _entity_type(e),
        "layer":  _safe_str(getattr(e, "Layer", None)),
        "color":  int(getattr(e, "Color", 256)),  # 256 = BYLAYER
        "linetype": _safe_str(getattr(e, "Linetype", None)),
        "visible": bool(getattr(e, "Visible", True)),
    }

    obj_name = _entity_type(e)

    # Geometry-specific properties
    try:
        if "Line" in obj_name and "Poly" not in obj_name:
            info["start"] = point_to_list(e.StartPoint)
            info["end"]   = point_to_list(e.EndPoint)
            info["length"] = round(_safe_float(e.Length), 4)

        elif "Polyline" in obj_name or "LWPolyline" in obj_name:
            info["length"] = round(_safe_float(getattr(e, "Length", 0)), 4)
            info["closed"] = bool(getattr(e, "Closed", False))
            info["area"]   = round(_safe_float(getattr(e, "Area", 0)), 4)

        elif "Circle" in obj_name:
            info["center"] = point_to_list(e.Center)
            info["radius"] = round(_safe_float(e.Radius), 4)
            info["area"]   = round(_safe_float(e.Area), 4)

        elif "Arc" in obj_name:
            info["center"]      = point_to_list(e.Center)
            info["radius"]      = round(_safe_float(e.Radius), 4)
            info["start_angle"] = round(_safe_float(e.StartAngle), 4)
            info["end_angle"]   = round(_safe_float(e.EndAngle), 4)

        elif "Text" in obj_name or "MText" in obj_name:
            info["text"]     = _safe_str(getattr(e, "TextString", None))
            info["height"]   = round(_safe_float(getattr(e, "Height", 0)), 4)
            try:
                info["position"] = point_to_list(e.InsertionPoint)
            except Exception:
                pass

        elif "Insert" in obj_name:  # Block reference
            info["block_name"] = _safe_str(getattr(e, "Name", None))
            info["position"]   = point_to_list(e.InsertionPoint)
            info["x_scale"]    = round(_safe_float(getattr(e, "XScaleFactor", 1)), 4)
            info["y_scale"]    = round(_safe_float(getattr(e, "YScaleFactor", 1)), 4)
            info["rotation"]   = round(_safe_float(getattr(e, "Rotation", 0)), 4)
            # Read block attributes
            try:
                attrs = {}
                for attr in e.GetAttributes():
                    attrs[_safe_str(attr.TagString)] = _safe_str(attr.TextString)
                if attrs:
                    info["attributes"] = attrs
            except Exception:
                pass

        elif "Hatch" in obj_name:
            info["pattern_name"] = _safe_str(getattr(e, "PatternName", None))
            info["area"]         = round(_safe_float(getattr(e, "Area", 0)), 4)

        elif "Dimension" in obj_name:
            info["measurement"] = round(_safe_float(getattr(e, "Measurement", 0)), 4)
            info["text"]        = _safe_str(getattr(e, "DimensionText", None))

        elif "Ellipse" in obj_name:
            info["center"]     = point_to_list(e.Center)
            info["area"]       = round(_safe_float(getattr(e, "Area", 0)), 4)

        elif "Spline" in obj_name:
            info["degree"]     = int(getattr(e, "Degree", 0))
            info["closed"]     = bool(getattr(e, "Closed", False))

        # AEC / AutoCAD Architecture objects
        elif "AecDb" in obj_name or "AecArch" in obj_name:
            info["aec_type"] = obj_name
            try:
                info["description"] = _safe_str(getattr(e, "Description", None))
            except Exception:
                pass

    except Exception as ex:
        info["_parse_note"] = f"partial: {ex}"

    return info


# ---------------------------------------------------------------------------
# get_drawing_info — full scene snapshot
# ---------------------------------------------------------------------------

def get_drawing_info(max_entities: int = 500) -> dict[str, Any]:
    """
    Return a complete snapshot of the active drawing:
    - Drawing metadata (path, units, limits, UCS)
    - All layers with properties
    - All block definitions
    - All xrefs
    - Layout tabs
    - Modelspace entity summary (counts by type + first N entities)
    """
    doc = get_document()

    # --- Drawing metadata ---
    try:
        path = _safe_str(doc.FullName)
    except Exception:
        path = ""

    try:
        name = _safe_str(doc.Name)
    except Exception:
        name = ""

    try:
        units_code = int(doc.GetVariable("INSUNITS"))
        units_map = {
            0: "unitless", 1: "inches", 2: "feet", 3: "miles",
            4: "mm", 5: "cm", 6: "meters", 7: "km",
            14: "parsecs", 20: "yards",
        }
        units = units_map.get(units_code, f"code_{units_code}")
    except Exception:
        units = "unknown"

    try:
        limits_min = point_to_list(doc.GetVariable("LIMMIN"))
        limits_max = point_to_list(doc.GetVariable("LIMMAX"))
    except Exception:
        limits_min = limits_max = [0, 0, 0]

    try:
        current_layer = _safe_str(doc.GetVariable("CLAYER"))
    except Exception:
        current_layer = "0"

    try:
        dim_scale = _safe_float(doc.GetVariable("DIMSCALE"), 1.0)
    except Exception:
        dim_scale = 1.0

    try:
        ltscale = _safe_float(doc.GetVariable("LTSCALE"), 1.0)
    except Exception:
        ltscale = 1.0

    # --- Layers ---
    layers = []
    try:
        for layer in doc.Layers:
            layers.append({
                "name":     _safe_str(layer.Name),
                "color":    int(layer.Color),
                "linetype": _safe_str(layer.Linetype),
                "on":       bool(layer.LayerOn),
                "frozen":   bool(layer.Freeze),
                "locked":   bool(layer.Lock),
                "plottable":bool(getattr(layer, "Plottable", True)),
            })
    except Exception as e:
        layers = [{"error": str(e)}]

    # --- Block definitions ---
    blocks = []
    xrefs  = []
    try:
        for blk in doc.Blocks:
            name_b = _safe_str(blk.Name)
            # Skip modelspace/paperspace pseudo-blocks
            if name_b.startswith("*"):
                continue
            is_xref = bool(getattr(blk, "IsXRef", False))
            entry = {
                "name":       name_b,
                "entity_count": int(blk.Count),
                "is_xref":    is_xref,
            }
            if is_xref:
                entry["xref_path"] = _safe_str(getattr(blk, "Path", ""))
                xrefs.append(entry)
            else:
                blocks.append(entry)
    except Exception as e:
        blocks = [{"error": str(e)}]

    # --- Layout tabs ---
    layouts = []
    try:
        for layout in doc.Layouts:
            layouts.append({
                "name":    _safe_str(layout.Name),
                "tab_order": int(getattr(layout, "TabOrder", 0)),
                "is_model": bool(getattr(layout, "ModelType", False)),
            })
    except Exception as e:
        layouts = [{"error": str(e)}]

    # --- Modelspace entities ---
    entity_counts: dict[str, int] = {}
    entities = []
    total_entities = 0

    try:
        ms = doc.ModelSpace
        total_entities = int(ms.Count)

        for i, e in enumerate(ms):
            etype = _entity_type(e)
            entity_counts[etype] = entity_counts.get(etype, 0) + 1
            if i < max_entities:
                try:
                    entities.append(_entity_to_dict(e))
                except Exception:
                    entities.append({"type": etype, "handle": _safe_str(getattr(e, "Handle", "?"))})
    except Exception as e:
        entity_counts = {"error": str(e)}

    truncated = total_entities > max_entities

    return {
        "name":          name,
        "path":          path,
        "units":         units,
        "current_layer": current_layer,
        "dim_scale":     dim_scale,
        "ltscale":       ltscale,
        "limits":        {"min": limits_min, "max": limits_max},
        "layers":        layers,
        "layers_count":  len(layers),
        "blocks":        blocks,
        "blocks_count":  len(blocks),
        "xrefs":         xrefs,
        "xrefs_count":   len(xrefs),
        "layouts":       layouts,
        "total_entities":       total_entities,
        "entity_type_summary":  entity_counts,
        "entities_returned":    len(entities),
        "entities_truncated":   truncated,
        "entities":             entities,
        "note": f"Showing first {max_entities} of {total_entities} entities." if truncated else "",
    }


# ---------------------------------------------------------------------------
# get_selection — what's currently selected in AutoCAD
# ---------------------------------------------------------------------------

def get_selection() -> dict[str, Any]:
    """Return all currently selected entities."""
    doc = get_document()
    try:
        ss = doc.SelectionSets.Add("_mcp_sel")
        try:
            ss.SelectOnScreen()
        except Exception:
            pass
    except Exception:
        pass

    # Use PickFirst / current selection set
    entities = []
    try:
        # Try the active selection set
        for ss in doc.SelectionSets:
            if ss.Count > 0:
                for e in ss:
                    entities.append(_entity_to_dict(e))
                break
    except Exception as e:
        return {"error": str(e), "entities": []}

    return {"count": len(entities), "entities": entities}


# ---------------------------------------------------------------------------
# get_layer_info — detailed layer query
# ---------------------------------------------------------------------------

def get_layer_info(layer_name: str | None = None) -> dict[str, Any]:
    """Get info for one specific layer or all layers."""
    doc = get_document()
    result = []
    try:
        for layer in doc.Layers:
            if layer_name and _safe_str(layer.Name).lower() != layer_name.lower():
                continue
            result.append({
                "name":     _safe_str(layer.Name),
                "color":    int(layer.Color),
                "linetype": _safe_str(layer.Linetype),
                "on":       bool(layer.LayerOn),
                "frozen":   bool(layer.Freeze),
                "locked":   bool(layer.Lock),
            })
    except Exception as e:
        return {"error": str(e)}

    return {"layers": result, "count": len(result)}


# ---------------------------------------------------------------------------
# create_layer
# ---------------------------------------------------------------------------

def create_layer(name: str, color: int = 7, linetype: str = "Continuous") -> dict[str, Any]:
    """Create a new layer or return existing one."""
    doc = get_document()
    try:
        # Check if already exists
        for layer in doc.Layers:
            if _safe_str(layer.Name).lower() == name.lower():
                return {"name": name, "status": "already_exists"}

        layer = doc.Layers.Add(name)
        layer.Color   = color
        layer.Linetype = linetype
        return {"name": _safe_str(layer.Name), "color": color, "linetype": linetype, "status": "created"}
    except Exception as e:
        raise AutoCADError(f"Failed to create layer: {e}") from e


# ---------------------------------------------------------------------------
# set_current_layer
# ---------------------------------------------------------------------------

def set_current_layer(name: str) -> dict[str, Any]:
    """Set the active drawing layer."""
    doc = get_document()
    try:
        layer = doc.Layers.Item(name)
        doc.ActiveLayer = layer
        return {"layer": name, "status": "set"}
    except Exception as e:
        raise AutoCADError(f"Layer '{name}' not found or could not be set: {e}") from e


# ---------------------------------------------------------------------------
# add_line
# ---------------------------------------------------------------------------

def add_line(
    x1: float, y1: float, z1: float,
    x2: float, y2: float, z2: float,
    layer: str | None = None,
) -> dict[str, Any]:
    """Add a line to modelspace."""
    doc = get_document()
    try:
        ms    = doc.ModelSpace
        start = make_point(x1, y1, z1)
        end   = make_point(x2, y2, z2)
        line  = ms.AddLine(start, end)
        if layer:
            line.Layer = layer
        return {
            "handle": _safe_str(line.Handle),
            "start":  [x1, y1, z1],
            "end":    [x2, y2, z2],
            "layer":  _safe_str(line.Layer),
            "status": "created",
        }
    except Exception as e:
        raise AutoCADError(f"Failed to add line: {e}") from e


# ---------------------------------------------------------------------------
# add_text
# ---------------------------------------------------------------------------

def add_text(
    text: str,
    x: float, y: float, z: float = 0.0,
    height: float = 2.5,
    layer: str | None = None,
) -> dict[str, Any]:
    """Add a single-line text entity to modelspace."""
    doc = get_document()
    try:
        ms     = doc.ModelSpace
        pos    = make_point(x, y, z)
        entity = ms.AddText(text, pos, height)
        if layer:
            entity.Layer = layer
        return {
            "handle": _safe_str(entity.Handle),
            "text":   text,
            "position": [x, y, z],
            "height": height,
            "layer":  _safe_str(entity.Layer),
            "status": "created",
        }
    except Exception as e:
        raise AutoCADError(f"Failed to add text: {e}") from e


# ---------------------------------------------------------------------------
# add_circle
# ---------------------------------------------------------------------------

def add_circle(
    cx: float, cy: float, cz: float,
    radius: float,
    layer: str | None = None,
) -> dict[str, Any]:
    """Add a circle to modelspace."""
    doc = get_document()
    try:
        ms     = doc.ModelSpace
        center = make_point(cx, cy, cz)
        circle = ms.AddCircle(center, radius)
        if layer:
            circle.Layer = layer
        return {
            "handle": _safe_str(circle.Handle),
            "center": [cx, cy, cz],
            "radius": radius,
            "layer":  _safe_str(circle.Layer),
            "status": "created",
        }
    except Exception as e:
        raise AutoCADError(f"Failed to add circle: {e}") from e


# ---------------------------------------------------------------------------
# move_entity
# ---------------------------------------------------------------------------

def move_entity(
    handle: str,
    dx: float, dy: float, dz: float = 0.0,
) -> dict[str, Any]:
    """Move an entity by a delta vector."""
    doc = get_document()
    try:
        ms = doc.ModelSpace
        entity = None
        for e in ms:
            if _safe_str(getattr(e, "Handle", "")) == handle:
                entity = e
                break
        if entity is None:
            raise AutoCADError(f"Entity with handle '{handle}' not found in modelspace.")

        origin = make_point(0, 0, 0)
        delta  = make_point(dx, dy, dz)
        entity.Move(origin, delta)
        return {"handle": handle, "moved_by": [dx, dy, dz], "status": "moved"}
    except AutoCADError:
        raise
    except Exception as e:
        raise AutoCADError(f"Move failed: {e}") from e


# ---------------------------------------------------------------------------
# change_layer
# ---------------------------------------------------------------------------

def change_entity_layer(handle: str, layer_name: str) -> dict[str, Any]:
    """Move an entity to a different layer."""
    doc = get_document()
    try:
        ms = doc.ModelSpace
        for e in ms:
            if _safe_str(getattr(e, "Handle", "")) == handle:
                e.Layer = layer_name
                e.Update()
                return {"handle": handle, "layer": layer_name, "status": "updated"}
        raise AutoCADError(f"Entity '{handle}' not found.")
    except AutoCADError:
        raise
    except Exception as e:
        raise AutoCADError(f"Layer change failed: {e}") from e


# ---------------------------------------------------------------------------
# zoom_extents — refresh the view
# ---------------------------------------------------------------------------

def zoom_extents() -> dict[str, Any]:
    """Zoom to extents so all geometry is visible."""
    doc = get_document()
    try:
        doc.Application.ZoomExtents()
        return {"status": "zoomed_extents"}
    except Exception as e:
        return {"status": "failed", "error": str(e)}


# ---------------------------------------------------------------------------
# save_drawing
# ---------------------------------------------------------------------------

def save_drawing(path: str | None = None) -> dict[str, Any]:
    """Save the active drawing. Optionally save to a new path (SaveAs)."""
    doc = get_document()
    try:
        if path:
            doc.SaveAs(path)
            return {"path": path, "status": "saved_as"}
        else:
            doc.Save()
            return {"path": _safe_str(doc.FullName), "status": "saved"}
    except Exception as e:
        raise AutoCADError(f"Save failed: {e}") from e


# ---------------------------------------------------------------------------
# get_system_variable / set_system_variable
# ---------------------------------------------------------------------------

def get_sysvar(varname: str) -> dict[str, Any]:
    """Read an AutoCAD system variable."""
    doc = get_document()
    try:
        value = doc.GetVariable(varname)
        return {"variable": varname, "value": value}
    except Exception as e:
        raise AutoCADError(f"GetVariable '{varname}' failed: {e}") from e


def set_sysvar(varname: str, value: Any) -> dict[str, Any]:
    """Set an AutoCAD system variable."""
    doc = get_document()
    try:
        doc.SetVariable(varname, value)
        return {"variable": varname, "value": value, "status": "set"}
    except Exception as e:
        raise AutoCADError(f"SetVariable '{varname}' = {value} failed: {e}") from e


# ---------------------------------------------------------------------------
# purge — remove unused named objects
# ---------------------------------------------------------------------------

def purge_drawing() -> dict[str, Any]:
    """Purge unused layers, blocks, linetypes, etc. from the drawing."""
    doc = get_document()
    try:
        doc.PurgeAll()
        return {"status": "purged"}
    except Exception as e:
        return {"status": "partial_or_failed", "error": str(e)}


# ---------------------------------------------------------------------------
# run_lisp — escape hatch for anything not covered by named tools
# ---------------------------------------------------------------------------

def run_lisp(expression: str) -> dict[str, Any]:
    """Execute an AutoLISP expression via SendCommand."""
    return _bridge_run_lisp(expression)


# ---------------------------------------------------------------------------
# delete_entity
# ---------------------------------------------------------------------------

def delete_entity(handle: str) -> dict[str, Any]:
    """Delete an entity by its handle."""
    doc = get_document()
    try:
        ms = doc.ModelSpace
        for e in ms:
            if _safe_str(getattr(e, "Handle", "")) == handle:
                e.Delete()
                return {"handle": handle, "status": "deleted"}
        raise AutoCADError(f"Entity '{handle}' not found in modelspace.")
    except AutoCADError:
        raise
    except Exception as e:
        raise AutoCADError(f"Delete failed: {e}") from e


# ---------------------------------------------------------------------------
# add_polyline (LWPolyline)
# ---------------------------------------------------------------------------

def add_polyline(
    points: list[list[float]],
    closed: bool = False,
    layer: str | None = None,
) -> dict[str, Any]:
    """
    Add a lightweight polyline to modelspace.
    points: list of [x, y] pairs (2D LWPolyline).
    """
    _ensure_com()
    import pythoncom, array as _array
    doc = get_document()

    if len(points) < 2:
        raise AutoCADError("Polyline requires at least 2 points.")

    try:
        ms = doc.ModelSpace
        # LWPolyline takes a flat array of doubles: [x0,y0, x1,y1, ...]
        flat = []
        for pt in points:
            flat.extend([float(pt[0]), float(pt[1])])

        import win32com.client
        coords = win32com.client.VARIANT(
            pythoncom.VT_ARRAY | pythoncom.VT_R8,
            _array.array("d", flat)
        )
        pline = ms.AddLightWeightPolyline(coords)
        pline.Closed = closed
        if layer:
            pline.Layer = layer

        return {
            "handle": _safe_str(pline.Handle),
            "points": points,
            "closed": closed,
            "layer":  _safe_str(pline.Layer),
            "status": "created",
        }
    except Exception as e:
        raise AutoCADError(f"Failed to add polyline: {e}") from e


def _ensure_com():
    """Ensure pywin32 COM is imported (triggers import error message if missing)."""
    try:
        import pythoncom  # noqa: F401
        import win32com.client  # noqa: F401
    except ImportError as e:
        raise AutoCADError("pywin32 not installed. Run: pip install pywin32") from e


# ---------------------------------------------------------------------------
# capture_viewport — saves screenshot to disk, returns path only (no base64)
# ---------------------------------------------------------------------------

def capture_viewport(output_path: str) -> dict[str, Any]:
    """
    Capture the AutoCAD window to a PNG file using Windows GDI.
    Returns only the file path — agent should use read_image_for_vision
    to actually see the image, avoiding base64 context exhaustion.
    """
    import ctypes
    import ctypes.wintypes
    from pathlib import Path

    # Find the AutoCAD main window
    app = None
    hwnd = None
    try:
        import win32com.client
        app = win32com.client.GetActiveObject("AutoCAD.Application")
        hwnd_raw = getattr(app, "HWND", None)
        if hwnd_raw:
            hwnd = int(hwnd_raw)
    except Exception:
        pass

    # Fall back to FindWindow if HWND not available via COM
    if not hwnd:
        user32 = ctypes.windll.user32
        hwnd = user32.FindWindowW("Afx:400000:8:1000001:0:6f0001", None)
        if not hwnd:
            # Try generic AutoCAD class names
            for cls in ["Afx:400000:8", "AcMainFrame"]:
                hwnd = user32.FindWindowW(cls, None)
                if hwnd:
                    break

    if not hwnd:
        raise AutoCADError(
            "Could not locate AutoCAD window for screenshot. "
            "Make sure AutoCAD is visible (not minimized)."
        )

    # Capture the window
    try:
        import win32gui, win32ui, win32con
        from PIL import Image

        # Get window rect
        left, top, right, bottom = win32gui.GetWindowRect(hwnd)
        w = right - left
        h = bottom - top

        hwnd_dc  = win32gui.GetWindowDC(hwnd)
        mfc_dc   = win32ui.CreateDCFromHandle(hwnd_dc)
        save_dc  = mfc_dc.CreateCompatibleDC()
        bmp      = win32ui.CreateBitmap()
        bmp.CreateCompatibleBitmap(mfc_dc, w, h)
        save_dc.SelectObject(bmp)

        # PrintWindow gives better results than BitBlt for hardware-accelerated windows
        ctypes.windll.user32.PrintWindow(hwnd, save_dc.GetSafeHdc(), 2)

        bmp_info = bmp.GetInfo()
        bmp_data = bmp.GetBitmapBits(True)

        img = Image.frombuffer("RGB", (bmp_info["bmWidth"], bmp_info["bmHeight"]),
                               bmp_data, "raw", "BGRX", 0, 1)

        # Clean up GDI
        win32gui.DeleteObject(bmp.GetHandle())
        save_dc.DeleteDC()
        mfc_dc.DeleteDC()
        win32gui.ReleaseDC(hwnd, hwnd_dc)

        # Save
        out = Path(output_path)
        out.parent.mkdir(parents=True, exist_ok=True)
        img.save(str(out), format="PNG")

        return {
            "path":   str(out),
            "width":  img.width,
            "height": img.height,
            "status": "captured",
            "note":   "Use read_image_for_vision with this path to visually inspect the drawing.",
        }

    except ImportError as e:
        raise AutoCADError(f"pywin32 or Pillow not installed: {e}") from e
    except Exception as e:
        raise AutoCADError(f"Screenshot capture failed: {e}") from e
