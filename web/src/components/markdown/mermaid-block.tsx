import { useEffect, useId, useRef, useState } from "react";
import CodeBlock from "./code-block";

// Mermaid has global configuration; serialize initialization/render across panes.
let queue = Promise.resolve();
export default function MermaidBlock({ code }: { code: string }) {
  const host = useRef<HTMLDivElement>(null);
  const id = `md-diagram-${useId().replace(/[^\w-]/g, "")}`;
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    const render = () => {
      queue = queue.catch(() => {}).then(async () => {
        const { default: mermaid } = await import("mermaid");
        if (!live || !host.current) return;
        const style = getComputedStyle(host.current);
        const token = (name: string) => style.getPropertyValue(name).trim();
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true,
          theme: "base",
          themeVariables: { darkMode: document.documentElement.dataset.mode === "dark",
            primaryColor: token("--muted"), primaryTextColor: token("--foreground"), primaryBorderColor: token("--primary"),
            mainBkg: token("--muted"), nodeBorder: token("--primary"), nodeTextColor: token("--foreground"),
            clusterBkg: token("--card"), clusterBorder: token("--border"), edgeLabelBackground: token("--card"),
            lineColor: token("--muted-foreground"), secondaryColor: token("--accent"), tertiaryColor: token("--card"),
            background: token("--background"), textColor: token("--foreground"), fontFamily: style.fontFamily, fontSize: token("--text-body-base") } });
        try {
          const { svg } = await mermaid.render(id, code);
          if (live && host.current) { host.current.innerHTML = svg; setError(""); }
        } catch (e) { if (live) setError(`Diagram could not render: ${String(e)}`); }
      }).catch((error) => { if (live) setError(`Diagram could not load: ${String(error)}`); });
    };
    render();
    const observer = new MutationObserver(render);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-mode", "data-theme"] });
    return () => { live = false; observer.disconnect(); };
  }, [code, id]);
  return <div className="md-mermaid">
    <div ref={host} role="img" aria-label="Mermaid diagram" />
    {error && <><p role="status">{error}</p><CodeBlock code={code} name="mermaid" /></>}
  </div>;
}
