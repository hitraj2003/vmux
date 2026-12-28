// Fuzzy search over file paths, for Go to file and "@" in the chat box.

/** The best matches first: letters in order, with runs of letters and matches in the file name ahead. */
export function matchFiles(files: string[], query: string, limit = 60): string[] {
  const q = query.toLowerCase().replace(/\s+/g, "").replace(/\//g, "\\");
  if (!q) return files.slice(0, limit);
  const scored: [number, string][] = [];
  for (const f of files) {
    const name = f.toLowerCase().replace(/\//g, "\\");
    let at = -1, score = 0, last = -2;
    for (const ch of q) {
      at = name.indexOf(ch, at + 1);
      if (at < 0) break;
      score += at === last + 1 ? 3 : 1;
      last = at;
    }
    if (at < 0) continue;
    const base = name.slice(name.lastIndexOf("\\", name.length - 2) + 1);
    if (base.includes(q)) score += 20;
    scored.push([score - f.length * 0.01, f]);
  }
  return scored.sort((a, b) => b[0] - a[0]).slice(0, limit).map(([, f]) => f);
}

/** The "@path" being typed before the caret: where it starts and what is typed so far. */
export function atQuery(text: string, caret: number): { from: number; query: string } | null {
  const match = /(?:^|[\s(])@("[^"\n]*|[^\s"@]*)$/.exec(text.slice(0, caret));
  return match ? { from: caret - match[1].length - 1, query: match[1].replace(/^"/, "") } : null;
}

/** Files with the folders they are in; folders end with a slash. */
export function withFolders(files: string[]): string[] {
  const folders = new Set<string>();
  for (const f of files) for (let i = f.search(/[\\/]/); i >= 0; ) { folders.add(f.slice(0, i + 1)); const next = f.slice(i + 1).search(/[\\/]/); i = next < 0 ? -1 : i + 1 + next; }
  return [...files, ...folders];
}
