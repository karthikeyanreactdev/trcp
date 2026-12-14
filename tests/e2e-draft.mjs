// End-to-end: the AI drafts a Short (real AI: TEST_ENGINE=claude by default), every scene's
// times are checked against its quote. TEST_VIDEO=… TEST_SRT=… node tests/e2e-draft.mjs
import fs from "node:fs";
import { startServer } from "./helpers.mjs";

const video = process.env.TEST_VIDEO;
const srt = process.env.TEST_SRT;
if (!video || !srt) {
  console.log("skip: set TEST_VIDEO and TEST_SRT");
  process.exit(0);
}
const s = await startServer();
let ok = false;
try {
  const { data: p } = await s.api("POST", "/api/shorts5", { path: video, name: "draft" });
  await s.api("PUT", `/api/shorts5/${p.id}/transcript`, { name: "talk.srt", text: fs.readFileSync(srt, "utf8") });
  const { data: r } = await s.api("POST", `/api/shorts5/${p.id}/draft`, { engine: process.env.TEST_ENGINE || "claude-cli", seconds: 30 });
  const job = await s.waitJob(r.jobId, 20 * 60 * 1000);
  console.log(job.log.join("\n"));
  const proj = (await s.api("GET", `/api/shorts5/${p.id}`)).data;
  console.log(JSON.stringify(proj.short?.segments?.map((g) => [g.start, g.end, g.speaker])));
  ok = job.status === "done" && proj.short?.segments?.length > 0;
  if (!ok) console.error(job.error);
} finally {
  s.stop();
}
process.exit(ok ? 0 : 1);
