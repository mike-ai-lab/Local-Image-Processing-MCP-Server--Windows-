"""MCP tool definitions — AutoCAD via COM automation."""

from __future__ import annotations

import logging
from typing import Any
from pydantic import BaseModel, Field

import autocad_process as ap
from autocad_bridge import AutoCADNotRunning, AutoCADError
from log_setup import timed_operation

logger = logging.getLogger("local-image-agent")

_NOT_RUNNING_MSG = (
    "AutoCAD is not running or COM connection failed. "
    "Make sure AutoCAD Architecture 2027 is open with a drawing loaded."
)


def _wrap(name: str, fn):
    with timed_operation(f"autocad:{name}"):
        try:
            return fn()
        except AutoCADNotRunning:
            raise RuntimeError(_NOT_RUNNING_MSG)
        except AutoCADError as e:
            raise RuntimeError(f"AutoCAD error: {e}")


# ---------------------------------------------------------------------------
# get_drawing_info
# ---------------------------------------------------------------------------

class GetDrawingInfoInput(BaseModel):
    max_entities: int = Field(500, description="Max number of entities to return in full detail. Use lower values for large drawings.")


def get_drawing_info(p: GetDrawingInfoInput) -> dict[str, Any]:
    """
    Get a complete snapshot of the active AutoCAD drawing:
    layers, blocks, xrefs, layouts, entity counts by type,
    drawing units, limits, and up to max_entities entities with full geometry.
    Call this first to orient the agent before making any changes.
    """
    return _wrap("get_drawing_info", lambda: ap.get_drawing_info(p.max_entities))


# ---------------------------------------------------------------------------
# get_layer_info
# ---------------------------------------------------------------------------

class GetLayerInfoInput(BaseModel):
    layer_name: str | None = Field(None, description="Name of a specific layer. Leave empty to get all layers.")


def get_layer_info(p: GetLayerInfoInput) -> dict[str, Any]:
    """Get properties of one or all layers: color, linetype, on/off, frozen, locked."""
    return _wrap("get_layer_info", lambda: ap.get_layer_info(p.layer_name))


# ---------------------------------------------------------------------------
# create_layer
# ---------------------------------------------------------------------------

class CreateLayerInput(BaseModel):
    name:     str = Field(..., description="Layer name.")
    color:    int = Field(7,   description="AutoCAD color index (1-255). 7=white, 1=red, 2=yellow, 3=green, 4=cyan, 5=blue, 6=magenta.")
    linetype: str = Field("Continuous", description="Linetype name, e.g. 'Continuous', 'DASHED', 'CENTER'.")


def create_layer(p: CreateLayerInput) -> dict[str, Any]:
    """Create a new layer in the active drawing."""
    return _wrap("create_layer", lambda: ap.create_layer(p.name, p.color, p.linetype))


# ---------------------------------------------------------------------------
# set_current_layer
# ---------------------------------------------------------------------------

class SetCurrentLayerInput(BaseModel):
    name: str = Field(..., description="Name of the layer to make active.")


def set_current_layer(p: SetCurrentLayerInput) -> dict[str, Any]:
    """Set the active drawing layer."""
    return _wrap("set_current_layer", lambda: ap.set_current_layer(p.name))


# ---------------------------------------------------------------------------
# add_line
# ---------------------------------------------------------------------------

class AddLineInput(BaseModel):
    x1: float = Field(..., description="Start X coordinate.")
    y1: float = Field(..., description="Start Y coordinate.")
    z1: float = Field(0.0, description="Start Z coordinate (default 0).")
    x2: float = Field(..., description="End X coordinate.")
    y2: float = Field(..., description="End Y coordinate.")
    z2: float = Field(0.0, description="End Z coordinate (default 0).")
    layer: str | None = Field(None, description="Layer name to place the line on.")


def add_line(p: AddLineInput) -> dict[str, Any]:
    """Draw a line in the active drawing's modelspace."""
    return _wrap("add_line", lambda: ap.add_line(p.x1, p.y1, p.z1, p.x2, p.y2, p.z2, p.layer))


# ---------------------------------------------------------------------------
# add_circle
# ---------------------------------------------------------------------------

class AddCircleInput(BaseModel):
    cx:     float = Field(..., description="Center X.")
    cy:     float = Field(..., description="Center Y.")
    cz:     float = Field(0.0, description="Center Z (default 0).")
    radius: float = Field(..., description="Circle radius.")
    layer:  str | None = Field(None, description="Layer name.")


def add_circle(p: AddCircleInput) -> dict[str, Any]:
    """Draw a circle in modelspace."""
    return _wrap("add_circle", lambda: ap.add_circle(p.cx, p.cy, p.cz, p.radius, p.layer))


# ---------------------------------------------------------------------------
# add_text
# ---------------------------------------------------------------------------

class AddTextInput(BaseModel):
    text:   str   = Field(..., description="Text string to place.")
    x:      float = Field(..., description="Insertion X.")
    y:      float = Field(..., description="Insertion Y.")
    z:      float = Field(0.0, description="Insertion Z (default 0).")
    height: float = Field(2.5, description="Text height in drawing units.")
    layer:  str | None = Field(None, description="Layer name.")


def add_text(p: AddTextInput) -> dict[str, Any]:
    """Add a single-line text entity to modelspace."""
    return _wrap("add_text", lambda: ap.add_text(p.text, p.x, p.y, p.z, p.height, p.layer))


# ---------------------------------------------------------------------------
# move_entity
# ---------------------------------------------------------------------------

