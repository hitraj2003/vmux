// Minimap like VS Code's: the whole file drawn tiny on the right, 2px per line, with a box for
// the visible part. Click to jump, drag the box (or anywhere) to scroll. When the file is taller
// than the minimap, the minimap scrolls with the editor.
import { useCallback, useEffect, useRef, type RefObject } from "react";

export interface MiniLine { text: string; bg?: "add" | "del" | "mod" }

const LINE = 2;   // px per line
const CHAR = 1;   // px per character

function cssVar(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export function Minimap({ lines, scroller }: { lines: MiniLine[]; scroller: RefObject<HTMLElement | null> }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);

  const geometry = useCallback(() => {
    const el = scroller.current, c = canvas.current;
    if (!el || !c) return null;
    const height = c.clientHeight;
    const total = lines.length * LINE;
    const max = Math.max(1, el.scrollHeight - el.clientHeight);
    const ratio = el.scrollTop / max;
    const offset = total > height ? ratio * (total - height) : 0;
    const view = Math.max(8, (el.clientHeight / el.scrollHeight) * Math.min(total, Math.max(total, height)));
    const top = (el.scrollTop / el.scrollHeight) * total - offset;
    return { el, c, height, total, offset, view: Math.min(view, height), top, max };
  }, [lines, scroller]);

  const draw = useCallback(() => {
    const g = geometry();
    if (!g) return;
    const { c, height, offset } = g;
    const dpr = window.devicePixelRatio || 1;
    const WIDTH = c.clientWidth;
    if (c.width !== WIDTH * dpr || c.height !== height * dpr) { c.width = WIDTH * dpr; c.height = height * dpr; }
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, WIDTH, height);
    const fg = cssVar("--muted-foreground");
    const colors = { add: cssVar("--status-active"), del: cssVar("--destructive"), mod: cssVar("--status-review") };
    const first = Math.floor(offset / LINE), last = Math.min(lines.length, first + Math.ceil(height / LINE) + 1);
    for (let i = first; i < last; i++) {
      const y = i * LINE - offset;
      const line = lines[i];
      if (line.bg) { ctx.globalAlpha = 0.35; ctx.fillStyle = colors[line.bg]; ctx.fillRect(0, y, WIDTH, LINE); }
      ctx.globalAlpha = 0.55; ctx.fillStyle = fg;
      // Runs of non-space characters become short bars, so the shape of the code shows.
      const text = line.text.replace(/\t/g, "    ");
      let x = 0, run = -1;
      for (let k = 0; k <= text.length && x < WIDTH; k++, x += CHAR) {
        const solid = k < text.length && text[k] !== " ";
        if (solid && run < 0) run = x;
        if (!solid && run >= 0) { ctx.fillRect(run, y, x - run, LINE - 0.5); run = -1; }
      }
    }
    ctx.globalAlpha = 1;
    if (box.current) { box.current.style.top = `${g.top}px`; box.current.style.height = `${g.view}px`; }
  }, [geometry, lines]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let frame = 0;
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(draw); };
    schedule();
    el.addEventListener("scroll", schedule, { passive: true });
    const observer = new ResizeObserver(schedule);
    observer.observe(el);
    if (canvas.current) observer.observe(canvas.current);
    // The colours are read when drawing, so another theme or light and dark needs a new drawing.
    const theme = new MutationObserver(schedule);
    theme.observe(document.documentElement, { attributes: true });
    return () => { cancelAnimationFrame(frame); el.removeEventListener("scroll", schedule); observer.disconnect(); theme.disconnect(); };
  }, [draw, scroller]);

  // Pointer: jump so the clicked line is centered, then follow the drag.
  const scrollTo = (clientY: number, grab: number) => {
    const g = geometry();
    if (!g) return;
    const r = g.c.getBoundingClientRect();
    const y = clientY - r.top - grab + g.offset;
    const ratio = Math.min(1, Math.max(0, y / Math.max(1, g.total)));
    g.el.scrollTop = ratio * g.el.scrollHeight;
  };

  return (
    <div className="minimap relative h-full shrink-0 cursor-default border-l line" style={{ width: "calc(var(--space-64) + var(--space-24))" }} aria-hidden
      onPointerDown={(e) => {
        const target = e.currentTarget;
        target.setPointerCapture(e.pointerId);
        const g = geometry();
        const r = target.getBoundingClientRect();
        const onBox = g && e.clientY - r.top >= g.top && e.clientY - r.top <= g.top + g.view;
        const grab = onBox && g ? e.clientY - r.top - g.top : (g?.view ?? 0) / 2;
        scrollTo(e.clientY, grab);
        const move = (ev: PointerEvent) => scrollTo(ev.clientY, grab);
        const up = () => { target.removeEventListener("pointermove", move); target.removeEventListener("lostpointercapture", up); };
        target.addEventListener("pointermove", move);
        // Also comes when the drag is cancelled.
        target.addEventListener("lostpointercapture", up);
      }}>
      <canvas ref={canvas} className="block h-full w-full" />
      <div ref={box} className="minimap-view pointer-events-none absolute inset-x-0" />
    </div>
  );
}
