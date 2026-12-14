// Word times by ear for a clip in two parts (needs whisper-cli and a model):
// TEST_VIDEO=… TEST_SRT=… node tests/e2e-words.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const video = process.env.TEST_VIDEO;
const srt = process.env.TEST_SRT;
if (!video || !srt) {
  console.log("skip: set TEST_VIDEO and TEST_SRT");
  process.exit(0);
}
process.env.WORKSPACE_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), "words-"));
await import("../server/env.js");
const { parseSrt } = await import("../server/srt.js");
const { wordsOf, timePartsByEar } = await import("../server/shorts5.js");
const words = wordsOf(parseSrt(fs.readFileSync(srt, "utf8")));
const parts = [
  { start: 12.5, end: 18 },
  { start: 60, end: 66 },
];
const t0 = Date.now();
const timed = await timePartsByEar(video, parts, words);
if (!timed) throw new Error("nothing heard");
const mid = (w) => (w.start + w.end) / 2;
const subs = words.filter((w) => parts.some((x) => mid(w) >= x.start && mid(w) <= x.end));
if (timed.length < subs.length) throw new Error(`lost words: ${timed.length} < ${subs.length}`);
for (const [k, w] of timed.entries()) {
  if (!parts.some((x) => w.start >= x.start - 0.01 && w.end <= x.end + 0.6)) throw new Error(`word outside its part: ${JSON.stringify(w)}`);
  if (k && timed[k - 1].start > w.start && !(timed[k - 1].start < 30 && w.start > 30)) throw new Error("words out of order");
}
const moved = timed.map((w, k) => (subs[k] ? Math.abs(w.start - subs[k].start) : 0));
console.log(JSON.stringify({ words: timed.length, subtitleWords: subs.length, meanMoveFromSubtitles: +(moved.reduce((a, b) => a + b, 0) / moved.length).toFixed(2), seconds: (Date.now() - t0) / 1000 }));
console.log(timed.slice(0, 8).map((w) => `${w.start.toFixed(2)} ${w.text}`).join(" | "));
