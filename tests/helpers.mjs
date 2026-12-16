// Test helpers: a real API server on its own port and workspace, and ffmpeg measurements.
import { spawn, spawnSync, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Start `node server/index.js` on a free port with a throw-away workspace.
export async function startServer({ port = 5300 + Math.floor(Math.random() * 400), env = {} } = {}) {
  // TEST_WORKSPACE: a workspace kept between runs (warm caches), else a throw-away one
  const keep = process.env.TEST_WORKSPACE;
  if (keep) fs.mkdirSync(keep, { recursive: true });
  const workspace = keep || fs.mkdtempSync(path.join(os.tmpdir(), "clipforge-test-"));
  const proc = spawn(process.execPath, [path.join(ROOT, "server", "index.js")], {
    env: { ...process.env, API_PORT: String(port), WORKSPACE_DIR: workspace, AUTH: "off", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  proc.stdout.on("data", (d) => (log += d));
  proc.stderr.on("data", (d) => (log += d));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(`${base}/api/voices`);
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
    if (i === 99) throw new Error(`Server did not start:\n${log}`);
  }
  const api = async (method, url, body, headers = {}) => {
    const r = await fetch(base + url, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data };
  };
  const waitJob = async (jobId, ms = 15 * 60 * 1000) => {
    const t0 = Date.now();
    for (;;) {
      const { data } = await api("GET", `/api/jobs/${jobId}`);
      if (data.status !== "running") return data;
      if (Date.now() - t0 > ms) throw new Error(`Job ${jobId} timed out at: ${data.step}`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  };
  const stop = () => {
    proc.kill("SIGTERM");
    if (!keep) fs.rmSync(workspace, { recursive: true, force: true });
  };
  return { base, api, waitJob, stop, workspace, log: () => log };
}

// Integrated loudness (LUFS) and true peak (dBFS) of a file's sound.
export function measure(file) {
  const r = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-af", "ebur128=peak=true", "-f", "null", "-"], { encoding: "utf8" });
  const sum = String(r.stderr || "").split("Summary:")[1] || "";
  return { I: Number(/I:\s+(-?[\d.]+) LUFS/.exec(sum)?.[1]), peak: Number(/Peak:\s+(-?[\d.]+) dBFS/.exec(sum)?.[1]) };
}
export function probeDuration(file) {
  return Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { encoding: "utf8" }).trim());
}
// A short test video made by ffmpeg alone: a tone that changes level, and a test picture.
export function makeTestVideo(file, seconds = 6) {
  execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", `testsrc2=size=640x360:rate=30:duration=${seconds}`, "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`,
    "-af", "volume='if(lt(t,3),0.05,0.9)':eval=frame", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", file]);
  return file;
}
