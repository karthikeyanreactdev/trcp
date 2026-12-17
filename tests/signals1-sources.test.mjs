import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { withOffsets, sourcesOf, sourceAt, joinedSrt, splitSrt, moveEdit, keepInOwnVideo, mergedAgenda, videoRef, inputAt, boundsAt, perVideo } from "../server/signals1-sources.js";
import { placeQuotes, cachedSilence, silenceMap } from "../server/signals1.js";
import { parseSrt } from "../server/srt.js";

const srt = (lines) => lines.map(([a, b, t], i) => `${i + 1}\n00:00:${String(a).padStart(2, "0")},000 --> 00:00:${String(b).padStart(2, "0")},000\n${t}\n`).join("\n");
const A = { id: "a", title: "Panel A", duration: 30, srtText: srt([[1, 5, "Stablecoins are now ninety nine percent of the volume."], [5, 9, "Regulators have started to pay attention."]]) };
const B = { id: "b", title: "Panel B", duration: 20, srtText: srt([[2, 6, "Money has to follow the people who move."], [6, 9, "Regulators have started to pay attention."]]) };

test("each video starts where the one before ends", () => {
  const l = withOffsets([A, B]);
  assert.deepEqual(l.map((s) => s.offset), [0, 30]);
  assert.equal(sourceAt(l, 31).id, "b");
  assert.equal(sourceAt(l, 50).id, "b"); // the very end
});

test("an older project's one video is its source", () => {
  const l = sourcesOf({ title: "Talk", videoPath: "/x.mp4", duration: 12, srtText: "s" });
  assert.equal(l.length, 1);
  assert.equal(l[0].path, "/x.mp4");
  assert.equal(l[0].offset, 0);
});

test("the joined transcript moves each video's lines by its start, and splits back", () => {
  const l = withOffsets([A, B]);
  const cues = parseSrt(joinedSrt(l));
  assert.equal(cues.length, 4);
  assert.equal(cues[2].start, 32);
  const back = splitSrt(joinedSrt(l), l).map((t) => parseSrt(t));
  assert.equal(back[1][0].start, 2);
});

test("a Signal is found only in its own video", () => {
  const l = withOffsets([A, B]);
  const cues = parseSrt(joinedSrt(l));
  const q = [{ id: "1", kind: "bold", text: "Regulators have started to pay attention", source: "b", parts: [] }];
  const r = placeQuotes(q, cues, 30, { wholeSentences: false }, null, l);
  assert.ok(r.quotes[0].start >= 30, r.quotes[0].start);
  const r2 = placeQuotes([{ ...q[0], source: "a" }], cues, 30, { wholeSentences: false }, null, l);
  assert.ok(r2.quotes[0].start < 30, r2.quotes[0].start);
});

test("reordering moves clips with their video; removing a video drops its clips and lines", () => {
  const before = withOffsets([A, B]);
  const p = { short: { segments: [{ id: "s1", start: 2, end: 6 }, { id: "s2", start: 33, end: 38 }], quotes: [{ id: "q1", source: "a", text: "x" }, { id: "q2", source: "b", text: "y" }] }, topics: [{ id: "t", start: 31, end: 40 }] };
  const swapped = moveEdit(p, before, withOffsets([B, A]));
  assert.deepEqual(swapped.short.segments.map((s) => [s.start, s.end]), [[22, 26], [3, 8]]);
  assert.deepEqual(swapped.topics.map((t) => [t.start, t.end]), [[1, 10]]);
  const onlyB = moveEdit(p, before, withOffsets([B]));
  assert.deepEqual(onlyB.short.segments.map((s) => s.id), ["s2"]);
  assert.equal(onlyB.short.segments[0].start, 3);
  assert.deepEqual(onlyB.short.quotes.map((q) => q.id), ["q2"]);
  const added = moveEdit(p, before, withOffsets([A, B, { id: "c", duration: 5 }]));
  assert.equal(added.moved, false);
  assert.equal(added.short, p.short);
});

test("a clip never runs into the next video", () => {
  const l = withOffsets([A, B]);
  const s = keepInOwnVideo({ segments: [{ start: 25, end: 34 }, { start: 31, end: 35 }] }, l);
  assert.deepEqual(s.segments.map((x) => x.end), [30, 35]);
});

test("the sessions' people are merged once", () => {
  const ag = (id, people) => ({ event: { id: "e", title: "Forum" }, session: { id, title: `S${id}`, people } });
  const m = mergedAgenda([{ agenda: ag("1", [{ name: "Asha Rao" }, { name: "Li Wei" }]) }, { agenda: ag("2", [{ name: "asha rao" }, { name: "Sam" }]) }], { x: 1 });
  assert.deepEqual(m.session.people.map((x) => x.name), ["Asha Rao", "Li Wei", "Sam"]);
  assert.equal(m.sessions.length, 2);
  assert.deepEqual(m.photos, { x: 1 });
});

test("a timeline time is read from its own video, never past its end", () => {
  const p = { sources: [{ id: "a", path: "/a.mp4", duration: 30 }, { id: "b", path: "/b.mp4", duration: 20 }] };
  const v = videoRef(p);
  assert.deepEqual(inputAt(v, 32.5, 4), ["-ss", "2.500", "-t", "4.000", "-i", "/b.mp4"]);
  assert.deepEqual(inputAt(v, 28, 5), ["-ss", "28.000", "-t", "2.000", "-i", "/a.mp4"]);
  assert.deepEqual(boundsAt(v, 40), [30, 50]);
  // one video: its path, read as before
  assert.equal(videoRef({ videoPath: "/x.mp4", duration: 9 }), "/x.mp4");
  assert.deepEqual(inputAt("/x.mp4", 3, 2), ["-ss", "3.000", "-t", "2.000", "-i", "/x.mp4"]);
});

test("a question about clips is asked of each video in its own times, answers back in order", async () => {
  const v = videoRef({ sources: [{ id: "a", path: "/a.mp4", duration: 30 }, { id: "b", path: "/b.mp4", duration: 20 }] });
  const asked = [];
  const r = await perVideo(v, [{ start: 35, len: 4 }, { start: 2, len: 3 }, { start: 40, len: 30 }], async (file, cs) => {
    asked.push([file, cs.map((c) => [c.start, c.len])]);
    return cs.map((c) => `${file}@${c.start}`);
  });
  assert.deepEqual(r, ["/b.mp4@5", "/a.mp4@2", "/b.mp4@10"]);
  assert.deepEqual(asked, [["/b.mp4", [[5, 4], [10, 10]]], ["/a.mp4", [[2, 3]]]]);
});

test("pauses are measured per video and put one after another on the timeline", { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "multi-"));
  const mk = (name, d, audio) => {
    const f = path.join(dir, name);
    execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", `testsrc=size=320x240:rate=25:duration=${d}`, ...(audio ? ["-f", "lavfi", "-i", `sine=frequency=440:duration=${d}`, "-c:a", "aac"] : []), "-c:v", "libx264", "-pix_fmt", "yuv420p", f]);
    return f;
  };
  const p = { sources: [{ id: "1", path: mk("a.mp4", 2, true), duration: 2 }, { id: "2", path: mk("b.mp4", 1.5, true), duration: 1.5 }] };
  const env = await silenceMap(p, {});
  assert.equal(env.db.length, 350);
  assert.ok(env.db[100] > -40 && env.db[300] > -40, `${env.db[100]} ${env.db[300]}`);
  assert.equal(cachedSilence(p).db.length, 350);
  fs.rmSync(dir, { recursive: true, force: true });
});
