export interface SearchCommand { id: string; label: string; group: string; hint?: string; aliases?: string[] }
/** Exact labels win, followed by prefixes, substrings, then compact subsequences. */
export function commandScore(command: SearchCommand, query: string): number {
  const label = command.label.toLowerCase();
  const text = `${label} ${command.group} ${command.hint ?? ""} ${(command.aliases ?? []).join(" ")}`.toLowerCase();
  const needle = query.trim().toLowerCase();
  if (needle && label === needle) return 100000;
  const words = needle.split(/\s+/).filter(Boolean);
  let score = needle && label.startsWith(needle) ? 10000 : 0;
  for (const word of words) {
    if (label === word) { score += 10000; continue; }
    if (label.startsWith(word)) { score += 1000; continue; }
    if (text.includes(word)) { score += 500; continue; }
    let cursor = 0, first = -1, last = -1;
    for (const char of word) {
      const at = text.indexOf(char, cursor);
      if (at < 0) return -1;
      if (first < 0) first = at;
      last = at; cursor = at + 1;
    }
    score += 100 / (1 + last - first - word.length + 1);
  }
  return score;
}
export function rankCommands<T extends SearchCommand>(commands: T[], query: string, recent: string[]): T[] {
  const recency = (id: string) => { const at = recent.indexOf(id); return at < 0 ? 0 : recent.length - at; };
  return commands.map((command, index) => ({ command, index, score: commandScore(command, query) }))
    .filter((item) => item.score >= 0)
    .sort((a, b) => b.score - a.score || recency(b.command.id) - recency(a.command.id) || a.index - b.index)
    .map((item) => item.command);
}
