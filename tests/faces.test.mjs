import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./helpers.mjs";

const py = path.join(ROOT, "tts-env", "bin", "python");
const run = (code) => {
  const r = spawnSync(py, ["-c", `import sys, json\nsys.path.insert(0, ${JSON.stringify(path.join(ROOT, "scripts"))})\nimport faces5 as F\n${code}`], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split("\n").pop());
};
const skip = !fs.existsSync(py);

test("photos on a backdrop screen above the panel are not people", { skip }, () => {
  // as in the SFF Asia panel: the speakers' photos on the screen (75 px), the panel below (38 px)
  const kept = run(`
f = lambda cx, cy, w: {"cx": cx, "cy": cy, "w": w}
faces = [f(.34,.27,.041), f(.45,.27,.037), f(.56,.25,.038), f(.67,.26,.042), f(.29,.71,.016), f(.43,.73,.017), f(.59,.72,.02), f(.74,.71,.02)]
print(json.dumps([x["cx"] for x in F.off_screen(faces)]))`);
  assert.deepEqual(kept, [0.29, 0.43, 0.59, 0.74]);
  // a standing person (same face size, higher up) keeps their place
  const stand = run(`
f = lambda cx, cy, w: {"cx": cx, "cy": cy, "w": w}
print(json.dumps(len(F.off_screen([f(.3,.45,.02), f(.5,.72,.02), f(.7,.72,.021)]))))`);
  assert.equal(stand, 3);
});

test("a camera zooming between a close-up and the panel: a cut where both hold 3 s", { skip }, () => {
  const cuts = run(`
times = [k * 0.5 for k in range(30)]
kinds = ["group"] * 10 + ["close"] * 2 + ["group"] * 2 + ["close"] * 16
print(json.dumps(F.layout_cuts(kinds, times)))`);
  assert.equal(cuts.length, 1);
  assert.ok(cuts[0] > 5 && cuts[0] < 7.5, String(cuts));
  const none = run(`
times = [k * 0.5 for k in range(12)]
print(json.dumps(F.layout_cuts(["group"] * 5 + ["close"] * 7, times)))`);
  assert.deepEqual(none, []);
});

test("layout: one clear face is a close-up, several are a group", { skip }, () => {
  const k = run(`
f = lambda cx, cy, w: {"cx": cx, "cy": cy, "w": w}
print(json.dumps([F.layout_of([f(.5,.4,.12)]), F.layout_of([f(.3,.7,.02), f(.6,.7,.02)]), F.layout_of([]), F.layout_of([f(.5,.4,.12), f(.2,.5,.03)])]))`);
  assert.deepEqual(k, ["close", "group", "none", "close"]);
});
