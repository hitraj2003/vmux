// Run from web/: node src/components/symbols.test.mjs
import assert from "node:assert/strict";
import { createServer } from "vite";
const server = await createServer({ configFile: "vite.config.ts", cacheDir: "node_modules/.vite-units", optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false }, appType: "custom", logLevel: "error" });
try {
  globalThis.BroadcastChannel = undefined;
  globalThis.window ??= { addEventListener() {}, dispatchEvent() {}, matchMedia: () => ({ matches: false }) };
  const { textSymbols } = await server.ssrLoadModule("/src/components/symbols.ts");
  const { blockStarts } = await server.ssrLoadModule("/src/components/editor-sticky.ts");
  const { Text } = await server.ssrLoadModule("@codemirror/state");
  const names = (text) => textSymbols(text, "typescript").map((s) => s.name);
  assert.deepEqual(names("class Shop {\n  open(id: number): Promise<void> {\n  async close() {\n  public void sell(int a) {\n  get total() {\n  #hide() {\n}"), ["Shop", "open", "close", "sell", "total", "#hide"]);
  assert.deepEqual(names("class Shop:\n    def open(self):"), ["Shop", "open"]);
  assert.deepEqual(names("  if (a) {\n  for (const x of y) {\n  } else if (b) {\n  else if (b) {\n  run(function () {\n  list.map((x) => {\n  test(\"a\", () => {\n  call((x) -> {\n  return make() {\n  open();\n  switch (a) {"), []);

  const starts = (text, at, markdown) => blockStarts(Text.of(text.split("\n")), at, 4, markdown);
  assert.deepEqual(starts("class A {\n  // note\n  b() {\n    if (x) {\n      y;\n    } else {\n      z;\n    }\n  }\n}", 7), [1, 3, 4]);
  assert.deepEqual(starts("class A {\n  b() {\n    y;\n  }\n}\nz;", 4), [1, 2], "a closing line is in its block");
  assert.deepEqual(starts("class A {\n  b() {\n    y;\n  }\n}\nz;", 6), []);
  assert.deepEqual(starts("def a():\n    # note\n    for x in y:\n\n        z", 5), [1, 3]);
  assert.deepEqual(starts("#id {\n  color: red;\n}", 2), [1]);
  assert.deepEqual(starts("# One\n## Two\n```\n# code\n```\n### Three\ntext", 7, true), [1, 2, 6]);
  assert.deepEqual(starts("# One\n## Two\n## Next\ntext", 4, true), [1, 3]);
  console.log("PASS symbols read from text, blocks around a line");
} finally { await server.close(); }
