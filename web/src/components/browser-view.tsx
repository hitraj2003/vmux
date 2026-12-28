// Browser tab. The page is a native web view laid over this component, so it is hidden whenever something
// (a menu, a dialog, a dragged tab) covers part of it.
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Ellipsis, History, Link, RotateCw, Square, X } from "lucide-react";
import { IconButton } from "./icon-button";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyEvent, type MouseEvent as ReactMouseEvent, type WheelEvent } from "react";
import { keep } from "../storage";
import { browserBounds, browserCdp, browserClose, browserGo, browserOpen, onBrowser, type Bounds } from "../api";
import { forgetTab, openAgentTab, opening, started, stopControl, useControl } from "../browser-agent";
import { inTauri } from "../engine";
import { openMenu } from "./context-menu";

interface Visit { url: string; title: string; at: number }
const HISTORY = "wmux.browserHistory";
const loadHistory = (): Visit[] => { try { return JSON.parse(localStorage.getItem(HISTORY) ?? "[]"); } catch { return []; } };
const remember = (url: string, title = "") => keep(HISTORY, JSON.stringify([{ url, title, at: Date.now() }, ...loadHistory().filter((v) => v.url !== url)].slice(0, 200)));

/** An address as typed: a URL, a host name, or words to search for. */
function toUrl(text: string) {
  const t = text.trim();
  if (/^https?:\/\//i.test(t)) return t;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(t)) return `http://${t}`;
  if (/^[^\s/]+\.[^\s/.]{2,}(:\d+)?(\/.*)?$/.test(t)) return `https://${t}`;
  return `https://www.google.com/search?q=${encodeURIComponent(t)}`;
}

// A view outlives its component for a moment, so a tab moved to another pane keeps its page.
const closing = new Map<string, ReturnType<typeof setTimeout>>();
/** The browser tab the user touched last; it owns Ctrl+L and Ctrl+H when focus is nowhere in particular. */
let lastUsed = "";
/** A key pressed inside a page counts as use of its tab. */
export const markBrowserUsed = (id: string) => { lastUsed = id; };

function measure(el: HTMLElement): Bounds {
  const r = el.getBoundingClientRect(), dpr = window.devicePixelRatio;
  // Stay inside the clipped corners of the pane (rounded-xl), or the corner samples hit the pane behind.
  const clip = el.closest<HTMLElement>("[data-pane]") ?? el.parentElement;
  const inset = Math.max(4, Math.ceil(parseFloat(clip ? getComputedStyle(clip).borderTopLeftRadius : "0") || 0) + 2);
  let visible = !!el.offsetParent && r.width > 40 && r.height > 40 && !document.body.classList.contains("resizing");
  for (let i = 0; visible && i < 8; i++) for (let j = 0; j < 8; j++) {
    const at = document.elementFromPoint(r.left + inset + (i / 7) * (r.width - 2 * inset), r.top + inset + (j / 7) * (r.height - 2 * inset));
    if (!at || !el.contains(at)) { visible = false; break; }
  }
  return { x: Math.round(r.left * dpr), y: Math.round(r.top * dpr), width: Math.round(r.width * dpr), height: Math.round(r.height * dpr), visible };
}

function AgentPage({ id, url, visible, onError, onNavigate, takeControl }: {
  id: string;
  url?: string;
  visible: boolean;
  onError: (error: string) => void;
  onNavigate: (page: { title: string; url: string }) => void;
  takeControl: () => void;
}) {
  const [frame, setFrame] = useState("");
  const [slow, setSlow] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setSlow(true), 3000); return () => clearTimeout(timer); }, []);
  const callbacks = useRef({ onError, onNavigate });
  callbacks.current = { onError, onNavigate };
  useEffect(() => {
    if (!visible || !url) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let frames = 0;
    let lastAddress = "";
    let lastTitle = "";
    const update = async () => {
      try {
        await (opening.get(id) ?? (started.has(id) ? undefined : openAgentTab(id, url)));
        if (cancelled) return;
        const shot = await browserCdp(id, "Page.captureScreenshot", { format: "jpeg", quality: 60 });
        if (cancelled) return;
        setFrame(`data:image/jpeg;base64,${shot.data}`);
        if (frames++ % 5 === 0) {
          const details = await browserCdp(id, "Runtime.evaluate", {
            expression: "({title: document.title, url: location.href})", returnByValue: true,
          });
          const page = details.result?.value;
          if (!cancelled && page && /^https?:\/\//i.test(page.url) && (page.url !== lastAddress || page.title !== lastTitle)) {
            lastAddress = page.url;
            lastTitle = page.title;
            callbacks.current.onNavigate(page);
          }
        }
        if (!cancelled) timer = setTimeout(update, 200);
      } catch (error) {
        if (!cancelled) callbacks.current.onError(String(error));
      }
    };
    // Let an approved agent open its target before the first viewport request.
    timer = setTimeout(update, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [id, visible, url]);

  const inputQueue = useRef<Promise<unknown>>(Promise.resolve());
  const sendInput = (method: string, params: object) => {
    inputQueue.current = inputQueue.current.then(() => browserCdp(id, method, params))
      .catch((error) => callbacks.current.onError(String(error)));
    return inputQueue.current;
  };
  const modifiers = (event: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) =>
    Number(event.altKey) | Number(event.ctrlKey) * 2 | Number(event.metaKey) * 4 | Number(event.shiftKey) * 8;
  const position = (event: ReactMouseEvent<HTMLImageElement>) => {
    const image = event.currentTarget;
    const rect = image.getBoundingClientRect();
    return { x: (event.clientX - rect.left) * image.naturalWidth / rect.width,
      y: (event.clientY - rect.top) * image.naturalHeight / rect.height };
  };
  const mouse = (type: string, event: ReactMouseEvent<HTMLImageElement>) => {
    if (event.button !== 0) return;
    takeControl();
    if (type === "mousePressed") event.currentTarget.focus();
    void sendInput("Input.dispatchMouseEvent", { type, ...position(event), button: "left",
      clickCount: event.detail || 1, modifiers: modifiers(event) });
  };
  const wheel = (event: WheelEvent<HTMLImageElement>) => {
    takeControl();
    void sendInput("Input.dispatchMouseEvent", { type: "mouseWheel", ...position(event),
      deltaX: event.deltaX, deltaY: event.deltaY, modifiers: modifiers(event) });
  };
  const key = (type: string, event: ReactKeyEvent<HTMLImageElement>) => {
    if (event.key === "Tab" || event.isDefaultPrevented()) return;
    if (event.ctrlKey && ["l", "h", "f"].includes(event.key.toLowerCase())) return;
    event.preventDefault();
    takeControl();
    const text = event.key.length === 1 && !event.ctrlKey && !event.metaKey ? event.key : "";
    void sendInput("Input.dispatchKeyEvent", { type, key: event.key, code: event.code,
      windowsVirtualKeyCode: event.keyCode, modifiers: modifiers(event),
      ...(type === "keyDown" && text ? { text, unmodifiedText: text } : {}) });
  };
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden">
      {!frame && slow && visible && url && <p role="status" className="max-w-sm p-4 text-center text-small text-muted-foreground">Opening the page. The first time, Vmux also downloads the browser for agents (130 MB), which can take a few minutes.</p>}
      {frame && <img src={frame} alt="Agent page" aria-label="Agent page viewport" draggable={false}
        tabIndex={0} className="block h-auto max-h-full w-auto max-w-full"
        onMouseDown={(event) => mouse("mousePressed", event)} onMouseUp={(event) => mouse("mouseReleased", event)}
        onWheel={wheel} onKeyDown={(event) => key("keyDown", event)} onKeyUp={(event) => key("keyUp", event)} />}
    </div>
  );
}

