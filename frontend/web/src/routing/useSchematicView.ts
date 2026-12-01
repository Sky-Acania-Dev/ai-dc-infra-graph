import { useEffect, useRef, useState } from "react";
import type { MouseEvent, PointerEvent as ReactPointerEvent } from "react";
import type { SchematicOrientation } from "./types";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { useMapZoomEvents } from "../hooks/useMapZoomEvents";
import { insideMap } from "../hooks/mapZoomEvents";
import { pinchSchematicView, schematicViewport, zoomSchematicView } from "./schematicViewport";

const PAN_THRESHOLD_PX = 4;
type Point = { x: number; y: number };
type MapPointer = Point & { id: number };
type Gesture =
  | { kind: "pan"; pointer: MapPointer; start: Point; pointerType: string; moved: boolean }
  | { kind: "pinch"; pointers: [MapPointer, MapPointer] };

function pinchSample([a, b]: [MapPointer, MapPointer]) {
  return {center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, distance: Math.hypot(a.x - b.x, a.y - b.y)};
}

export function useSchematicView(length: number, width: number, orientation: SchematicOrientation) {
  const isPhoneLandscape = useMediaQuery("(max-width: 1100px) and (orientation: landscape)");
  const svgRef = useRef<SVGSVGElement>(null);
  const leftMargin = Math.max(160, length * 0.12);
  const portrait = orientation === "cabinet-map";
  const fitted = portrait ? { x: -100, y: -100, w: width + 200, h: length + 200 }
    : { x: -leftMargin, y: -110, w: length + leftMargin + 160, h: width + 220 };
  const [view, setView] = useState(fitted);
  const [screen, setScreen] = useState({ width: 1200, height: 460 });
  const gesture = useRef<Gesture | null>(null);
  const suppressClick = useRef(false);
  const { scale, viewport } = schematicViewport(view, screen.width, screen.height);
  const maxWidth = fitted.w * (isPhoneLandscape ? 6 : 3);
  useMapZoomEvents(svgRef,(factor,client)=>zoom(factor,point(client.x,client.y)));
  useEffect(() => { setView(fitted); }, [length, width, orientation]);
  useEffect(() => {
    if (!svgRef.current) return;
    const observer = new ResizeObserver(entries => {
      const { width, height } = entries[0].contentRect;
      if (width <= 0 || height <= 0) return;
      setScreen(previous => previous.width === width && previous.height === height ? previous : { width, height });
    });
    observer.observe(svgRef.current);
    return () => observer.disconnect();
  }, []);
  function point(clientX: number, clientY: number) {
    const svg = svgRef.current;
    const matrix = svg?.getScreenCTM();
    if (!svg || !matrix) return { x: 0, y: 0 };
    const p = svg.createSVGPoint(); p.x = clientX; p.y = clientY;
    return p.matrixTransform(matrix.inverse());
  }
  function zoom(factor: number, anchor = { x: view.x + view.w / 2, y: view.y + view.h / 2 }) {
    setView(v => zoomSchematicView(v, factor, anchor, maxWidth));
  }
  function pointerDown(event: ReactPointerEvent<SVGSVGElement>) {
    if (event.button !== 0) return;
    const active = gesture.current;
    const pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
    if (active?.kind === "pan" && active.pointerType === "touch" && event.pointerType === "touch" && active.pointer.id !== pointer.id) {
      const frame=event.currentTarget.getBoundingClientRect();
      if(!insideMap(frame,active.pointer)||!insideMap(frame,pointer))return;
      gesture.current = { kind: "pinch", pointers: [active.pointer, pointer] };
      suppressClick.current = true;
      event.currentTarget.setPointerCapture(active.pointer.id);
      event.currentTarget.setPointerCapture(pointer.id);
      return;
    }
    if (active || !event.isPrimary) return;
    suppressClick.current = false;
    gesture.current = { kind: "pan", pointer, start: pointer, pointerType: event.pointerType, moved: false };
    // Keep capture on the pressed graphic so releasing without a drag still clicks it.
    (event.target as Element).setPointerCapture(pointer.id);
  }
  function pointerMove(event: ReactPointerEvent<SVGSVGElement>) {
    const active = gesture.current;
    if (!active) return;
    const pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
    if (active.kind === "pinch") {
      const index = active.pointers.findIndex(p => p.id === pointer.id);
      if (index === -1) return;
      const previous = pinchSample(active.pointers);
      active.pointers[index] = pointer;
      const next = pinchSample(active.pointers);
      if (!previous.distance || !next.distance) return;
      const frame = event.currentTarget.getBoundingClientRect();
      setView(v => pinchSchematicView(v, frame, previous.center, next.center, previous.distance / next.distance, maxWidth));
      return;
    }
    if (active.pointer.id !== pointer.id) return;
    const previous = active.moved ? active.pointer : active.start;
    const dx = pointer.x - previous.x, dy = pointer.y - previous.y;
    active.pointer = pointer;
    if (!active.moved) {
      if (Math.hypot(dx, dy) <= PAN_THRESHOLD_PX) return;
      active.moved = true;
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    setView(v => {
      const { scale } = schematicViewport(v, screen.width, screen.height);
      return { ...v, x: v.x - dx / scale, y: v.y - dy / scale };
    });
  }
  function pointerUp(event: ReactPointerEvent<SVGSVGElement>) {
    const active = gesture.current;
    if (active?.kind === "pinch" && active.pointers.some(pointer => pointer.id === event.pointerId)) {
      const [first, second] = active.pointers;
      const pointer = first.id === event.pointerId ? second : first;
      gesture.current = { kind: "pan", pointer, start: pointer, pointerType: "touch", moved: true };
    } else if (active?.kind === "pan" && active.pointer.id === event.pointerId) {
      suppressClick.current = active.moved;
      gesture.current = null;
    }
  }
  function lostPointerCapture(event: ReactPointerEvent<SVGSVGElement>) {
    // A graphic losing capture to the map is part of starting a pan or pinch.
    const active = gesture.current;
    if (event.target === event.currentTarget || (active?.kind === "pan" && !active.moved)) pointerUp(event);
  }
  function clickCapture(event: MouseEvent<SVGSVGElement>) {
    if (!suppressClick.current || event.detail === 0) return;
    event.preventDefault();
    event.stopPropagation();
  }
  const focusSection = (start: number, end: number) => setView(portrait
    ? { x: -95, y: start - 70, w: width + 190, h: end - start + 140 }
    : { x: start - 200, y: -80, w: end - start + 400, h: width + 160 });
  const focusBounds = (points: Array<{ x: number; y: number }>, padding = 60) => {
    if (!points.length) return;
    const xs = points.map(p => p.x), ys = points.map(p => p.y);
    setView({ x: Math.min(...xs) - padding, y: Math.min(...ys) - padding,
      w: Math.max(...xs) - Math.min(...xs) + padding * 2, h: Math.max(...ys) - Math.min(...ys) + padding * 2 });
  };
  return { svgRef, view, viewport, scale, zoom, point, focusSection, focusBounds, fit: () => setView(fitted),
    pointerDown, pointerMove, pointerUp, lostPointerCapture, clickCapture };
}
