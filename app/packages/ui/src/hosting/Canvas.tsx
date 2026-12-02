/**
 * The project canvas: a dotted plane that pans by dragging the background and
 * zooms with the wheel, a pinch or the controls, with nodes that drag to a new
 * place. Hand-rolled with CSS transforms and one SVG layer for the edges.
 *
 * Positions are the parent's: a drag shows locally while it lasts and is
 * handed over with `onNodeMoved` when it ends, so the parent can save it.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useGT } from "gt-react";
import type { CanvasEdge } from "./graph.js";
import { Glyph } from "./icons.js";
import {
  edgeEndpoints,
  edgePath,
  fitView,
  zoomAt,
  type CanvasPoint,
  type CanvasView,
  type PlacedCanvasNode,
} from "./layout.js";

/** Movement in screen pixels before a press on a node becomes a drag. */
const DRAG_THRESHOLD = 4;

interface DragState {
  kind: "pan" | "node";
  pointerId: number;
  startX: number;
  startY: number;
  origin: CanvasPoint;
  nodeId?: string;
  moved: boolean;
}

export interface CanvasProps {
  nodes: readonly PlacedCanvasNode[];
  edges: readonly CanvasEdge[];
  selectedId: string | null;
  renderNode: (node: PlacedCanvasNode) => ReactNode;
  /** The accessible name of a node's button. */
  nodeLabel: (node: PlacedCanvasNode) => string;
  /** Extra text drawn on an edge after its label (a placement, a latency). */
  edgeNote?: ((edge: CanvasEdge) => string | null) | undefined;
  onNodeMoved: (nodeId: string, point: CanvasPoint) => void;
  onNodeActivate: (nodeId: string) => void;
  onBackgroundClick?: (() => void) | undefined;
  /** Drawn over the plane, centred (the empty project's "Add a service"). */
  overlay?: ReactNode;
  /** Drawn along the bottom edge (the release strip). */
  footer?: ReactNode;
  /** Changes when the set of nodes changes enough that the view should fit again. */
  fitKey: string;
}

