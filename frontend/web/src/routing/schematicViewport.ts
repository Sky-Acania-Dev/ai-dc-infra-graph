import type { Viewport } from "./cableReviewProjection";

type Point = { x: number; y: number };

/** Visible SVG coordinates for preserveAspectRatio="xMidYMid meet". */
export function schematicViewport(view: Viewport, width: number, height: number) {
  if (width <= 0 || height <= 0) return { scale: 1, viewport: view };
  const scale = Math.min(width / view.w, height / view.h);
  const w = width / scale, h = height / scale;
  // The viewport can show content beyond the requested viewBox on either axis.
  return { scale, viewport: { x: view.x - (w - view.w) / 2, y: view.y - (h - view.h) / 2, w, h } };
}

export function zoomSchematicView(view: Viewport, factor: number, anchor: Point, maxWidth: number) {
  const w = Math.max(200, Math.min(maxWidth, view.w * factor));
  const ratio = w / view.w;
  return { x: anchor.x - (anchor.x - view.x) * ratio, y: anchor.y - (anchor.y - view.y) * ratio, w, h: view.h * ratio };
}

/** Keep the same map point under the moving midpoint, including in a letterboxed SVG. */
export function pinchSchematicView(view: Viewport, frame: DOMRect, from: Point, to: Point, factor: number, maxWidth: number) {
  const { scale, viewport } = schematicViewport(view, frame.width, frame.height);
  const anchor = { x: viewport.x + (from.x - frame.left) / scale, y: viewport.y + (from.y - frame.top) / scale };
  const zoomed = zoomSchematicView(view, factor, anchor, maxWidth);
  const nextScale = scale * view.w / zoomed.w;
  return { ...zoomed, x: zoomed.x - (to.x - from.x) / nextScale, y: zoomed.y - (to.y - from.y) / nextScale };
}
