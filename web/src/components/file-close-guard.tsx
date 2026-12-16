import { createRoot } from "react-dom/client";
import { useState } from "react";
import { Button, Dialog } from "../ui";
import { inTauri } from "../engine";
import { dirtyDocuments } from "./file-document";

let installed = false;
/** One close handler per window, retained even when the last dirty view unmounts. */
export function installFileCloseGuard() {
  if (installed || !inTauri) return;
  installed = true;
  void import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
    const win = getCurrentWindow();
    let allowed = false, showing = false;
    await win.onCloseRequested((event) => {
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
          <Button disabled={busy} onClick={() => { void close().catch((e) => setError(String(e))); }}>Discard and close</Button>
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
