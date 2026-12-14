// End-to-end: subtitles moved off by a known amount are found and put back in step by the
// server's check-sync step. Needs a whole talk: TEST_LONG_VIDEO=… TEST_LONG_SRT=… node tests/e2e-sync.mjs
import fs from "node:fs";
import { startServer } from "./helpers.mjs";
import { parseSrt, buildSrt } from "../server/srt.js";

const video = process.env.TEST_LONG_VIDEO;
const srt = process.env.TEST_LONG_SRT;
if (!video || !srt) {
  console.log("skip: set TEST_LONG_VIDEO and TEST_LONG_SRT");
  process.exit(0);
}
const SHIFT = 7.3;
const s = await startServer();
let failed = false;
try {
  const cues = parseSrt(fs.readFileSync(srt, "utf8"));
  const off = buildSrt(cues.map((c) => ({ ...c, start: c.start + SHIFT, end: c.end + SHIFT })));
  const { data: p } = await s.api("POST", "/api/shorts5", { path: video, name: "sync" });
  await s.api("PUT", `/api/shorts5/${p.id}/transcript`, { name: "late.srt", text: off });
  const t0 = Date.now();
  const { data: r } = await s.api("POST", `/api/shorts5/${p.id}/check-sync`, {});
  const job = await s.waitJob(r.jobId);
  const after = parseSrt((await s.api("GET", `/api/shorts5/${p.id}/transcript`)).data.text);
  const moved = after[0].start - cues[0].start;
  console.log(JSON.stringify({ result: job.result, firstLineMovedBy: +moved.toFixed(2), seconds: Math.round((Date.now() - t0) / 1000) }));
  console.log(job.log.join("\n"));
  failed = job.status !== "done" || Math.abs(moved) > 0.15;
} finally {
  s.stop();
}
if (failed) {
  console.error("FAIL: subtitles not put back in step");
  process.exit(1);
}
console.log("ok");
