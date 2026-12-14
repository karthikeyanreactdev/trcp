import { test } from "node:test";
import assert from "node:assert/strict";
import { checkRecap, snapMoment } from "../server/check-recap.js";

const cues = [
  { start: 100, end: 102.5, text: "a" },
  { start: 102.8, end: 105.0, text: "b" },
  { start: 105.4, end: 109.0, text: "c" },
  { start: 120, end: 123, text: "d" },
];

test("a movie moment lands on whole subtitle lines", () => {
  assert.deepEqual(snapMoment(101.2, 5, cues), { start: 100, seconds: 5.3 });
  assert.equal(snapMoment(200, 4, cues), null);
});

test("times past the movie, the credits, footage twice, a story that jumps back", () => {
  const script = {
    scenes: [
      { narration: "x", clips: [{ start: 5, end: 9 }, { start: 3000, end: 3010 }] },
      { narration: "y", clips: [{ start: 2000, end: 2010 }, { start: 3590, end: 3700 }] },
      { narration: "z", clips: [{ start: 2001, end: 2009 }, { start: 1200, end: 1205 }] },
    ],
  };
  const { script: out, notes } = checkRecap(script, { movieDuration: 3600, cues });
  assert.equal(out.scenes[1].clips[1].end, 3600, "clamped to the end");
  const text = notes.map((n) => `${n.scene}:${n.level}:${n.text}`).join("\n");
  assert.match(text, /1:warn:.*00:00:05.*credits/);
  assert.match(text, /2:fix:a clip ran past the end/);
  assert.match(text, /3:warn:.*same footage as scene 2/);
  assert.match(text, /3:warn:jumps back/);
});

test("name cards: once per name, at most eight; a moment moved onto its lines", () => {
  const scenes = Array.from({ length: 10 }, (_, i) => ({ narration: "n", clips: [{ start: 600 + i * 60, end: 605 + i * 60 }], card: { name: i === 1 ? "Po" : `Char ${i}`, role: "r" } }));
  scenes[0].card.name = "Po";
  scenes[2].movieMoment = { start: "00:01:41", seconds: 5 };
  const { script: out, notes } = checkRecap({ scenes }, { movieDuration: 3600, cues });
  assert.equal(out.scenes[1].card, undefined, "Po already had a card");
  assert.equal(out.scenes.filter((s) => s.card).length, 8);
  assert.deepEqual(out.scenes[2].movieMoment, { start: "00:01:40.000", seconds: 5.3 });
  assert.ok(notes.some((n) => n.scene === 3 && n.level === "fix" && /movie moment moved/.test(n.text)));
});

test("a clean script passes untouched", () => {
  const script = { scenes: [{ narration: "x", clips: [{ start: 300, end: 310 }] }, { narration: "y", clips: [{ start: 400, end: 410 }] }] };
  const r = checkRecap(script, { movieDuration: 3600, cues });
  assert.deepEqual(r.notes, []);
  assert.deepEqual(r.script.scenes.map((s) => s.clips), script.scenes.map((s) => s.clips));
});
