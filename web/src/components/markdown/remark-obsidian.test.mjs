import assert from "node:assert/strict";
import { test } from "node:test";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { frontmatter, remarkObsidian, toggleTask } from "./remark-obsidian.ts";
import { resolveNote, resolvePath } from "./paths.ts";

const parse = (source) => {
  const parser = unified().use(remarkParse).use(remarkGfm).use(remarkObsidian, { prefix: "test-" });
  return parser.runSync(parser.parse(source));
};
const nodes = (root) => [root, ...(root.children ?? []).flatMap(nodes)];

test("frontmatter preserves task offsets and original source outside the checkbox", () => {
  const source = '---\ntitle: "My note"\ntags:\n  - design\n---\n\n# Note\n\n- [ ] First\n  - [X] Nested\n\n> - [ ] Quoted\n';
  const { body, rows } = frontmatter(source);
  assert.deepEqual(rows, [["title", "My note"], ["tags", "\n  - design"]]);
  assert.equal(body.length, source.length);
  const tasks = nodes(parse(body)).filter((node) => node.type === "listItem" && node.checked !== null);
  for (const task of tasks) {
    const offset = task.data.hProperties["data-task-offset"];
    const toggled = toggleTask(source, offset, !task.checked);
    assert.notEqual(toggled, source);
    assert.equal(toggled.length, source.length);
    assert.equal([...toggled].filter((char, index) => char !== source[index]).length, 1);
  }
  assert.equal(toggleTask(source, source.indexOf("# Note"), true), source);
});

test("callouts support compact markers, default titles, formatted titles and nested content", () => {
  const root = parse(">[!note]- A **formatted** title\n> Body *text*.\n>\n> - A list\n\n> [!tip]+\n> Expanded.\n\n> Ordinary quote");
  const quotes = nodes(root).filter((node) => node.type === "blockquote");
  assert.equal(quotes[0].data.hProperties["data-title"], "A formatted title");
  assert.equal(quotes[0].data.hProperties["data-fold"], "-");
  assert.equal(quotes[0].children[0].children[0].value, "Body ");
  assert.equal(quotes[1].data.hProperties["data-title"], "Tip");
  assert.equal(quotes[1].data.hProperties["data-fold"], "+");
  assert.equal(quotes[2].data, undefined);
});

test("wiki links, embeds, highlights and tags preserve code and ordinary links", () => {
  const root = parse('# Heading\n\n[[note|Alias]] [[note#Section]] ==x== #tag #folder/tag\n\nBefore ![[note#Section]] after. ![[image.png]]\n\n`[[literal]] ==literal== #literal`\n\n```text\n[[literal]] #literal ==literal==\n```\n\n[==literal== #literal](https://example.com)');
  const all = nodes(root);
  assert.equal(all.filter((node) => node.type === "link" && node.data?.hProperties?.["data-wiki"]).length, 2);
  assert.equal(all.filter((node) => node.type === "wmuxEmbed").length, 1);
  assert.equal(all.filter((node) => node.type === "wmuxHighlight").length, 1);
  assert.equal(all.filter((node) => node.type === "wmuxTag").length, 2);
  assert.equal(all.find((node) => node.type === "image").url, "#wmux-image-image.png");
  assert.equal(root.children.some((node) => node.type === "wmuxEmbed"), true);
  assert.equal(all.find((node) => node.type === "inlineCode").value, "[[literal]] ==literal== #literal");
});

test("headings get unique IDs, including Setext headings", () => {
  const headings = nodes(parse("# Same\n\nSame\n----\n\n# Same\n\n# 中文" )).filter((node) => node.type === "heading");
  assert.deepEqual(headings.map((node) => node.data.hProperties.id), ["test-same", "test-same-1", "test-same-2", "test-中文"]);
});

test("workspace links resolve root, relative, aliases and unique basenames", () => {
  const folder = "C:\\vault", path = "C:\\vault\\notes\\current.md";
  const files = ["root.md", "notes/local.md", "deep/unique.md", "one/ambiguous.md", "two/ambiguous.md", "space name.md", "meeting.2026.md"];
  assert.deepEqual(resolveNote(folder, path, "root#Section", files), { path: "C:\\vault\\root.md", heading: "Section" });
  assert.equal(resolveNote(folder, path, "local", files).path, "C:\\vault\\notes\\local.md");
  assert.equal(resolveNote(folder, path, "../root", files).path, "C:\\vault\\root.md");
  assert.equal(resolveNote(folder, path, "unique", files).path, "C:\\vault\\deep\\unique.md");
  assert.equal(resolveNote(folder, path, "space%20name", files).path, "C:\\vault\\space name.md");
  assert.equal(resolveNote(folder, path, "meeting.2026", files).path, "C:\\vault\\meeting.2026.md");
  assert.equal(resolveNote(folder, path, "missing", files), null);
  assert.equal(resolveNote(folder, path, "ambiguous", files), null);
  assert.deepEqual(resolveNote(folder, path, "#Local", files), { path, heading: "Local" });
  assert.equal(resolvePath(folder, "notes/../image.png"), "C:\\vault\\image.png");
});
