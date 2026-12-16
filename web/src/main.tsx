import { Component, StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { FileWindow } from "./file-window";
import "./styles.css";

const target = new URLSearchParams(location.search).get("window");

/** Shows an error in place of a blank window. Chats, tabs and settings are already saved. */
class CrashScreen extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <main className="surface m-2 flex flex-col items-start gap-3 rounded-xl p-6 text-small" role="alert">
        <h1 className="text-title font-semibold text-heading">Vmux hit an error</h1>
        <p>Reload to continue. Open tabs and chats come back; terminals start again and unsaved file edits are lost.</p>
        <button onClick={() => location.reload()} className="interactive rounded-md bg-primary px-3 py-1.5 text-primary-foreground">Reload</button>
        <pre className="max-h-96 max-w-full overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 select-text">{error.stack ?? String(error)}</pre>
      </main>
    );
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <CrashScreen>{target ? <FileWindow target={JSON.parse(target)} /> : <App />}</CrashScreen>
  </StrictMode>,
);
