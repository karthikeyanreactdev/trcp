import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { jobStore } from "../server/job-store.js";
import { startServer } from "./helpers.mjs";

test("jobs on disk: finished ones come back as they were, running ones as interrupted", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jobs-"));
  const st = jobStore(dir);
  st.save({ id: "a1", kind: "render", status: "done", log: ["x"], result: { name: "recap.mp4" } }, true);
  st.save({ id: "b2", kind: "shorts5-render", status: "running", step: "Cutting", log: ["y"] }, true);
  fs.writeFileSync(path.join(dir, "old.json"), JSON.stringify({ id: "old", status: "done", savedAt: Date.now() - 30 * 86400e3 }));
  fs.writeFileSync(path.join(dir, "bad.json"), "{");
  const jobs = Object.fromEntries(jobStore(dir).load().map((j) => [j.id, j]));
  assert.deepEqual(Object.keys(jobs).sort(), ["a1", "b2"]);
  assert.equal(jobs.a1.result.name, "recap.mp4");
  assert.equal(jobs.b2.status, "error");
  assert.ok(jobs.b2.interrupted && /restarted/.test(jobs.b2.error));
  assert.deepEqual(jobs.b2.log, ["y"]);
  assert.ok(!fs.existsSync(path.join(dir, "old.json")), "a week-old job is removed");
  // the interrupted state is written back, so it stays so
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "b2.json"), "utf8")).status, "error");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the server keeps its jobs across a restart", async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "clipforge-jobs-"));
  fs.mkdirSync(path.join(ws, "jobs"));
  fs.writeFileSync(path.join(ws, "jobs", "c3.json"), JSON.stringify({ id: "c3", kind: "render", status: "running", step: "Cutting clips", log: ["Cutting clips"], savedAt: Date.now() }));
  const s = await startServer({ env: { WORKSPACE_DIR: ws } });
  try {
    const { status, data } = await s.api("GET", "/api/jobs/c3");
    assert.equal(status, 200);
    assert.equal(data.status, "error");
    assert.equal(data.step, "Interrupted");
  } finally {
    s.stop();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
