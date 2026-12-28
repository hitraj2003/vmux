// What is being dragged: tabs from a pane, or something from the side panel, agents sidebar or terminal panel.
import { useEffect, useRef, useSyncExternalStore, type PointerEvent as ReactPointerEvent, type DragEvent } from "react";
import type { Surface } from "../layout";

export interface DragItem {
  surfaces: Surface[];
  /** Pane the tabs come from; without it they are new to the panes. */
  pane?: string;
  /** Removes them from where they were, after a drop in a pane. */
  taken?: () => void;
}

let item: DragItem | null = null;
const watchers = new Set<() => void>();
const set = (next: DragItem | null) => { item = next; watchers.forEach((fn) => fn()); };

export const dragged = () => item;
export const useDragging = () => useSyncExternalStore((fn) => { watchers.add(fn); return () => { watchers.delete(fn); }; }, () => item);

export function startDrag(e: DragEvent, next: DragItem) {
  e.stopPropagation();
  if (!next.surfaces.length) { e.preventDefault(); return; }
  e.dataTransfer.setData("application/x-wmux-tab", "1");
  e.dataTransfer.effectAllowed = "move";
  // Changing the page inside dragstart makes Chromium cancel the drag.
  setTimeout(() => set(next), 0);
  // The dragged element can be gone by the end, so listen on the window.
  const end = () => { window.removeEventListener("dragend", end, true); window.removeEventListener("drop", end); setTimeout(() => set(null), 0); };
  window.addEventListener("dragend", end, true);
  window.addEventListener("drop", end);
}

/** Handlers for a place outside the panes that takes tabs of one kind back from a pane. */
export const takesBack = (kind: Surface["kind"], onTake: (item: DragItem) => void) => {
  const fits = () => !!item?.pane && item.surfaces.every((s) => s.kind === kind);
  return {
    onDragOver: (e: DragEvent) => { if (fits()) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; } },
    onDrop: (e: DragEvent) => { if (item && fits()) { e.preventDefault(); onTake(item); } },
  };
};

/** Release listeners and queued work on cancellation, lost capture and unmount. */
export function useResizeDrag(axis: "x" | "y", onDrag: (delta: number, total: number) => void, incremental = false) {
  const cleanup = useRef<() => void>(() => {});
  useEffect(() => () => cleanup.current(), []);
  return (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    cleanup.current();
    const target = event.currentTarget;
    const total = axis === "x" ? target.parentElement?.clientWidth : target.parentElement?.clientHeight;
    let origin = axis === "x" ? event.clientX : event.clientY;
    let position = origin, frame = 0;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== event.pointerId) return;
      position = axis === "x" ? e.clientX : e.clientY;
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0; onDrag(position - origin, total ?? 0);
        if (incremental) origin = position;
      });
    };
    const stop = () => {
      cancelAnimationFrame(frame); frame = 0;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", stop);
      target.removeEventListener("lostpointercapture", stop);
      document.body.classList.remove("resizing");
      cleanup.current = () => {};
    };
    const finish = (e: PointerEvent) => {
      if (e.pointerId !== event.pointerId) return;
      if (frame) { cancelAnimationFrame(frame); frame = 0; onDrag(position - origin, total ?? 0); }
      stop();
    };
    cleanup.current = stop;
    target.setPointerCapture(event.pointerId);
    target.addEventListener("lostpointercapture", stop);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", stop);
    document.body.classList.add("resizing");
  };
}

export const tokenSize = (space: number) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(`--space-${space}`));
export const resizeStep = (large: boolean) => tokenSize(large ? 32 : 8);
