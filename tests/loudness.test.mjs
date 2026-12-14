import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gainTo, parseLoudnorm, loudnormFilter, normalizeFile, measure } from "../server/loudness.js";
import { makeTestVideo, measure as ebur, probeDuration } from "./helpers.mjs";

test("gainTo", () => {
  assert.equal(gainTo(-20, -16), 4);
  assert.equal(gainTo(-40, -16), 12);
  assert.equal(gainTo(-5, -16, 6), -6);
  assert.equal(gainTo(-Infinity, -16), 0);
  assert.equal(gainTo(-80, -16), 0);
});

test("parseLoudnorm and the second-pass filter", () => {
  const log = 'junk\n[Parsed_loudnorm_0 @ 0x1]\n{\n"input_i" : "-23.10",\n"input_tp" : "-4.20",\n"input_lra" : "6.30",\n"input_thresh" : "-33.40",\n"target_offset" : "0.10"\n}\n';
  const m = parseLoudnorm(log);
  assert.deepEqual(m, { I: -23.1, TP: -4.2, LRA: 6.3, thresh: -33.4, offset: 0.1 });
  const f = loudnormFilter(m);
  assert.match(f, /measured_I=-23.1/);
  assert.match(f, /linear=true/);
  assert.match(f, /LRA=11/);
  assert.equal(parseLoudnorm("no report"), null);
});

test("normalizeFile brings a quiet video to -14 LUFS and keeps its length", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loud-"));
  const f = makeTestVideo(path.join(dir, "v.mp4"), 6);
  const before = ebur(f);
  const len = probeDuration(f);
  const r = await normalizeFile(f, { target: -14 });
  assert.ok(r, "normalized");
  const after = ebur(f);
  assert.ok(Math.abs(after.I - -14) <= 1, `after ${after.I} (before ${before.I})`);
  assert.ok(after.peak <= 0, `peak ${after.peak}`);
  assert.ok(Math.abs(probeDuration(f) - len) < 0.1);
  const part = await measure(f, { start: 3, dur: 3 });
  assert.ok(part.I > after.I, "the loud half measures louder than the whole");
  fs.rmSync(dir, { recursive: true, force: true });
});
