import { test } from "node:test";
import assert from "node:assert/strict";
import { findOffset, shiftedSrt, segmentMask } from "../server/sync.js";
import { parseSrt } from "../server/srt.js";

// a talk: speech stretches of 1-6 s with 0.2-1.5 s pauses, from a fixed seed
function talk(seconds, seed = 7) {
  let x = seed;
  const rnd = () => ((x = (x * 16807) % 2147483647) / 2147483647);
  const segs = [];
  for (let t = 1; t < seconds - 8; ) {
    const len = 1 + rnd() * 5;
    segs.push({ start: t, end: t + len });
    t += len + 0.2 + rnd() * 1.3;
  }
  return segs;
}
const cuesFrom = (segs, shift) => segs.map((g, i) => ({ start: g.start + shift, end: g.end + shift, text: `line ${i}` })).filter((c) => c.start >= 0);

test("finds how far the subtitles are off, in every third", () => {
  const segs = talk(1800);
  for (const shift of [0, 7.3, -42.6, 77.6]) {
    const r = findOffset(cuesFrom(segs, shift), { segs, seconds: 1800 });
    assert.ok(r.trusted, `shift ${shift}: ${JSON.stringify(r)}`);
    assert.ok(Math.abs(r.offset + shift) <= 0.15, `shift ${shift}: found ${r.offset}`);
  }
});

test("another video's subtitles are not trusted", () => {
  const r = findOffset(cuesFrom(talk(1800, 99), 0), { segs: talk(1800, 7), seconds: 1800 });
  assert.equal(r.trusted, false, JSON.stringify(r));
});

test("too little to go on gives null", () => {
  assert.equal(findOffset([{ start: 1, end: 2, text: "x" }], { segs: [{ start: 1, end: 2 }], seconds: 30 }), null);
});

test("shiftedSrt moves the lines and drops those before 0", () => {
  const out = parseSrt(shiftedSrt([{ start: 1, end: 2, text: "a" }, { start: 5, end: 6, text: "b" }], -3));
  assert.deepEqual(out.map((c) => [c.start, c.end, c.text]), [[2, 3, "b"]]);
});

test("segmentMask", () => {
  assert.deepEqual(Array.from(segmentMask([{ start: 0.1, end: 0.3 }], 5)), [0, 1, 1, 0, 0]);
});
