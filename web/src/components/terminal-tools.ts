import type { Terminal } from "@xterm/xterm";

interface Cell { x: number; y: number; width: number }
export interface TerminalText { text: string; cells: Cell[] }
export interface TerminalMatch { start: Cell; end: Cell }

/** One row with the rows it wraps over, a range of rows, or everything. Keep UTF-16 offsets aligned with terminal cells, including wide and combined characters. */
export function terminalText(term: Pick<Terminal, "buffer" | "cols">, row?: number, range?: [number, number]): TerminalText[] {
  const buffer = term.buffer.active;
  let first = range?.[0] ?? row ?? 0, last = range?.[1] ?? row ?? buffer.length - 1;
  if (row !== undefined) {
    while (first > 0 && buffer.getLine(first)?.isWrapped) first--;
    while (last + 1 < buffer.length && buffer.getLine(last + 1)?.isWrapped) last++;
  }
  const lines: TerminalText[] = [];
  for (let y = first; y <= last; y++) {
    const line = buffer.getLine(y);
    if (!line) continue;
    if (!line.isWrapped || !lines.length) lines.push({ text: "", cells: [] });
    const out = lines[lines.length - 1];
    const length = line.translateToString(!buffer.getLine(y + 1)?.isWrapped).length;
    let text = "";
    for (let x = 0; x < term.cols; x++) {
      const cell = line.getCell(x);
      if (!cell || !cell.getWidth()) continue;
      const chars = cell.getChars() || " ";
      if (text.length >= length) break;
      text += chars;
      for (let i = 0; i < chars.length; i++) out.cells.push({ x, y, width: cell.getWidth() });
    }
    out.text += text;
  }
  return lines;
}

export function terminalMatches(lines: TerminalText[], query: string): TerminalMatch[] {
  if (!query) return [];
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  return lines.flatMap(({ text, cells }) => [...text.matchAll(pattern)].map((match) => ({
    start: cells[match.index!], end: cells[match.index! + match[0].length - 1],
  })));
}

export interface TerminalLink extends TerminalMatch {
  text: string; url?: string; path?: string; line?: number; column?: number;
}

export function terminalLinks(lines: TerminalText[], cwd: string): TerminalLink[] {
  const pattern = /https?:\/\/[^\s<>"']+|"[^"\r\n]+"(?::\d+(?::\d+)?)|'[^'\r\n]+'(?::\d+(?::\d+)?)|"[^"\r\n]+:\d+(?::\d+)?"|'[^'\r\n]+:\d+(?::\d+)?'|(?:[A-Za-z]:[\\/]|\\\\)[^<>"'|?\r\n]*?:\d+(?::\d+)?|(?:\.{0,2}[\\/])?[\w@.-]+(?:[\\/][\w@. -]+)*:\d+(?::\d+)?/gi;
  return lines.flatMap(({ text, cells }) => [...text.matchAll(pattern)].flatMap<TerminalLink>((match) => {
    const raw = match[0];
    const value = /^https?:\/\//i.test(raw) ? raw.replace(/[.,;!?)\]}]+$/, "") : raw;
    const range = { text: value, start: cells[match.index!], end: cells[match.index! + value.length - 1] };
    if (/^https?:\/\//i.test(value)) return [{ ...range, url: value }];
    const location = value.replace(/^["']|["']$/g, "").replace(/["'](?=:\d)/, "").match(/^(.*?):([1-9]\d*)(?::([1-9]\d*))?$/);
    if (!location) return [];
    const path = /^(?:[a-z]:[\\/]|[\\/])/i.test(location[1]) ? location[1] : `${cwd}\\${location[1]}`;
    return [{ ...range, path: path.replace(/\//g, "\\"), line: Number(location[2]), column: Number(location[3] ?? 1) }];
  }));
}
