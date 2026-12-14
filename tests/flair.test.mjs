import { test } from "node:test";
import assert from "node:assert/strict";
import { rulePunch, findPunch, keyWord, punchAss, quietCaptions, sfxCues } from "../server/flair5.js";

const W = (s) => s.split(" ").map((text, i) => ({ text, start: i * 0.4, end: i * 0.4 + 0.35 }));
const say = (words, r) => words.slice(r[0], r[1] + 1).map((w) => w.text).join(" ");

test("punch line by rule: a number and what it counts, else the strongest words", () => {
  assert.equal(say(W("We moved 99 percent of the global volume"), rulePunch(W("We moved 99 percent of the global volume"))), "99 percent");
  assert.equal(say(W("live by last quarter of next year, not 2027."), rulePunch(W("live by last quarter of next year, not 2027."))), "year, not 2027.");
  assert.equal(say(W("ASEAN member countries who signed that agreement"), rulePunch(W("ASEAN member countries who signed that agreement"))), "ASEAN member countries");
});

test("an AI pick is found in the words loosely; a made-up one is not", () => {
  const w = W("Money has to follow, and it will.");
  assert.deepEqual(findPunch(w, "money HAS to follow"), [0, 3]);
  assert.equal(findPunch(w, "money must follow"), null);
  assert.equal(keyWord(W("about 70% of them")), 1);
});

test("big type: one event per word said, captions quiet while it shows", () => {
  const words = [{ text: "not", start: 10, end: 10.3 }, { text: "2027.", start: 10.3, end: 10.9 }];
  const r = punchAss({ W: 1080, H: 1920, windows: [{ words, until: 13 }] });
  assert.equal((r.ass.match(/,Punch,/g) || []).length, 2);
  assert.deepEqual(r.shown, [{ a: 10, b: 11.9 }]);
  const caps = ["Dialogue: 1,0:00:09.00,0:00:10.50,CapBox,,0,0,0,,before", "Dialogue: 1,0:00:10.60,0:00:11.50,Cap,,0,0,0,,during", "Dialogue: 1,0:00:12.00,0:00:13.00,Cap,,0,0,0,,after", "Dialogue: 2,0:00:10.00,0:00:11.00,Box,,0,0,0,,strap"].join("\n");
  const q = quietCaptions(caps, r.shown).split("\n");
  assert.equal(q.length, 3);
  assert.ok(q[0].includes("0:00:10.00,CapBox"), q[0]);
  assert.ok(q.some((l) => l.endsWith("after")) && q.some((l) => l.endsWith("strap")));
});

test("sound effects: a whoosh into cards, a boom on the opener and closer, a swish on punch lines", () => {
  const fx = { whoosh: { file: "w", peak: 0.6 }, swish: { file: "s", peak: 0.04 }, boom: { file: "b", peak: 0.01 } };
  const plan = [{ kind: "opener", t0: 0, t1: 3 }, { kind: "clip", t0: 3, t1: 10 }, { kind: "closer", t0: 10, t1: 13 }];
  const cues = sfxCues(plan, [{ a: 5, b: 7 }], fx);
  assert.deepEqual(cues.map((c) => c.file), ["b", "w", "s", "w", "b"]);
  assert.ok(Math.abs(cues[1].t - 2.4) < 1e-9, "the whoosh peaks on the cut");
});
