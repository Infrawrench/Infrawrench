/**
 * The project canvas's geometry, kept free of React so it can be tested: node
 * ids, sizes, the automatic layout for nodes without a saved position, the
 * bounding box "fit" uses, and the zoom maths.
 *
 * A saved position (`HostingProject.canvas`, by node id) always wins. A node
 * without one goes in its column (the Internet node on the left, services in
 * the middle, databases on the right) at the first slot that overlaps
 * nothing already placed, so a new service never lands on top of one the team
 * dragged into its column.
 */

export type CanvasNodeKind = "internet" | "service" | "database";

export interface CanvasPoint {
  x: number;
  y: number;
}

export interface CanvasRect extends CanvasPoint {
  width: number;
  height: number;
}

export interface CanvasNodeSpec {
  id: string;
  kind: CanvasNodeKind;
}

export interface PlacedCanvasNode extends CanvasNodeSpec, CanvasRect {}

export const INTERNET_NODE_ID = "internet";

export function serviceNodeId(serviceId: string): string {
  return `service:${serviceId}`;
}

export function databaseNodeId(databaseId: string): string {
  return `database:${databaseId}`;
}

/** Width and height of each kind of node, in canvas units. */
export const CANVAS_NODE_SIZE: Readonly<Record<CanvasNodeKind, { width: number; height: number }>> =
  {
    internet: { width: 220, height: 120 },
    service: { width: 280, height: 132 },
    database: { width: 248, height: 104 },
  };

/** Left edge of each column. */
export const CANVAS_COLUMN_X: Readonly<Record<CanvasNodeKind, number>> = {
  internet: 40,
  service: 440,
  database: 940,
};

/** Top of the first slot and the gap kept between nodes. */
export const CANVAS_TOP = 40;
export const CANVAS_GAP = 28;

export function rectsOverlap(a: CanvasRect, b: CanvasRect, gap = 0): boolean {
  return (
    a.x < b.x + b.width + gap &&
    b.x < a.x + a.width + gap &&
    a.y < b.y + b.height + gap &&
    b.y < a.y + a.height + gap
  );
}

/**
 * Every node with a position: its saved one, or the first free slot in its
 * column. Saved positions are placed first, then the rest in the order given.
 */
export function layoutCanvas(
  nodes: readonly CanvasNodeSpec[],
  saved: Readonly<Record<string, CanvasPoint>>,
): PlacedCanvasNode[] {
  const placed = new Map<string, PlacedCanvasNode>();
  for (const node of nodes) {
    const point = saved[node.id];
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    placed.set(node.id, { ...node, ...CANVAS_NODE_SIZE[node.kind], x: point.x, y: point.y });
  }
  for (const node of nodes) {
    if (placed.has(node.id)) continue;
    const size = CANVAS_NODE_SIZE[node.kind];
    const x = CANVAS_COLUMN_X[node.kind];
    let y = node.kind === "internet" ? CANVAS_TOP + 16 : CANVAS_TOP;
    const others = [...placed.values()];
    // Step down past whatever is in the way until the slot is clear. Each
    // step jumps to just below the blocking node, so this ends after at most
    // one step per placed node.
    for (;;) {
      const candidate = { x, y, ...size };
      const blocker = others.find((other) => rectsOverlap(candidate, other, CANVAS_GAP / 2));
      if (!blocker) break;
      y = blocker.y + blocker.height + CANVAS_GAP;
    }
    placed.set(node.id, { ...node, ...size, x, y });
  }
  return nodes.map((node) => placed.get(node.id)!);
}

/** The smallest rectangle around every node, or null for none. */
export function canvasBounds(nodes: readonly CanvasRect[]): CanvasRect | null {
  if (nodes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.width);
    maxY = Math.max(maxY, n.y + n.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** Pan (in screen pixels) and zoom of the canvas. */
export interface CanvasView {
  x: number;
  y: number;
  k: number;
}

export const MIN_ZOOM = 0.35;
export const MAX_ZOOM = 1.75;

export function clampZoom(k: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k));
}

/** The view that shows every node inside a viewport, with some margin. */
export function fitView(
  nodes: readonly CanvasRect[],
  viewport: { width: number; height: number },
  padding = 56,
): CanvasView {
  const bounds = canvasBounds(nodes);
  if (!bounds || viewport.width <= 0 || viewport.height <= 0) return { x: 0, y: 0, k: 1 };
  const k = clampZoom(
    Math.min(
      (viewport.width - padding * 2) / Math.max(bounds.width, 1),
      (viewport.height - padding * 2) / Math.max(bounds.height, 1),
      1.1,
    ),
  );
  return {
    k,
    x: (viewport.width - bounds.width * k) / 2 - bounds.x * k,
    y: (viewport.height - bounds.height * k) / 2 - bounds.y * k,
  };
}

/** Zoom by `factor` keeping the canvas point under `anchor` (screen pixels) still. */
export function zoomAt(view: CanvasView, factor: number, anchor: CanvasPoint): CanvasView {
  const k = clampZoom(view.k * factor);
  const ratio = k / view.k;
  return {
    k,
    x: anchor.x - (anchor.x - view.x) * ratio,
    y: anchor.y - (anchor.y - view.y) * ratio,
  };
}

/** Where an edge leaves `from` and enters `to`: the facing sides' midpoints. */
export function edgeEndpoints(
  from: CanvasRect,
  to: CanvasRect,
): { start: CanvasPoint; end: CanvasPoint } {
  const fromCenter = from.x + from.width / 2;
  const toCenter = to.x + to.width / 2;
  const leftToRight = fromCenter <= toCenter;
  return {
    start: {
      x: leftToRight ? from.x + from.width : from.x,
      y: from.y + from.height / 2,
    },
    end: {
      x: leftToRight ? to.x : to.x + to.width,
      y: to.y + to.height / 2,
    },
  };
}

/** A smooth horizontal S-curve between two points, as an SVG path. */
export function edgePath(start: CanvasPoint, end: CanvasPoint): string {
  const dx = Math.max(40, Math.abs(end.x - start.x) / 2);
  const dir = end.x >= start.x ? 1 : -1;
  return `M ${start.x} ${start.y} C ${start.x + dx * dir} ${start.y}, ${end.x - dx * dir} ${end.y}, ${end.x} ${end.y}`;
}