export function BrowserView({ id, agent, url, visible, onChange }: { id: string; agent?: string; url?: string; visible: boolean; onChange: (patch: { url?: string; title?: string }) => void }) {
  const [address, setAddress] = useState(url ?? "");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [history, setHistory] = useState(false);
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<boolean | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const searchVersion = useRef(0);
  const previousQuery = useRef("");
  const control = useControl(id);
  const host = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const change = useRef(onChange);
  change.current = onChange;
  const last = useRef(url);
  const action = (action: string, value = "") => {
    if (!inTauri) return Promise.reject(new Error("Page inspection is available only in the Vmux app."));
    return invoke<boolean | null>("browser_go", { id, action, url: value });
  };
  const inspect = (kind: string) => { void action(kind).catch((e) => setError(String(e))); };
  const openFind = () => {
    setHistory(false); setFinding(true);
    requestAnimationFrame(() => { searchInput.current?.focus(); searchInput.current?.select(); });
  };
  const closeFind = () => {
    searchVersion.current++; setFinding(false); setFound(null);
    void action("find-start").then(() => action("focus")).catch((e) => setError(String(e)));
  };
  const find = (kind: string, value = query) => {
    setFound(null);
    const version = ++searchVersion.current;
    const next = previousQuery.current !== value ? "find-start" : kind;
    previousQuery.current = value;
    void action(next, value).then((result) => { if (version === searchVersion.current) setFound(result); })
      .catch((e) => { if (version === searchVersion.current) setError(String(e)); });
  };
  const go = (text: string) => {
    if (!text.trim()) return;
    const next = toUrl(text);
    setHistory(false); setError(""); setAddress(next);
    last.current = next;
    change.current({ url: next });
    if (started.has(id)) browserGo(id, "url", next).catch((e) => setError(String(e)));
  };
  useEffect(() => {
    clearTimeout(closing.get(id));
    const stop = onBrowser(id, (e) => {
      if (e.open) { go(e.open); return; }
      if (e.loading !== undefined) setLoading(e.loading);
      if (e.url && e.url !== "about:blank") {
        last.current = e.url;
        if (document.activeElement !== input.current) setAddress(e.url);
        if (e.loading === false) remember(e.url);
        change.current({ url: e.url });
      }
      if (e.title) { change.current({ title: e.title }); if (last.current) remember(last.current, e.title); }
    });
    return () => {
      stop();
      if (!agent) closing.set(id, setTimeout(() => { started.delete(id); forgetTab(id); browserClose(id).catch(() => {}); }, 1000));
    };
  }, [id, agent]);
  // Follows the component's place on screen; cheap, and it also notices anything that covers it.
  const hasUrl = !!url;
  useEffect(() => {
    if (!hasUrl || agent) return;
    let sent = "";
    const sync = () => {
      // The host is gone while the history list shows.
      const bounds = host.current ? measure(host.current) : { x: 0, y: 0, width: 100, height: 100, visible: false };
      if (!started.has(id)) {
        if (!bounds.visible) return; // Loads when first shown.
        started.add(id);
        browserOpen(id, last.current!, bounds, !!agent).catch((e) => { started.delete(id); setError(String(e)); clearInterval(timer); });
      }
      const key = JSON.stringify(bounds);
      if (key !== sent) { sent = key; browserBounds(id, bounds).catch(() => { sent = ""; }); }
    };
    const timer = setInterval(sync, 100);
    return () => clearInterval(timer);
  }, [id, hasUrl, error, agent]);
  useEffect(() => { if (visible && !url) input.current?.focus(); }, [visible]);
  // Ctrl+L and Ctrl+H keep working after the address box lost focus, while this is the pane last used.
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!visible) return;
    const key = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.shiftKey || e.altKey || !["l", "h", "f"].includes(e.key.toLowerCase())) return;
      const at = document.activeElement;
      // Focus elsewhere (another pane, an editor) keeps its own shortcut.
      if (at && at !== document.body && !root.current?.contains(at)) return;
      if (lastUsed !== id) return;
      e.preventDefault();
      if (e.key.toLowerCase() === "l") { setHistory(false); input.current?.focus(); input.current?.select(); }
      else if (e.key.toLowerCase() === "f") openFind();
      else setHistory((v) => !v);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [visible, id]);
  const reload = () => {
    if (agent && last.current && error) {
      setError("");
      void openAgentTab(id, last.current).catch((e) => setError(String(e)));
    } else if (started.has(id)) browserGo(id, "reload").catch((e) => setError(String(e)));
    else setError("");
  };
  const tool = "interactive rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40";
  const visits = history ? loadHistory() : [];
  return (
    <div ref={root} className="flex min-h-0 flex-1 flex-col" onMouseDownCapture={() => { lastUsed = id; }} onFocusCapture={() => { lastUsed = id; }}
      onKeyDownCapture={(e) => { if (finding && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeFind(); } }}>
      <div className="flex items-center gap-1 border-b line p-1">
        <button aria-label="Back" title="Back" disabled={!url} onClick={() => browserGo(id, "back").catch(() => {})} className={tool}><ArrowLeft className="size-4" /></button>
        <button aria-label="Forward" title="Forward" disabled={!url} onClick={() => browserGo(id, "forward").catch(() => {})} className={tool}><ArrowRight className="size-4" /></button>
        <button aria-label="Reload" title="Reload" disabled={!url} onClick={reload} className={tool}><RotateCw className="size-4" /></button>
        <input ref={input} value={address} onChange={(e) => setAddress(e.target.value)} onFocus={(e) => e.currentTarget.select()} spellCheck={false}
          onKeyDown={(e) => { if (e.key === "Enter") { go(address); e.currentTarget.blur(); } if (e.key === "Escape") { setAddress(last.current ?? ""); e.currentTarget.blur(); } }}
          placeholder="Search or enter URL" aria-label="Address" className="min-w-0 flex-1 rounded-md border line bg-background px-2 py-1 text-small outline-none focus:border-primary" />
        <button aria-label="History" title="History (Ctrl+H)" aria-pressed={history} onClick={() => setHistory((v) => !v)} className={tool}><History className="size-4" /></button>
        <button aria-label="Browser actions" title="Browser actions" disabled={!url} className={tool} onClick={(e) => openMenu(e, [
          { label: "Open DevTools / Inspect Element", disabled: !!agent || !started.has(id) || !!control.by, run: () => inspect("devtools") },
          { label: "Find in Page", hint: "Ctrl+F", disabled: !started.has(id), run: openFind },
          { label: "Copy URL", run: () => { void navigator.clipboard.writeText(last.current ?? "").catch((e) => setError(String(e))); } },
          { label: "Open Externally", disabled: !!agent || !started.has(id) || !!control.by, run: () => inspect("external") },
        ])}><Ellipsis className="size-4" /></button>
      </div>
      {finding && <div role="search" aria-label="Find in page" className="flex flex-wrap items-center gap-2 bg-card p-2 text-small text-foreground">
        <input ref={searchInput} aria-label="Find in page" value={query} onChange={(e) => { searchVersion.current++; setQuery(e.target.value); setFound(null); }}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); find(e.shiftKey ? "find-previous" : "find"); } }}
          className="min-w-0 flex-1 rounded-md border line bg-card p-2 outline-none focus:border-ring" />
        <span role="status">{found === false && query ? "No results" : found ? "Match found" : "Enter to find"}</span>
        <button aria-label="Previous page match" title="Previous (Shift+Enter)" disabled={!query} onClick={() => find("find-previous")} className={tool}><ArrowUp className="size-4" /></button>
        <button aria-label="Next page match" title="Next (Enter)" disabled={!query} onClick={() => find("find")} className={tool}><ArrowDown className="size-4" /></button>
        <button aria-label="Close page search" title="Close (Escape)" onClick={closeFind} className={tool}><X className="size-4" /></button>
      </div>}
      {agent && control.by && <div className="flex items-center gap-2 border-b line p-1 text-small">
        <span role="status" className="flex-1">{control.by} is controlling this tab.</span>
        <IconButton label="Stop the agent" icon={Square} className="[&_svg]:size-3 [&_svg]:fill-current" onClick={() => stopControl(id)} />
      </div>}
      <div className="h-0.5 shrink-0">{loading && <div className="h-full w-1/3 bg-primary" role="status" aria-label="Loading" />}</div>
      {error && (
        <div role="alert" className="flex items-center gap-2 bg-destructive-bg p-3 text-small">
          <p className="min-w-0 flex-1 text-destructive">{error}</p>
          {url && <IconButton label="Retry" icon={RotateCw} onClick={reload} />}
        </div>
      )}
      {history ? (
        <ul className="min-h-0 flex-1 overflow-auto p-2">
          {visits.map((v) => (
            <li key={v.url}><button onClick={() => go(v.url)} className="flex w-full flex-col rounded-md px-2 py-1 text-left hover:bg-accent">
              <span className="max-w-full truncate text-small">{v.title || v.url}</span><span className="max-w-full truncate text-tiny text-muted-foreground">{v.url}</span></button></li>
          ))}
          {visits.length
            ? <li><button onClick={() => { localStorage.removeItem(HISTORY); setHistory(false); }} className="rounded-md px-2 py-1 text-small text-destructive hover:bg-accent">Clear history</button></li>
            : <li className="p-2 text-small text-muted-foreground">No pages visited yet.</li>}
        </ul>
      ) : agent ? (
        <AgentPage id={id} url={url} visible={visible && !error} onError={setError}
          takeControl={() => { if (control.by) stopControl(id); }}
          onNavigate={(page) => {
            if (page.url !== last.current) {
              last.current = page.url;
              if (document.activeElement !== input.current) setAddress(page.url);
            }
            change.current(page);
          }} />
      ) : (
        <div ref={host} className="flex min-h-0 flex-1 flex-col">
          {!url && (
            <div className="m-auto flex w-72 max-w-full flex-col gap-1 text-small">
              <button onClick={() => input.current?.focus()} className="flex items-center gap-2 rounded-md px-3 py-2 text-left hover:bg-accent"><Link className="size-4" /><span className="flex-1">Open address…</span><kbd className="text-tiny text-muted-foreground">Ctrl+L</kbd></button>
              <button onClick={() => setHistory(true)} className="flex items-center gap-2 rounded-md px-3 py-2 text-left hover:bg-accent"><History className="size-4" /><span className="flex-1">History</span><kbd className="text-tiny text-muted-foreground">Ctrl+H</kbd></button>
              {!inTauri && <p className="px-3 text-tiny text-muted-foreground">Pages open only in the Vmux app.</p>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
