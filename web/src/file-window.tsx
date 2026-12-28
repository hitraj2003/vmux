// A file, diff or terminal in its own window, without the rest of the app. Opened from a tab's right-click menu.
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { installFileCloseGuard } from "./components/file-close-guard";
import { jumpTo } from "./components/file-state";
import { watchRoots } from "./components/file-watch";
import type { RevisionDiff } from "./api";
import { ToastProvider } from "./components/toast";
import { Titlebar } from "./components/titlebar";
import { DiffViewer, FileViewer, type ViewerKind } from "./components/viewers";
import { inTauri } from "./engine";
import { textSize, useSettings } from "./settings/appearance";
import { SettingsProvider, useVmuxSettings } from "./settings/store";

export interface FileWindowTarget { folder: string; path: string; kind: "file" | "diff" | "terminal"; staged?: boolean; viewer?: ViewerKind; revision?: RevisionDiff; line?: number }

const TerminalSurface = lazy(() => import("./components/terminal").then((m) => ({ default: m.TerminalSurface })));

/** Opens the window; resolves once it exists, so a moved tab closes only after that. */
export async function openFileWindow(target: FileWindowTarget) {
  const url = `index.html?window=${encodeURIComponent(JSON.stringify(target))}`;
  if (!inTauri) { window.open(`/${url}`); return; }
  const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  const name = target.kind === "terminal" ? "Terminal" : target.path.split(/[\\/]/).pop() ?? target.path;
  const win = new WebviewWindow(`file-${Date.now().toString(36)}`, {
    url, title: `${name} — Vmux`, width: 960, height: 720, minWidth: 480, minHeight: 320,
    decorations: false, transparent: true, dragDropEnabled: false,
    // Tauri reads this one, but its types do not list it yet.
    ...{ browserAcceleratorKeys: false },
  });
  await new Promise<void>((resolve, reject) => {
    win.once("tauri://created", () => resolve());
    win.once("tauri://error", (e) => reject(new Error(String(e.payload))));
  });
}

async function closeWindow() {
  if (!inTauri) { window.close(); return; }
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().close();
}

export function FileWindow({ target }: { target: FileWindowTarget }) {
  return <SettingsProvider><ToastProvider><Body target={target} /></ToastProvider></SettingsProvider>;
}

function Body({ target }: { target: FileWindowTarget }) {
  useSettings();
  const prefs = useVmuxSettings();
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const [name] = useState(() => target.kind === "terminal" ? "Terminal" : target.path.split(/[\\/]/).pop() ?? target.path);
  useEffect(() => {
    installFileCloseGuard();
    watchRoots([target.folder]);
    document.title = `${name} — Vmux`;
    prefsRef.current.setFolder(target.folder);
    if (target.line) jumpTo(target.path, { line: target.line });
    let off: (() => void) | undefined, gone = false;
    if (inTauri) import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().onCloseRequested(async () => {
      if (target.kind === "terminal") { (await import("./components/terminal")).closeShells(); return; }

    })).then((stop) => { if (gone) stop(); else off = stop; });
    return () => { gone = true; off?.(); };
  }, []);
  useEffect(() => {
    const resize = (dir: 1 | -1 | 0) => {
      const [key, base, min, max, step] = textSize(target.kind === "terminal");
      const now = Number(prefsRef.current.values[key]) || base;
      prefsRef.current.set(key, dir ? Math.min(max, Math.max(min, now + dir * step)) : base, "user");
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F5" && target.kind !== "terminal") e.preventDefault();
      if (!e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();
      // The shell keeps its own Ctrl keys; only the text size keys are the window's.
      if (["=", "+", "-", "_", "0"].includes(key)) e.stopPropagation();
      else if (target.kind === "terminal") return;
      if (["=", "+"].includes(key)) { e.preventDefault(); resize(1); }
      else if (["-", "_"].includes(key)) { e.preventDefault(); resize(-1); }
      else if (key === "0") { e.preventDefault(); resize(0); }
      else if (key === "w") { e.preventDefault(); closeWindow(); }
      else if (!e.shiftKey && ["r", "p", "j"].includes(key)) e.preventDefault();
    };
    let wheelAt = 0;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || (e.target as HTMLElement | null)?.closest(".image-stage")) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (performance.now() - wheelAt < 60) return;
      wheelAt = performance.now();
      resize(e.deltaY < 0 ? 1 : -1);
    };
    const onMenu = (e: MouseEvent) => {
      if (!(e.target as HTMLElement | null)?.closest("input, textarea, .terminal-host") && !window.getSelection()?.toString()) e.preventDefault();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("wheel", onWheel, { capture: true, passive: false });
    window.addEventListener("contextmenu", onMenu);
    return () => { window.removeEventListener("keydown", onKey, true); window.removeEventListener("wheel", onWheel, true); window.removeEventListener("contextmenu", onMenu); };
  }, []);
  return (
    <div className="flex h-full flex-col text-foreground">
      <Titlebar title={`${name} — Vmux`} />
      <div className="app-shell flex min-h-0 flex-1">
        <main className="surface flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl">
          {!prefs.loaded ? null : target.kind === "terminal"
            ? <Suspense fallback={null}><TerminalSurface id="window" cwd={target.folder} active onExit={closeWindow} /></Suspense>
            : target.kind === "diff"
            ? <DiffViewer folder={target.folder} path={target.path} staged={!!target.staged} revision={target.revision} onClose={closeWindow} />
            : <FileViewer folder={target.folder} path={target.path} viewer={target.viewer} onClose={closeWindow} />}
        </main>
      </div>
    </div>
  );
}
