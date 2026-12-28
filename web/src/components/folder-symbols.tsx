// Go to a function, class or other name anywhere in the open folders (Ctrl+Alt+O).
import { useEffect, useRef, useState } from "react";
import { fullPath } from "./file-state";
import { isInside } from "./file-watch";
import type { LanguageFound } from "./file-language-project";
import { runningIn } from "./file-language-service";
import { languageFor } from "./languages";
import { PickList } from "./pick-list";
import { textFind } from "./symbols";

const SHOWN = 200;

/** Language services that are ready answer for their own files; every other file is read as text. One that is still
 *  starting, or finds nothing because it is still reading the project, must not hide what the text has. */
export async function findSymbols(folders: string[], query: string): Promise<LanguageFound[]> {
  const lists = await Promise.all(folders.map(async (folder) => {
    const services = runningIn(folder).filter(({ backend }) => backend.state === "ready");
    const answers = await Promise.all(services.map(async ({ backend, language }) => {
      try {
        const found = await backend.request<LanguageFound[] | null>({ method: "find", path: "", position: 0, name: query });
        return found?.length && { found: found.filter((s) => isInside(s.path, folder)), covers: (path: string) => isInside(path, backend.root) && languageFor(path).server === language };
      } catch { return null; }
    }));
    const known = answers.filter((answer) => !!answer);
    // Folders are read one after another: a newer search stops an older one.
    return { folder, known };
  }));
  const all: LanguageFound[] = [];
  for (const { folder, known } of lists) {
    all.push(...known.flatMap((answer) => answer.found));
    all.push(...(await textFind(folder, query)).filter((s) => !known.some((answer) => answer.covers(s.path))));
  }
  const text = query.toLowerCase(), seen = new Set<string>();
  const rank = ({ name }: LanguageFound) => { const n = name.toLowerCase(); return n === text ? 0 : n.startsWith(text) ? 1 : n.includes(text) ? 2 : 3; };
  return all.filter((s) => { const id = `${s.path.toLowerCase()}:${s.line}:${s.name}`; return !seen.has(id) && !!seen.add(id); })
    .sort((a, b) => rank(a) - rank(b) || a.name.length - b.name.length).slice(0, SHOWN);
}

export function FolderSymbols({ folders, open, onClose, onOpen }: { folders: string[]; open: boolean; onClose: () => void; onOpen: (path: string, line: number, column?: number) => void }) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ query: string; list: LanguageFound[]; error?: string }>({ query: "", list: [] });
  const roots = useRef(folders);
  roots.current = folders;
  useEffect(() => { if (open) { setQuery(""); setFound({ query: "", list: [] }); } }, [open]);
  useEffect(() => {
    const text = query.trim();
    if (!open || !text) { setFound({ query: "", list: [] }); return; }
    let live = true;
    const timer = setTimeout(() => {
      findSymbols(roots.current, text).then((list) => { if (live) setFound({ query: text, list }); })
        .catch((e) => { if (live && String(e) !== "STALE") setFound({ query: text, list: [], error: String(e) }); });
    }, 150);
    return () => { live = false; clearTimeout(timer); };
  }, [open, query]);
  const place = (path: string) => { const root = folders.find((folder) => isInside(path, folder)); return root ? path.slice(root.replace(/[\\/]+$/, "").length + 1) : path; };
  return <PickList open={open} title="Go to symbol in folder" placeholder="Name of a function, class or type" onType={setQuery} onClose={onClose}
    empty={!query.trim() ? "Type part of a name." : found.query !== query.trim() ? "Searching…" : found.error ? `Could not search: ${found.error}` : "Nothing with this name."}
    items={query.trim() ? found.list.map((s, i) => ({ id: String(i), label: s.name, detail: [s.kind, s.container && `in ${s.container}`, `${place(s.path)}:${s.line}`].filter(Boolean).join(", ") })) : []}
    onPick={(item) => { const s = found.list[Number(item.id)]; if (s) onOpen(fullPath(s.path, folders[0] ?? ""), s.line, s.column); }} />;
}
