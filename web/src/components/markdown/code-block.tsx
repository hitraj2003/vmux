import { Check, Copy, FileInput } from "lucide-react";
import { IconButton } from "../icon-button";
import { useEffect, useState } from "react";
import { classHighlighter, highlightTree } from "@lezer/highlight";
import type { LanguageSupport } from "@codemirror/language";

async function language(name: string): Promise<LanguageSupport | null> {
  if (/^(js|jsx|javascript|ts|tsx|typescript|mjs|cjs)$/.test(name)) return (await import("@codemirror/lang-javascript")).javascript({ typescript: /^(ts|tsx|typescript)$/.test(name), jsx: /^(jsx|tsx)$/.test(name) });
  if (/^(json|jsonc|json5)$/.test(name)) return (await import("@codemirror/lang-json")).json();
  if (name === "css") return (await import("@codemirror/lang-css")).css();
  if (/^(html|xml|svg)$/.test(name)) return (await import("@codemirror/lang-html")).html();
  if (/^(py|python)$/.test(name)) return (await import("@codemirror/lang-python")).python();
  if (/^(rs|rust)$/.test(name)) return (await import("@codemirror/lang-rust")).rust();
  if (/^(md|markdown)$/.test(name)) return (await import("@codemirror/lang-markdown")).markdown();
  return null;
}

export default function CodeBlock({ code, name, onInsert }: { code: string; name: string; onInsert?: (code: string) => void | Promise<void> }) {
  const [tokens, setTokens] = useState<{ code: string; spans: { from: number; to: number; className: string }[] } | null>(null);
  const [copied, setCopied] = useState("");
  useEffect(() => {
    let live = true;
    language(name.toLowerCase()).then((support) => {
      const spans: { from: number; to: number; className: string }[] = [];
      if (support) highlightTree(support.language.parser.parse(code), classHighlighter, (from, to, className) => spans.push({ from, to, className }));
      if (live) setTokens({ code, spans });
    }).catch(() => { if (live) setTokens(null); });
    return () => { live = false; };
  }, [code, name]);
  const pieces: React.ReactNode[] = [];
  let from = 0;
  for (const span of tokens?.code === code ? tokens.spans : []) {
    if (span.from > from) pieces.push(code.slice(from, span.from));
    pieces.push(<span key={span.from} className={span.className}>{code.slice(span.from, span.to)}</span>);
    from = span.to;
  }
  pieces.push(code.slice(from));
  return <div className="md-code-block overflow-hidden rounded-md border border-border bg-muted">
    <div className="md-code-toolbar flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-1 text-small text-muted-foreground"><span className="flex-1">{name || "text"}</span>{/failed/.test(copied) && <span>{copied}</span>}<IconButton label={copied === "Copied" ? "Copied" : "Copy code"} icon={copied === "Copied" ? Check : Copy} onClick={async () => {
      try { await navigator.clipboard.writeText(code); setCopied("Copied"); } catch { setCopied("Copy failed"); }
    }} />{onInsert && <IconButton label="Insert into selected editor" icon={copied === "Inserted" ? Check : FileInput} onClick={async () => {
      try { await onInsert(code); setCopied("Inserted"); } catch (error) { setCopied(`Insert failed: ${error}`); }
    }} />}<span className="md-sr-only sr-only" role="status">{copied}</span></div>
    <pre className="overflow-auto p-3 text-small"><code className={name ? `language-${name}` : undefined}>{pieces}</code></pre>
  </div>;
}
