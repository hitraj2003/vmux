import { createRoot } from "react-dom/client";
import { useState } from "react";
import { Button, Dialog } from "../ui";
import { inTauri } from "../engine";
import { dirtyDocuments, discardDocument, type FileDocument } from "./file-document";
import { folderName } from "./home";

let asking = Promise.resolve();
/** Asks what to do with unsaved files before their tabs close. Resolves true when they may close: saved, or given up. */
export function settleUnsaved(docs: FileDocument[]): Promise<boolean> {
  const ask = () => new Promise<boolean>((resolve) => {
    const left = docs.filter((doc) => doc.dirty);
    if (!left.length) { resolve(true); return; }
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const end = (close: boolean) => { root.unmount(); host.remove(); resolve(close); };
    function Prompt() {
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState("");
      const one = left.length === 1;
      return <Dialog open title={one ? `Save changes to ${folderName(left[0].path)}?` : `Save changes to ${left.length} files?`} onClose={() => { if (!busy) end(false); }} footer={<>
        <Button disabled={busy} onClick={() => end(false)}>Cancel</Button>
        <Button disabled={busy} onClick={() => { left.forEach(discardDocument); end(true); }}>Don't save</Button>
        <Button variant="primary" autoFocus disabled={busy} onClick={async () => {
          setBusy(true); setError("");
          try { await Promise.all(left.map((doc) => doc.save())); end(true); } catch (e) { setError(String(e)); setBusy(false); }
        }}>{busy ? "Saving…" : one ? "Save" : "Save all"}</Button>
      </>}>
        <p className="text-small text-muted-foreground">Your changes will be lost if you don't save them.</p>
        {!one && <ul className="max-h-48 overflow-auto text-small">{left.map((doc) => <li key={doc.path}>{doc.path}</li>)}</ul>}
        {error && <p role="alert" className="text-small text-destructive">{error}</p>}
      </Dialog>;
    }
    root.render(<Prompt />);
  });
  const next = asking.then(ask);
  asking = next.then(() => {}, () => {});
  return next;
}

let installed = false;
/** One close handler per window, retained even when the last dirty view unmounts. */
export function installFileCloseGuard() {
  if (installed || !inTauri) return;
  installed = true;
  void import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
    const win = getCurrentWindow();
    let allowed = false, showing = false;
    await win.onCloseRequested((event) => {
      // Closing the native window ends the page without "pagehide", so anything still waiting to be saved is told here.
      window.dispatchEvent(new Event("vmux-closing"));
      if (allowed || !dirtyDocuments().length) return;
      event.preventDefault();
      if (showing) return;
      showing = true;
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      const cancel = () => { root.unmount(); host.remove(); showing = false; };
      const close = async () => {
        allowed = true;
        try { await win.close(); cancel(); } catch (e) { allowed = false; throw e; }
      };
      function Prompt() {
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState("");
        return <Dialog open title="Unsaved files" onClose={() => { if (!busy) cancel(); }} footer={<>
          <Button disabled={busy} onClick={cancel} autoFocus>Cancel</Button>
          <Button disabled={busy} onClick={() => { dirtyDocuments().forEach(discardDocument); void close().catch((e) => setError(String(e))); }}>Discard and close</Button>
          <Button variant="primary" disabled={busy} onClick={async () => {
            setBusy(true); setError("");
            try {
              await Promise.all(dirtyDocuments().map((doc) => doc.save()));
              if (dirtyDocuments().length) throw new Error("Files changed while saving. Save again before closing.");
              await close();
            } catch (e) { setError(String(e)); setBusy(false); }
          }}>{busy ? "Saving…" : "Save all and close"}</Button>
        </>}>
          <p className="text-small text-foreground">Save your changes before closing?</p>
          <ul className="text-small text-muted-foreground">{dirtyDocuments().map((doc) => <li key={doc.path}>{doc.path}</li>)}</ul>
          {error && <p role="alert" className="text-small text-destructive">{error}</p>}
        </Dialog>;
      }
      root.render(<Prompt />);
    });
  }).catch(() => { installed = false; });
}
