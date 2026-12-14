import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("an answer is worked out once per video and question, and again when the video changes", async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "ac-"));
  process.env.WORKSPACE_DIR = ws;
  const { cached } = await import("../server/analysis-cache.js");
  const video = path.join(ws, "v.mp4");
  fs.writeFileSync(video, "one");
  let calls = 0;
  const fn = async () => (calls++, { faces: [1, 2] });
  assert.deepEqual((await cached("faces", { video, question: { a: 1 } }, fn)).value, { faces: [1, 2] });
  const again = await cached("faces", { video, question: { a: 1 } }, fn);
  assert.equal(again.hit, true);
  assert.equal(calls, 1);
  await cached("faces", { video, question: { a: 2 } }, fn);
  assert.equal(calls, 2, "another question");
  fs.writeFileSync(video, "two!");
  await cached("faces", { video, question: { a: 1 } }, fn);
  assert.equal(calls, 3, "the video changed");
  // failures (null) are not saved
  let n = 0;
  await cached("voices", { video, question: 1 }, async () => (n++, null));
  await cached("voices", { video, question: 1 }, async () => (n++, null));
  assert.equal(n, 2);
  fs.rmSync(ws, { recursive: true, force: true });
});
