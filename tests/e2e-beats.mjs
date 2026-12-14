// Every cut on a beat: renders the test Short with look.cutOnBeat and the "news" music, then checks
// that each cut (the start of a new clip or card) sits on a beat of that music.
// TEST_VIDEO=… TEST_SRT=… node tests/e2e-beats.mjs
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer, ROOT } from "./helpers.mjs";

const video = process.env.TEST_VIDEO;
const srt = process.env.TEST_SRT;
if (!video || !srt) {
  console.log("skip: set TEST_VIDEO and TEST_SRT");
  process.exit(0);
}
const s = await startServer();
try {
  const { data: p } = await s.api("POST", "/api/shorts5", { path: video, name: "beats" });
  await s.api("PUT", `/api/shorts5/${p.id}/transcript`, { name: "talk.srt", text: fs.readFileSync(srt, "utf8") });
  const short = {
    title: "Beats",
    intro: [{ title: "On the beat", text: "A card", seconds: 2 }],
    segments: [
      { start: 12.5, end: 24, speaker: "Speaker One, Bank" },
      { start: 60, end: 71, speaker: "Speaker Two, Fund" },
    ],
    look: { aspect: "9:16", music: true, musicMood: "news", cutOnBeat: true },
  };
  await s.api("PUT", `/api/shorts5/${p.id}/short`, { short });
  const { data: r } = await s.api("POST", `/api/shorts5/${p.id}/render`, {});
  const job = await s.waitJob(r.jobId);
  if (job.status !== "done") throw new Error(`render failed: ${job.error}\n${job.log.join("\n")}`);
  console.log(job.log.filter((l) => /beat/i.test(l)).join("\n"));
  const tl = (await s.api("GET", `/api/shorts5/${p.id}`)).data.renders[0].timeline;
  // the same music on its own (music.py is seeded), and its beat
  const py = path.join(ROOT, "tts-env", "bin", "python");
  const wav = path.join(os.tmpdir(), `beat-${process.pid}.wav`);
  spawnSync(py, [path.join(ROOT, "scripts", "music.py")], { input: JSON.stringify({ mood: "news", seconds: 40, out: wav }) });
  const b = JSON.parse(spawnSync(py, [path.join(ROOT, "scripts", "beats.py")], { input: JSON.stringify({ file: wav }) }).stdout);
  fs.rmSync(wav, { force: true });
  const cuts = tl.slice(1).filter((x, k) => !(x.kind === "clip" && tl[k].kind === "clip" && x.src && tl[k].src && Math.abs(x.src[0] - tl[k].src[1]) < 3)).map((x) => x.t0);
  const off = cuts.map((t) => {
    const d = ((t % b.period) + b.period) % b.period;
    return Math.min(d, b.period - d);
  });
  console.log(JSON.stringify({ bpm: b.bpm, cuts, offBeatMs: off.map((x) => Math.round(x * 1000)) }));
  if (off.some((x) => x > 0.025)) throw new Error("a cut is off the beat");
} finally {
  s.stop();
}
