import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beatOffset, cutTimes } from "../server/shorts5.js";
import { ROOT } from "./helpers.mjs";

test("the music starts where its beats fall on the cuts", () => {
  const beat = { period: 0.5, phase: 0.1 };
  // cuts half a second apart (plus whole beats): one start offset puts them all on beats
  const cuts = [3.27, 7.77, 12.27];
  const r = beatOffset(cuts, beat);
  assert.equal(r.near, 3, JSON.stringify(r));
  for (const c of cuts) {
    const d = (((c + r.offset - beat.phase) % 0.5) + 0.5) % 0.5;
    assert.ok(Math.min(d, 0.5 - d) < 0.006);
  }
});

test("cut times: a scene's pieces play as one", () => {
  const a = { t0: 0 };
  const b = { t0: 3 };
  const b2 = { t0: 5, tightOf: b };
  const c = { t0: 8 };
  assert.deepEqual(cutTimes([a, b, b2, c]), [3, 8]);
});

test("beats.py finds the tempo and beat of a made music bed", () => {
  const py = path.join(ROOT, "tts-env", "bin", "python");
  if (!fs.existsSync(py)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "beat-"));
  const wav = path.join(dir, "m.wav");
  const make = spawnSync(py, [path.join(ROOT, "scripts", "music.py")], { input: JSON.stringify({ mood: "corporate", seconds: 30, out: wav }) });
  assert.equal(make.status, 0, String(make.stderr));
  const r = JSON.parse(spawnSync(py, [path.join(ROOT, "scripts", "beats.py")], { input: JSON.stringify({ file: wav }) }).stdout);
  assert.ok(Math.abs(r.bpm - 104) < 0.3, JSON.stringify(r)); // corporate is made at 104 BPM
  const d = Math.min(r.phase % r.period, r.period - (r.phase % r.period)); // the bed's beats start at 0
  assert.ok(d < 0.035, `phase ${r.phase}`);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("every cut moved onto the next beat; pieces of one scene stay together", async () => {
  const { holdToBeats } = await import("../server/shorts5.js");
  const head = { kind: "clip", t0: 0, t1: 2.1 };
  const piece = { kind: "clip", t0: 2.1, t1: 3.3, tightOf: head };
  const plan = [{ kind: "opener", t0: 0, t1: 1.3 }, head, piece, { kind: "clip", t0: 3.3, t1: 6 }, { kind: "closer", t0: 6, t1: 8 }];
  // timeline from 0: shift the made-up times so they follow on
  let t = 0;
  for (const it of plan) {
    const len = it.t1 - it.t0;
    it.t0 = t;
    it.t1 = t + len;
    t += len;
  }
  const P = 0.5;
  const r = holdToBeats(plan, P);
  assert.equal(r.cuts, 3); // opener|scene, scene|clip, clip|closer (not inside the scene)
  for (const k of [1, 3, 4]) {
    const d = plan[k].t0 / P - Math.round(plan[k].t0 / P);
    assert.ok(Math.abs(d * P) < 0.02, `part ${k} starts at ${plan[k].t0}`);
  }
  assert.equal(piece.t0, head.t1, "the scene's pieces still follow on");
  assert.ok(!head.hold && piece.hold > 0, "the last piece of the scene holds");
  for (let k = 1; k < plan.length; k++) assert.ok(Math.abs(plan[k].t0 - plan[k - 1].t1) < 1e-9);
});
