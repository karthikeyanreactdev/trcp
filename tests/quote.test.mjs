import { test } from "node:test";
import assert from "node:assert/strict";
import { checkQuote } from "../server/shorts5.js";

const cues = [
  { start: 10, end: 14, text: "Welcome everyone to this panel on payments." },
  { start: 14, end: 19, text: "Stablecoins are now ninety nine percent of the global volume." },
  { start: 19, end: 24, text: "And regulators have started to pay attention to it." },
  { start: 60, end: 65, text: "Money has to follow the people who move across borders." },
  { start: 65, end: 70, text: "That is the whole point of what we are building." },
];

test("a quote said where the AI put it is ok", () => {
  assert.equal(checkQuote("Stablecoins are now ninety nine percent of the global volume", 14, 19, cues).status, "ok");
});

test("a quote said elsewhere moves the scene there, same length", () => {
  const r = checkQuote("Money has to follow the people who move across borders", 14, 22, cues);
  assert.equal(r.status, "moved");
  assert.ok(Math.abs(r.start - 60) < 0.5, r.start);
  assert.ok(r.end - r.start >= 8 - 0.01);
});

test("a quote that is nowhere is flagged; a short or missing quote is not checked", () => {
  assert.equal(checkQuote("We will launch a rocket to the moon next week", 14, 19, cues).status, "missing");
  assert.equal(checkQuote("", 14, 19, cues).status, "ok");
  assert.equal(checkQuote("ninety nine", 30, 40, cues).status, "ok");
});
