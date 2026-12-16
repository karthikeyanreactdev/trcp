import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSignal, searchText, signalsPage } from "../client/src/gftn/signal.js";

const ROW = {
  _id: "s1", kind: "bold", topic: "tech", text: " Money moves. ", publishedAt: "2026-11-18T02:00:00Z", appPublishedAt: "2026-11-18T11:00:00+08:00",
  sessionId: "a", speakerName: "Asha Rao", number: "183", reactions: { heart: 2, thunder: "3" }, shareCount: 1,
};

test("parseSignal reads a row as my-gftn-web does", () => {
  const s = parseSignal(ROW);
  assert.deepEqual([s.id, s.category, s.topic, s.quote, s.publishedAt, s.number], ["s1", "bold", "tech", "Money moves.", "2026-11-18T03:00:00.000Z", 183]);
  assert.deepEqual(s.counts, { reactions: { heart: 2, fire: 0, bolt: 3 }, shares: 1, saves: 0 });
  assert.equal(s.stage, null);
  assert.equal(parseSignal({ ...ROW, topic: "other" }).topic, null);
  assert.equal(parseSignal({ ...ROW, appPublishedAt: "soon" }).publishedAt, "2026-11-18T02:00:00.000Z");
});

test("rows that can't be shown are skipped, not a failed list", () => {
  for (const bad of [null, "x", { ...ROW, _id: "" }, { ...ROW, text: " " }, { ...ROW, kind: "toString" }, { ...ROW, publishedAt: null, appPublishedAt: null }]) assert.equal(parseSignal(bad), null);
  assert.deepEqual(signalsPage({ items: [ROW, { ...ROW, kind: "x" }], hasMore: true }).items.length, 1);
  assert.equal(signalsPage({ items: [], hasMore: true }).hasMore, true);
  assert.deepEqual(signalsPage([ROW]).hasMore, false);
  assert.deepEqual(signalsPage(undefined), { items: [], hasMore: false });
});

test("a long session title is cut to the search's 100 characters, after a whole word", () => {
  assert.equal(searchText(" Short title "), "Short title");
  const t = searchText("word ".repeat(40));
  assert.ok(t.length <= 100 && t.endsWith("word"));
  assert.equal(searchText("x".repeat(150)).length, 100);
});

test("a session's Signals: search hits of that session only, else the list by session id", async () => {
  const { loadConfig } = await import("../client/src/gftn/session.js");
  const { sessionSignals } = await import("../client/src/gftn/api.js");
  const asked = [];
  let hits = [];
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  globalThis.document = {};
  globalThis.fetch = async (url) => {
    const json = (d) => new Response(JSON.stringify(d));
    if (url === "/api/auth/config") return json({ liveApi: "https://x" });
    asked.push(url);
    return json({ data: { items: url.includes("/search") ? hits : [{ ...ROW, _id: "c", sessionId: undefined }], hasMore: false } });
  };
  await loadConfig();
  hits = [ROW, { ...ROW, _id: "other", sessionId: "b" }, { ...ROW, _id: "unnamed", sessionId: undefined }];
  assert.deepEqual((await sessionSignals("ev", { id: "a", title: "One" })).map((s) => s.id), ["s1"]);
  assert.equal(asked.length, 1);
  hits = [];
  assert.deepEqual((await sessionSignals("ev", { id: "z", title: "Two" })).map((s) => s.id), ["c"]);
  assert.match(asked.at(-1), /signals\?limit=100&sessionId=z&page=1$/);
});
