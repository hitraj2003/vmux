import type { Root } from "mdast";
import type { Plugin } from "unified";

interface Node {
  type: string;
  value?: string;
  depth?: number;
  checked?: boolean | null;
  children?: Node[];
  data?: { hName?: string; hProperties?: Record<string, unknown> };
  position?: { start: { offset?: number; line: number } };
  [key: string]: unknown;
}

export const slug = (text: string) => text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s+/g, "-") || "heading";
const plain = (node: Node): string => node.value ?? node.children?.map(plain).join("") ?? "";
const properties = (node: Node, values: Record<string, unknown>) => {
  node.data = { ...node.data, hProperties: { ...node.data?.hProperties, ...values } };
};

/** Extend parsed text nodes only: code, links, math and HTML stay literal. */
export const remarkObsidian: Plugin<[{ prefix: string }], Root> = ({ prefix }) => (root) => {
  const seen = new Map<string, number>();
  const walk = (node: Node, inLink = false) => {
    if (["code", "inlineCode", "html", "math", "inlineMath"].includes(node.type)) return;
    if (node.type === "heading") {
      const base = slug(plain(node));
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      properties(node, { id: `${prefix}${base}${count ? `-${count}` : ""}`, "data-md-heading": true, "data-line": node.position?.start.line });
    }
    if (node.type === "listItem" && typeof node.checked === "boolean") {
      properties(node, { "data-task-offset": node.position?.start.offset });
    }
    if (node.type === "blockquote") {
      const paragraph = node.children?.[0];
      const header = paragraph ? plain(paragraph).split("\n")[0] : "";
      const match = /^\[!([\w-]+)\]([+-])?(?:[ \t]+(.*))?$/.exec(header);
      if (match && paragraph) {
        const type = match[1].toLowerCase();
        properties(node, { "data-callout": type, "data-fold": match[2] ?? "", "data-title": match[3]?.trim() || type[0].toUpperCase() + type.slice(1) });
        let skip = header.length + 1;
        const removeHeader = (children: Node[]): Node[] => children.flatMap((child) => {
          const length = plain(child).length;
          if (skip >= length) { skip -= length; return []; }
          if (child.value !== undefined) { child.value = child.value.slice(skip); skip = 0; }
          else if (child.children) child.children = removeHeader(child.children);
          return [child];
        });
        paragraph.children = removeHeader(paragraph.children ?? []);
        if (!plain(paragraph).trim()) node.children!.shift();
      }
    }
    if (!node.children) return;
    const linked = inLink || ["link", "linkReference", "image", "imageReference"].includes(node.type);
    node.children = node.children.flatMap((child): Node[] => {
      if (child.type !== "text" || linked) { walk(child, linked); return [child]; }
      const value = child.value ?? "";
      const pattern = /(!?)\[\[([^\]\n]+)\]\]|==([^=\n](?:[^\n]*?[^=\n])?)==|(^|[\s(])#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu;
      const result: Node[] = [];
      let from = 0;
      for (const match of value.matchAll(pattern)) {
        if (match.index! > from) result.push({ type: "text", value: value.slice(from, match.index) });
        if (match[2]) {
          const [target, alias] = match[2].split("|");
          if (match[1] && !/\.(png|jpe?g|jfif|gif|webp|svg|bmp|ico|avif|tiff?)(?:#.*)?$/i.test(target)) {
            result.push({ type: "wmuxEmbed", data: { hName: "div", hProperties: { "data-embed": target } } });
          } else if (match[1]) {
            result.push({ type: "image", url: `#wmux-image-${encodeURIComponent(target)}`, alt: alias || target });
          } else {
            result.push({ type: "link", url: `#wmux-wiki-${encodeURIComponent(target)}`, data: { hProperties: { "data-wiki": target } }, children: [{ type: "text", value: alias || target }] });
          }
        } else if (match[3]) {
          result.push({ type: "wmuxHighlight", data: { hName: "mark" }, children: [{ type: "text", value: match[3] }] });
        } else {
          if (match[4]) result.push({ type: "text", value: match[4] });
          result.push({ type: "wmuxTag", data: { hName: "span", hProperties: { className: ["md-tag"] } }, children: [{ type: "text", value: `#${match[5]}` }] });
        }
        from = match.index! + match[0].length;
      }
      if (from < value.length) result.push({ type: "text", value: value.slice(from) });
      return result;
    });
    // Note embeds are blocks, even when written alongside paragraph text.
    node.children = node.children.flatMap((child): Node[] => {
      if (child.type !== "paragraph" || !child.children?.some((part) => part.type === "wmuxEmbed")) return [child];
      const blocks: Node[] = [];
      let inline: Node[] = [];
      const flush = () => { if (inline.some((part) => plain(part).trim() || part.type !== "text")) blocks.push({ type: "paragraph", children: inline }); inline = []; };
      for (const part of child.children) {
        if (part.type === "wmuxEmbed") { flush(); blocks.push(part); } else inline.push(part);
      }
      flush();
      return blocks;
    });
  };
  walk(root as unknown as Node);
};

export function frontmatter(text: string) {
  const match = /^(?:\uFEFF)?---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return { body: text, rows: [] as [string, string][] };
  const rows: [string, string][] = [];
  for (const line of match[1].split(/\r?\n/)) {
    const property = /^([^\s#][^:]*):(?:[ \t]+(.*)|[ \t]*)$/.exec(line);
    if (property) rows.push([property[1].replace(/^['"]|['"]$/g, ""), (property[2] ?? "").replace(/^(['"])(.*)\1$/, "$2")]);
    else if (rows.length && line.trim() && !line.trimStart().startsWith("#")) rows[rows.length - 1][1] += `\n${line}`;
  }
  // Keep offsets and line numbers aligned with the file for tasks and heading links.
  return { body: match[0].replace(/[^\r\n]/g, " ") + text.slice(match[0].length), rows };
}

export function toggleTask(text: string, offset: number, checked: boolean) {
  const lineEnd = text.indexOf("\n", offset);
  const line = text.slice(offset, lineEnd < 0 ? undefined : lineEnd);
  const match = /^(?:>\s*)*(?:[-+*]|\d+[.)])\s+\[([ xX])\]/.exec(line);
  if (!match) return text;
  const at = offset + match[0].lastIndexOf("[") + 1;
  return text.slice(0, at) + (checked ? "x" : " ") + text.slice(at + 1);
}
