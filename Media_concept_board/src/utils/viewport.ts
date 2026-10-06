/**
 * Convert a screen-space point to board-space, given the current
 * transform from react-zoom-pan-pinch (x, y offsets in px, scale factor).
 */
export function screenToBoard(
  screenX: number,
  screenY: number,
  vpX: number,
  vpY: number,
  vpScale: number,
): { x: number; y: number } {
  return {
    x: (screenX - vpX) / vpScale,
    y: (screenY - vpY) / vpScale,
  };
}

/**
 * Get the center of the viewport in board coordinates.
 */
export function viewportCenterInBoard(
  containerWidth: number,
  containerHeight: number,
  vpX: number,
  vpY: number,
  vpScale: number,
): { x: number; y: number } {
  return screenToBoard(containerWidth / 2, containerHeight / 2, vpX, vpY, vpScale);
}