export function Canvas({
  nodes,
  edges,
  selectedId,
  renderNode,
  nodeLabel,
  edgeNote,
  onNodeMoved,
  onNodeActivate,
  onBackgroundClick,
  overlay,
  footer,
  fitKey,
}: CanvasProps) {
  const gt = useGT();
  const rootRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [view, setView] = useState<CanvasView>({ x: 0, y: 0, k: 1 });
  const [drag, setDrag] = useState<DragState | null>(null);
  const [dragPos, setDragPos] = useState<{ id: string; point: CanvasPoint } | null>(null);
  const suppressClick = useRef(false);
  const fittedFor = useRef<string | null>(null);

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Positions with the node being dragged where the pointer has it.
  const positioned = useMemo(
    () =>
      nodes.map((n) =>
        dragPos && dragPos.id === n.id ? { ...n, x: dragPos.point.x, y: dragPos.point.y } : n,
      ),
    [nodes, dragPos],
  );
  const byId = useMemo(() => new Map(positioned.map((n) => [n.id, n])), [positioned]);

  const fit = useCallback(() => {
    if (size.width === 0) return;
    setView(fitView(positioned, size));
  }, [positioned, size]);

  useEffect(() => {
    if (size.width === 0 || nodes.length === 0) return;
    if (fittedFor.current === fitKey) return;
    fittedFor.current = fitKey;
    setView(fitView(nodes, size));
  }, [fitKey, nodes, size]);

  // Wheel: a pinch (ctrlKey on trackpads) or a mouse wheel zooms at the
  // pointer; a two-finger scroll pans. A native listener, because React's is
  // passive and cannot stop the panel from scrolling.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const anchor = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      const mouseWheel = e.deltaMode !== 0 || (e.deltaX === 0 && Math.abs(e.deltaY) >= 40);
      if (e.ctrlKey || e.metaKey || mouseWheel) {
        const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
        setView((v) => zoomAt(v, factor, anchor));
      } else {
        setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    const moved = drag.moved || Math.hypot(dx, dy) > DRAG_THRESHOLD;
    if (moved !== drag.moved) setDrag({ ...drag, moved });
    if (!moved) return;
    if (drag.kind === "pan") {
      setView((v) => ({ ...v, x: drag.origin.x + dx, y: drag.origin.y + dy }));
    } else if (drag.nodeId) {
      setDragPos({
        id: drag.nodeId,
        point: {
          x: Math.round(drag.origin.x + dx / view.k),
          y: Math.round(drag.origin.y + dy / view.k),
        },
      });
    }
  };

  const endDrag = (e: React.PointerEvent) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (drag.kind === "node" && drag.moved && dragPos) {
      suppressClick.current = true;
      onNodeMoved(dragPos.id, dragPos.point);
    }
    if (drag.kind === "pan" && !drag.moved) onBackgroundClick?.();
    setDrag(null);
    setDragPos(null);
  };

  const zoomBy = (factor: number) =>
    setView((v) => zoomAt(v, factor, { x: size.width / 2, y: size.height / 2 }));

  const gridSize = 22 * view.k;

  return (
    <div
      ref={rootRef}
      role="group"
      aria-label={gt("Project canvas")}
      className={`relative min-h-0 flex-1 overflow-hidden bg-surface select-none ${drag?.kind === "pan" && drag.moved ? "cursor-grabbing" : "cursor-grab"}`}
      style={{
        backgroundImage:
          "radial-gradient(circle, var(--color-border-strong) 1px, transparent 1.2px)",
        backgroundSize: `${gridSize}px ${gridSize}px`,
        backgroundPosition: `${view.x}px ${view.y}px`,
        touchAction: "none",
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const target = e.target as Element;
        if (target.closest("[data-canvas-node],[data-canvas-chrome]")) return;
        (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
        setDrag({
          kind: "pan",
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          origin: { x: view.x, y: view.y },
          moved: false,
        });
      }}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={() => {
        setDrag(null);
        setDragPos(null);
      }}
    >
      <div
        className="absolute left-0 top-0 origin-top-left"
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}
      >
        <svg
          className="pointer-events-none absolute left-0 top-0 overflow-visible"
          width="1"
          height="1"
          aria-hidden="true"
        >
          <defs>
            <marker
              id="hosting-edge-arrow"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--color-on-surface-faint)" />
            </marker>
          </defs>
          {edges.map((edge) => {
            const from = byId.get(edge.from);
            const to = byId.get(edge.to);
            if (!from || !to) return null;
            const { start, end } = edgeEndpoints(from, to);
            const highlighted = selectedId === edge.from || selectedId === edge.to;
            return (
              <g key={edge.id}>
                <path
                  d={edgePath(start, end)}
                  fill="none"
                  stroke={
                    highlighted ? "var(--color-on-surface-tertiary)" : "var(--color-border-strong)"
                  }
                  strokeWidth={highlighted ? 2 : 1.5}
                  strokeDasharray={edge.crossPlacement ? "6 5" : undefined}
                  markerEnd="url(#hosting-edge-arrow)"
                />
                {edge.kind === "route" && !edge.crossPlacement ? (
                  <path
                    d={edgePath(start, end)}
                    fill="none"
                    stroke="var(--color-on-surface-faint)"
                    strokeWidth={1.5}
                    strokeDasharray="2 14"
                    className="hosting-edge-flow"
                  />
                ) : null}
              </g>
            );
          })}
        </svg>
        {edges.map((edge) => {
          const from = byId.get(edge.from);
          const to = byId.get(edge.to);
          if (!from || !to || !edge.label) return null;
          const { start, end } = edgeEndpoints(from, to);
          const note = edgeNote?.(edge) ?? null;
          return (
            <div
              key={`label:${edge.id}`}
              className="pointer-events-none absolute max-w-56 -translate-x-1/2 -translate-y-1/2 truncate rounded-md border border-border bg-surface-raised px-1.5 py-0.5 font-mono text-[10px] text-on-surface-tertiary shadow-sm"
              style={{ left: (start.x + end.x) / 2, top: (start.y + end.y) / 2 }}
              title={note ? `${edge.label} · ${note}` : edge.label}
            >
              {edge.label}
              {note ? <span className="text-on-surface-faint"> · {note}</span> : null}
            </div>
          );
        })}
        {positioned.map((node) => (
          <button
            key={node.id}
            type="button"
            data-canvas-node=""
            aria-label={nodeLabel(node)}
            aria-pressed={selectedId === node.id}
            className={`absolute rounded-xl border bg-surface-raised text-left shadow-sm transition-shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-strong ${
              selectedId === node.id
                ? "border-on-surface-tertiary shadow-md ring-1 ring-on-surface-tertiary"
                : "border-border hover:border-border-strong hover:shadow-md"
            } ${drag?.nodeId === node.id && drag.moved ? "cursor-grabbing shadow-lg" : "cursor-pointer"}`}
            style={{ left: node.x, top: node.y, width: node.width, height: node.height }}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.stopPropagation();
              // Captured by the node itself, so its moves still bubble to the
              // plane and the click that ends a press still lands on it.
              e.currentTarget.setPointerCapture?.(e.pointerId);
              setDrag({
                kind: "node",
                pointerId: e.pointerId,
                startX: e.clientX,
                startY: e.clientY,
                origin: { x: node.x, y: node.y },
                nodeId: node.id,
                moved: false,
              });
            }}
            onClick={() => {
              if (suppressClick.current) {
                suppressClick.current = false;
                return;
              }
              onNodeActivate(node.id);
            }}
          >
            {renderNode(node)}
          </button>
        ))}
      </div>
      {overlay ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="pointer-events-auto" data-canvas-chrome="">
            {overlay}
          </div>
        </div>
      ) : null}
      <div
        data-canvas-chrome=""
        className="absolute bottom-3 left-3 flex items-center gap-0.5 rounded-lg border border-border bg-surface-raised p-0.5 shadow-sm"
      >
        <button
          type="button"
          className="rounded-md p-1.5 text-on-surface-tertiary hover:bg-surface-overlay hover:text-on-surface"
          aria-label={gt("Zoom out")}
          title={gt("Zoom out")}
          onClick={() => zoomBy(1 / 1.2)}
        >
          <Glyph name="minus" size={14} />
        </button>
        <span className="w-11 text-center text-[11px] tabular-nums text-on-surface-tertiary">
          {Math.round(view.k * 100)}%
        </span>
        <button
          type="button"
          className="rounded-md p-1.5 text-on-surface-tertiary hover:bg-surface-overlay hover:text-on-surface"
          aria-label={gt("Zoom in")}
          title={gt("Zoom in")}
          onClick={() => zoomBy(1.2)}
        >
          <Glyph name="plus" size={14} />
        </button>
        <button
          type="button"
          className="rounded-md p-1.5 text-on-surface-tertiary hover:bg-surface-overlay hover:text-on-surface"
          aria-label={gt("Fit to screen")}
          title={gt("Fit to screen")}
          onClick={fit}
        >
          <Glyph name="fit" size={14} />
        </button>
      </div>
      {footer ? (
        <div
          data-canvas-chrome=""
          className="absolute bottom-3 left-1/2 max-w-[calc(100%-14rem)] -translate-x-1/2"
        >
          {footer}
        </div>
      ) : null}
      <style>{`
        @keyframes hosting-edge-flow { to { stroke-dashoffset: -32; } }
        @media (prefers-reduced-motion: no-preference) {
          .hosting-edge-flow { animation: hosting-edge-flow 1.6s linear infinite; }
        }
      `}</style>
    </div>
  );
}
