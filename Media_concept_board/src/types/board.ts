export interface BaseObject {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  zIndex: number;
  locked: boolean;
  hidden: boolean;
}

export interface ImageObject extends BaseObject {
  type: 'image';
  src: string;
  alt: string;
  objectFit: 'cover' | 'contain' | 'fill';
}

export interface VideoObject extends BaseObject {
  type: 'video';
  src: string;
  poster?: string;
  loop: boolean;
  muted: boolean;
  autoplay: boolean;
}

export interface TextObject extends BaseObject {
  type: 'text';
  text: string;
  fontSize: number;
  fontFamily: string;
  fontWeight: '400' | '500' | '600' | '700';
  color: string;
  backgroundColor: string;
  textAlign: 'left' | 'center' | 'right';
  lineHeight: number;
}

export type BoardObject = ImageObject | VideoObject | TextObject;

export interface ViewportState {
  x: number;
  y: number;
  scale: number;
}

export interface BoardState {
  objects: BoardObject[];
  selectedId: string | null;
  viewport: ViewportState;
}

export interface HistoryEntry {
  objects: BoardObject[];
}

/** AABB in board coordinates (axis-aligned bounding box, ignores rotation for speed) */
export interface ObjectBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Get axis-aligned bounding box of an object (ignoring rotation) */
export function getAABB(obj: BoardObject): ObjectBounds {
  return { left: obj.x, top: obj.y, right: obj.x + obj.width, bottom: obj.y + obj.height };
}

/** Returns true if two AABBs intersect (including touching edges) */
export function aabbIntersects(a: ObjectBounds, b: ObjectBounds): boolean {
  return a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top;
}
