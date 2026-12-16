import { test } from "node:test";
import assert from "node:assert/strict";
import { filterSessions, hasReplay, matchSearch, phaseOf, stageOptions, topicOptions, topicWord, accessOptions, dayOptions } from "../client/src/gftn/api.js";

const S = [
  { id: "a", title: "AI in Payments", session_date: "2026-11-18", stime: "09:00:00", stage: "Main", category: "Tech", has_video: true, video: { id: "v" }, speakers: [{ name: "Asha Rao" }], moderators: [] },
  { id: "b", title: "Capital Flows", session_date: "2026-11-19", stime: "10:00:00", stage: "Hall B", category: "Others", has_video: "true", speakers: [], moderators: [{ name: "Ben Lee" }] },
  { id: "c", title: "Lunch", session_date: "2026-11-19", stage: "Main", category: "Policy", has_video: false },
  { id: "d", title: "Old Vimeo", session_date: "2026-11-19", link: "https://vimeo.com/1" },
];

test("only sessions with a replay are listed", () => {
  assert.deepEqual(S.filter(hasReplay).map((s) => s.id), ["a", "b", "d"]);
  assert.deepEqual(filterSessions(S, {}).map((r) => r.s.id), ["a", "b", "d"]);
});

test("day, stage, topic and search filters work like the app's agenda", () => {
  assert.deepEqual(filterSessions(S, { day: "2026-11-19" }).map((r) => r.s.id), ["b", "d"]);
  assert.deepEqual(filterSessions(S, { stage: "Main" }).map((r) => r.s.id), ["a"]);
  assert.deepEqual(filterSessions(S, { topic: "Others" }).map((r) => r.s.id), ["b"]);
  assert.deepEqual(matchSearch(S[0], "payments asha"), ["Asha Rao"]);
  assert.deepEqual(matchSearch(S[0], "ai"), []);
  assert.equal(matchSearch(S[0], "zzz"), null);
  assert.deepEqual(filterSessions(S, { query: "ben" }).map((r) => [r.s.id, r.via]), [["b", ["Ben Lee"]]]);
  assert.deepEqual(stageOptions(S), ["Hall B", "Main"]);
  assert.deepEqual(topicOptions(S), ["Policy", "Tech", "Others"]);
  assert.deepEqual(dayOptions(S).map((d) => d.label), ["Day 1", "Day 2"]);
});

test("forum phase: live flag, then today within its days, then the list it came from", () => {
  const t = new Date().toISOString().slice(0, 10);
  assert.equal(phaseOf({ isLive: true }, "past"), "live");
  assert.equal(phaseOf({ sdate: "2000-01-01", edate: "2999-01-01" }, "upcoming"), "live");
  assert.equal(phaseOf({ sdate: "2000-01-01", edate: "2000-01-02" }, "past"), "past");
  assert.equal(phaseOf({ sdate: "2999-01-01", edate: "2999-01-02" }, "upcoming"), "upcoming");
  assert.ok(t);
});

test("access, Signals, openable replay and accent-free search filters", () => {
  const X = [
    { id: "1", title: "Café talk", forum_type: "Open", session_access: "PAID", signals: true, has_video: true, video: { id: "v" }, speakers: [{ name: "José Peña" }] },
    { id: "2", title: "Banks", forum_type: "Premium", session_access: "FREE", signals: false, has_video: true },
    { id: "3", title: "Older", session_access: "PAID", has_video: true },
  ];
  const ids = (f) => filterSessions(X, f).map((r) => r.s.id);
  assert.deepEqual(ids({ access: "Open" }), ["1"]);
  assert.deepEqual(ids({ access: "Premium" }), ["2", "3"]);
  assert.deepEqual(ids({ signals: "yes" }), ["1"]);
  assert.deepEqual(ids({ signals: "no" }), ["2", "3"]);
  assert.deepEqual(ids({ ready: true }), ["1"]);
  assert.deepEqual(ids({ query: "cafe jose" }), ["1"]);
  assert.deepEqual(ids({ access: "Premium", signals: "yes" }), []);
  assert.deepEqual(accessOptions(X), ["Open", "Premium"]);
  assert.equal(topicWord(["Capital Rewiring", "Others"]), "Rewiring");
  assert.equal(topicWord(["Capital Rewiring", "Policy"]), "Topic");
  assert.equal(topicWord(["Others"]), "Topic");
});
