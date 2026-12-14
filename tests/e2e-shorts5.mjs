// End-to-end: a Shorts v5 project from a real talk clip, rendered by the real server.
// Needs a video and its .srt: TEST_VIDEO=… TEST_SRT=… node tests/e2e-shorts5.mjs
// Prints the render's length and loudness, and fails when the render fails.
// TEST_SEGMENTS='[{"start":…,"end":…,"parts":[…]}]' and TEST_LOOK='{…}' change the Short; TEST_KEEP=dir keeps it.
import fs from "node:fs";
import { startServer, measure, probeDuration } from "./helpers.mjs";

const video = process.env.TEST_VIDEO;
const srt = process.env.TEST_SRT;
if (!video || !srt) {
  console.log("skip: set TEST_VIDEO and TEST_SRT");
  process.exit(0);
}
const aspects = (process.env.TEST_ASPECTS || "9:16").split(",");
const s = await startServer();
try {
  const { data: p } = await s.api("POST", "/api/shorts5", { path: video, name: "e2e" });
  if (!p.id) throw new Error(`create: ${JSON.stringify(p)}`);
  await s.api("PUT", `/api/shorts5/${p.id}/transcript`, { name: "talk.srt", text: fs.readFileSync(srt, "utf8") });
  const short = {
    title: "E2E",
    segments: process.env.TEST_SEGMENTS
      ? JSON.parse(process.env.TEST_SEGMENTS)
      : [
          { start: 12.5, end: 24, speaker: "Speaker One, Bank" },
          { start: 60, end: 71, speaker: "Speaker Two, Fund" },
        ],
    look: { aspect: aspects[0], makeAspects: aspects, music: true, ...(process.env.TEST_LOOK ? JSON.parse(process.env.TEST_LOOK) : {}) },
    ...(process.env.TEST_EXTRA ? JSON.parse(process.env.TEST_EXTRA) : {}),
  };
  const put = await s.api("PUT", `/api/shorts5/${p.id}/short`, { short });
  if (put.status !== 200) throw new Error(`short: ${JSON.stringify(put.data)}`);
  const t0 = Date.now();
  const { data: r } = await s.api("POST", `/api/shorts5/${p.id}/render`, process.env.TEST_ENGINE ? { engine: process.env.TEST_ENGINE } : {});
  const job = await s.waitJob(r.jobId);
  if (job.status !== "done") throw new Error(`render failed: ${job.error}\n${job.log.join("\n")}`);
  const proj = (await s.api("GET", `/api/shorts5/${p.id}`)).data;
  for (const rr of proj.renders.slice(0, aspects.length)) {
    const file = `${s.workspace}/shorts5/${p.id}/${rr.file}`;
    const m = measure(file);
    console.log(JSON.stringify({ aspect: rr.aspect, seconds: +probeDuration(file).toFixed(2), lufs: m.I, peak: m.peak, renderSeconds: Math.round((Date.now() - t0) / 1000) }));
    if (process.env.TEST_KEEP) fs.copyFileSync(file, `${process.env.TEST_KEEP}/short-${rr.aspect.replace(":", "x")}.mp4`);
  }
  console.log(job.log.slice(process.env.TEST_LOG ? 0 : -12).join("\n"));
} finally {
  s.stop();
}