class MoveEntityInput(BaseModel):
    handle: str   = Field(..., description="Entity handle (from get_drawing_info).")
    dx:     float = Field(..., description="Delta X to move.")
    dy:     float = Field(..., description="Delta Y to move.")
    dz:     float = Field(0.0, description="Delta Z to move (default 0).")


def move_entity(p: MoveEntityInput) -> dict[str, Any]:
    """Move an entity by a relative delta vector."""
    return _wrap("move_entity", lambda: ap.move_entity(p.handle, p.dx, p.dy, p.dz))


# ---------------------------------------------------------------------------
# change_entity_layer
# ---------------------------------------------------------------------------

class ChangeEntityLayerInput(BaseModel):
    handle:     str = Field(..., description="Entity handle.")
    layer_name: str = Field(..., description="Target layer name.")


def change_entity_layer(p: ChangeEntityLayerInput) -> dict[str, Any]:
    """Move an entity to a different layer."""
    return _wrap("change_entity_layer", lambda: ap.change_entity_layer(p.handle, p.layer_name))


# ---------------------------------------------------------------------------
# get_sysvar / set_sysvar
# ---------------------------------------------------------------------------

class GetSysvarInput(BaseModel):
    varname: str = Field(..., description="AutoCAD system variable name, e.g. 'CLAYER', 'INSUNITS', 'DIMSCALE'.")


def get_sysvar(p: GetSysvarInput) -> dict[str, Any]:
    """Read an AutoCAD system variable."""
    return _wrap("get_sysvar", lambda: ap.get_sysvar(p.varname))


class SetSysvarInput(BaseModel):
    varname: str = Field(..., description="System variable name.")
    value:   Any = Field(..., description="New value to set.")


def set_sysvar(p: SetSysvarInput) -> dict[str, Any]:
    """Set an AutoCAD system variable."""
    return _wrap("set_sysvar", lambda: ap.set_sysvar(p.varname, p.value))


# ---------------------------------------------------------------------------
# zoom_extents
# ---------------------------------------------------------------------------

class ZoomExtentsInput(BaseModel):
    pass


def zoom_extents(_: ZoomExtentsInput) -> dict[str, Any]:
    """Zoom to extents so all drawing geometry is visible."""
    return _wrap("zoom_extents", ap.zoom_extents)


# ---------------------------------------------------------------------------
# save_drawing
# ---------------------------------------------------------------------------

class SaveDrawingInput(BaseModel):
    path: str | None = Field(None, description="Optional new file path for SaveAs. Leave empty to save in place.")


def save_drawing(p: SaveDrawingInput) -> dict[str, Any]:
    """Save the active drawing. Optionally save to a new path."""
    return _wrap("save_drawing", lambda: ap.save_drawing(p.path))


# ---------------------------------------------------------------------------
# purge_drawing
# ---------------------------------------------------------------------------

class PurgeDrawingInput(BaseModel):
    pass


def purge_drawing(_: PurgeDrawingInput) -> dict[str, Any]:
    """Purge unused layers, blocks, linetypes, and other named objects from the drawing."""
    return _wrap("purge_drawing", ap.purge_drawing)


# ---------------------------------------------------------------------------
# run_lisp — escape hatch for anything not covered above
# ---------------------------------------------------------------------------

class RunLispInput(BaseModel):
    expression: str = Field(..., description=(
        "AutoLISP expression to send to AutoCAD. "
        "Examples: '(getvar \"CLAYER\")' to read current layer, "
        "'(command \"._ZOOM\" \"E\")' to zoom extents, "
        "'(vl-load-com)' to load Visual LISP COM support."
    ))


def run_lisp(p: RunLispInput) -> dict[str, Any]:
    """
    Execute any AutoLISP expression in the active AutoCAD session.
    This is the escape hatch for operations not covered by other tools.
    Use for reading variables, running commands, or any custom automation.
    """
    return _wrap("run_lisp", lambda: ap.run_lisp(p.expression))


# ---------------------------------------------------------------------------
# delete_entity
# ---------------------------------------------------------------------------

class DeleteEntityInput(BaseModel):
    handle: str = Field(..., description="Entity handle to delete (from get_drawing_info).")


def delete_entity(p: DeleteEntityInput) -> dict[str, Any]:
    """Delete an entity from modelspace by its handle."""
    return _wrap("delete_entity", lambda: ap.delete_entity(p.handle))


# ---------------------------------------------------------------------------
# add_polyline
# ---------------------------------------------------------------------------

class AddPolylineInput(BaseModel):
    points: list[list[float]] = Field(..., description="List of [x, y] coordinate pairs. Minimum 2 points.")
    closed: bool              = Field(False, description="Whether to close the polyline.")
    layer:  str | None        = Field(None,  description="Layer name.")


def add_polyline(p: AddPolylineInput) -> dict[str, Any]:
    """Add a lightweight polyline (LWPolyline) to modelspace."""
    return _wrap("add_polyline", lambda: ap.add_polyline(p.points, p.closed, p.layer))


# ---------------------------------------------------------------------------
# capture_viewport
# ---------------------------------------------------------------------------

class CaptureViewportInput(BaseModel):
    output_path: str = Field(
        ...,
        description=(
            "Full path to save the PNG screenshot, e.g. "
            "C:/Users/PC/WinSvcHost.Runtime/LocalImageAgent/autocad_snapshot.png"
        ),
    )


def capture_viewport(p: CaptureViewportInput) -> dict[str, Any]:
    """
    Capture the AutoCAD window to a PNG file on disk.
    Returns the file path only — NO base64.
    After calling this, use read_image_for_vision with the returned path
    to visually inspect the drawing without exhausting the context window.
    """
    return _wrap("capture_viewport", lambda: ap.capture_viewport(p.output_path))
