import { test } from "node:test";
import assert from "node:assert/strict";
import { calmPoints, calmTrack } from "../server/calm.js";

// the face every half second
const at = (xs) => ({ t: xs.map((_, i) => i * 0.5), x: xs });
// x on the line between points (as ffmpeg draws it)
function xAt(p, t) {
  if (t <= p.t[0]) return p.x[0];
  for (let k = 1; k < p.t.length; k++) if (t <= p.t[k]) return p.x[k - 1] + ((p.x[k] - p.x[k - 1]) * (t - p.t[k - 1])) / (p.t[k] - p.t[k - 1]);
  return p.x[p.x.length - 1];
}

test("small head moves: the camera holds still", () => {
  const xs = [0.5, 0.52, 0.48, 0.51, 0.53, 0.49, 0.5, 0.47, 0.52, 0.5];
  const p = calmPoints(at(xs).t, xs);
  assert.ok(new Set(p.x).size === 1, JSON.stringify(p));
});

test("a settled move eases there; a glance is ignored", () => {
  const xs = [0.5, 0.5, 0.5, 0.62, 0.5, 0.5, 0.6, 0.61, 0.6, 0.6, 0.61, 0.6];
  const p = calmPoints(at(xs).t, xs);
  assert.ok(Math.abs(xAt(p, 1.6) - 0.5) < 1e-6, "the glance at 1.5 s is ignored");
  assert.ok(Math.abs(xAt(p, 5.5) - 0.6) < 0.011, `settles near 0.6: ${xAt(p, 5.5)}`);
  // eased: the move takes 0.8 s, never a jump of more than a quarter of it per 0.2 s step
  for (let t = 3; t < 3.8; t += 0.1) assert.ok(Math.abs(xAt(p, t + 0.1) - xAt(p, t)) < 0.04);
});

test("another seat far away: a cut, not a pan", () => {
  const xs = [0.2, 0.2, 0.2, 0.2, 0.8, 0.8, 0.8, 0.8];
  const p = calmPoints(at(xs).t, xs);
  assert.ok(Math.abs(xAt(p, 1.9) - 0.2) < 1e-6 && Math.abs(xAt(p, 2.05) - 0.8) < 1e-6, JSON.stringify(p));
});

test("times always go forward; tracks keep their other fields; wide and hand tracks are left alone", () => {
  const xs = [0.3, 0.45, 0.45, 0.45, 0.3, 0.3, 0.3];
  const p = calmPoints(at(xs).t, xs);
  for (let k = 1; k < p.t.length; k++) assert.ok(p.t[k] > p.t[k - 1]);
  const tr = { ...at(xs), y: 0.4, fw: 0.05, why: "voice", shots: [{ ...at(xs), a: 0, b: 3 }] };
  const c = calmTrack(tr);
  assert.equal(c.y, 0.4);
  assert.equal(c.shots[0].a, 0);
  const wide = { t: [0], x: [0.5], wide: true };
  assert.equal(calmTrack(wide), wide);
  const hand = { t: [0, 1], x: [0.2, 0.2], why: "hand" };
  assert.equal(calmTrack(hand), hand);
});
