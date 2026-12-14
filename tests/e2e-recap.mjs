// End-to-end: a movie-style recap with a character name card, a movie moment that starts mid-line
// and a clip past the end: the render checks every time against the movie and its subtitles first.
// TEST_VIDEO=… TEST_SRT=… [TEST_KEEP=dir] node tests/e2e-recap.mjs
import fs from "node:fs";
import path from "node:path";
import { startServer, measure } from "./helpers.mjs";

const video = process.env.TEST_VIDEO;
const srt = process.env.TEST_SRT;
if (!video || !srt) {
  console.log("skip: set TEST_VIDEO and TEST_SRT");
  process.exit(0);
}
const s = await startServer();
let ok = false;
try {
  const script = {
    movie_title: "Test",
    hook: "",
    outro: "",
    youtube: { title: "t", description: "", hashtags: [] },
    scenes: [
      { heading: "a", narration: "The panel opens and the first guest talks about payments.", clips: [{ start: 2, end: 9 }, { start: 30, end: 40 }], card: { name: "Wilson", role: "Panel speaker" }, movieMoment: { start: "00:00:21", seconds: 4 } },
      { heading: "b", narration: "Then the talk turns to the region.", clips: [{ start: 60, end: 70 }, { start: 175, end: 400 }], card: { name: "Wilson", role: "again" } },
    ],
  };
  const { data: r } = await s.api("POST", "/api/render", { moviePath: video, script, srtText: fs.readFileSync(srt, "utf8"), config: { voice: "en-US-GuyNeural", langStyle: "english", aspect: "16:9", resolution: 720, targetSeconds: 30, loudness: -14 } });
  const job = await s.waitJob(r.jobId, 15 * 60 * 1000);
  console.log(job.log.join("\n"));
  if (job.status !== "done") throw new Error(job.error);
  const file = path.join(s.workspace, "outputs", job.result.base.split("/")[2], "recap.mp4");
  if (process.env.TEST_KEEP) fs.copyFileSync(file, path.join(process.env.TEST_KEEP, "recap.mp4"));
  const m = measure(file);
  console.log(JSON.stringify(m));
  const log = job.log.join("\n");
  ok = /Scene 2: a clip ran past the end/.test(log) && /Scene 2: Wilson already had a card/.test(log) && /Scene 1: movie moment moved/.test(log) && Math.abs(m.I + 14) < 1;
} finally {
  s.stop();
}
console.log(ok ? "ok" : "FAILED");
process.exit(ok ? 0 : 1);
