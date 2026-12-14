import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { num, oneOf, assetRef, inside, stripTrailingCommas, parseLooseJson, isLocalHost } from "../server/safe.js";

test("num keeps numbers in range and falls back", () => {
  assert.equal(num("0.3", 1, 0, 1), 0.3);
  assert.equal(num(5, 1, 0, 1), 1);
  assert.equal(num("x", 0.12, 0, 1), 0.12);
  assert.equal(num(null, 2), 2);
  assert.equal(num("", 2), 2);
  assert.equal(num("1;drawtext=x", 0.5, 0, 1), 0.5);
});

test("oneOf", () => {
  assert.equal(oneOf("9:16", ["16:9", "9:16"], "16:9"), "9:16");
  assert.equal(oneOf("9:16[x]", ["16:9", "9:16"], "16:9"), "16:9");
});

test("assetRef never leaves the project folder", () => {
  assert.equal(assetRef("assets/logo.png"), "assets/logo.png");
  assert.equal(assetRef("../../etc/passwd"), "etc/passwd");
  assert.equal(assetRef("/etc/passwd"), "etc/passwd");
  assert.equal(assetRef("assets\\..\\..\\x.png"), "assets/x.png");
  assert.equal(assetRef(""), "");
  assert.equal(assetRef(null), "");
});

test("inside", () => {
  const d = path.resolve("/tmp/proj");
  assert.equal(inside(d, "assets/a.png"), path.join(d, "assets/a.png"));
  assert.equal(inside(d, "../x.png"), "");
  assert.equal(inside(d, "/etc/passwd"), "");
  assert.equal(inside(d, ""), "");
});

test("trailing commas are dropped only outside strings", () => {
  assert.equal(stripTrailingCommas('{"a":[1,2,],}'), '{"a":[1,2]}');
  assert.equal(stripTrailingCommas('{"t":"x, ]","b":1,}'), '{"t":"x, ]","b":1}');
  assert.equal(stripTrailingCommas('{"t":"say \\"hi,\\" }"}'), '{"t":"say \\"hi,\\" }"}');
});

test("parseLooseJson reads fenced and sloppy replies, keeps text intact", () => {
  assert.deepEqual(parseLooseJson('Here:\n```json\n{"a": "1, }", "b": [1,],}\n```'), { a: "1, }", b: [1] });
  assert.deepEqual(parseLooseJson('{"ok": true}'), { ok: true });
  assert.throws(() => parseLooseJson("no json", "nothing"), /nothing/);
});

test("isLocalHost", () => {
  for (const h of ["localhost:5174", "127.0.0.1:5174", "[::1]:5174", "app.localhost:5173", undefined]) assert.ok(isLocalHost(h), h);
  for (const h of ["evil.com", "192.168.1.5:5174", "localhost.evil.com"]) assert.ok(!isLocalHost(h), h);
});
