// A question before something that can't be taken back, in the app's own dialog. Works outside React, like confirm().
import { createRoot } from "react-dom/client";
import { Button, Dialog } from "../ui";

/** Resolves true when the user agrees. Escape, Cancel and a click outside mean no. */
export function askFirst({ title, body, action, danger }: { title: string; body: string; action: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) => {
    const host = document.createElement("div"), before = document.activeElement;
    document.body.append(host);
    const root = createRoot(host);
    const end = (yes: boolean) => { root.unmount(); host.remove(); if (before instanceof HTMLElement && before.isConnected) before.focus(); resolve(yes); };
    root.render(<Dialog open title={title} onClose={() => end(false)} footer={<>
      <Button autoFocus={danger} onClick={() => end(false)}>Cancel</Button>
      <Button autoFocus={!danger} variant={danger ? "danger" : "primary"} onClick={() => end(true)}>{action}</Button>
    </>}>
      <p className="text-small break-words">{body}</p>
    </Dialog>);
  });
}
