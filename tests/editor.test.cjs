const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// Load the real editor without starting the Herdr UI or its background tasks.
const source = fs.readFileSync(path.join(__dirname, "../mods/git-review/main.js"), "utf8");
const context = { View: class {} };
vm.runInNewContext(source.replace(/^import .*$/gm, "").replace("export default class", "class") +
  "\nthis.editor = ReviewBuffer;", context);

test("Esc preserves edits and undo restores CRLF, Unicode and hidden lines", () => {
  const text = "first\r\nOlá\r\nlast";
  const buffer = new context.editor(text, [
    {kind: "-", target: 2, text: "removed"},
    {kind: "+", number: 2, text: "Olá"},
  ], 2);
  for (const key of ["i", "x", "escape"]) buffer.press(key);
  assert.equal(buffer.insert, false);
  assert.equal(buffer.serialize(), "first\r\nxOlá\r\nlast");
  buffer.press("u");
  assert.equal(buffer.serialize(), text);
});

test("delete line and undo preserve the other lines", () => {
  const buffer = new context.editor("one\ntwo\nthree\n", [], 2);
  buffer.press("d");
  buffer.press("d");
  assert.equal(buffer.serialize(), "one\nthree\n");
  buffer.press("u");
  assert.equal(buffer.serialize(), buffer.original);
});
