// HyperFrames quote slides vs Pillow, on a made-up talk (needs the tts-env Python and npm install):
// node tests/e2e-hyperframes.mjs [outDir]
// Renders the same three slides (bullets, a quote with a photo, a quote by initials) twice, in the
// phone shape and in the 16:9 split-screen panel: once all Pillow, once with the quotes from
// HyperFrames. Prints the times and writes side-by-side frames to outDir.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { renderHfSlides, hyperframesInstalled } from "../server/signals1-hyperframes.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PY = path.join(ROOT, "tts-env", "bin", "python");
if (!hyperframesInstalled() || !fs.existsSync(PY)) {
  console.log("skip: npm install and the tts-env Python are needed");
  process.exit(0);
}
const out = path.resolve(process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "hf-")));
fs.mkdirSync(out, { recursive: true });

// a stand-in headshot
const photo = path.join(out, "photo.png");
execFileSync(PY, ["-c", `from PIL import Image, ImageDraw
im = Image.new("RGB", (400, 400), (70, 90, 140)); d = ImageDraw.Draw(im)
d.ellipse([130, 70, 270, 210], fill=(235, 200, 170)); d.pieslice([70, 220, 330, 520], 180, 360, fill=(40, 50, 80))
im.save("${photo}")`]);

const scenes = [
  { type: "slide", layout: "bullets", start: 0, end: 5, kicker: "Payments", title: "Three things that changed", items: [{ text: "Real-time rails", at: 1 }, { text: "Open APIs", at: 2 }, { text: "Digital identity", at: 3 }] },
  { type: "slide", layout: "quote", start: 5, end: 11, kicker: "In their words", items: [{ text: "Trust is the real infrastructure we are building, not the pipes", at: 6 }], speaker: { name: "Asha Raman", org: "Monetary Authority", photo } },
  { type: "slide", layout: "quote", start: 11, end: 16, kicker: "", items: [{ text: "Regulation should move at the speed of the market", at: 11.8 }], speaker: { name: "Daniel Okafor", org: "Global Fintech Forum" } },
];
const shapes = [
  { name: "phone", job: { mode: "full" }, w: 1080, h: 1920 },
  { name: "split169", job: { mode: "panel", width: 960, height: 1080, logo: false }, w: 960, h: 1080 },
];
const draw = (job) =>
  new Promise((resolve, reject) => {
    const pr = spawn(PY, [path.join(ROOT, "scripts", "signals1-graphic.py")], { stdio: ["pipe", "ignore", "pipe"] });
    let err = "";
    pr.stderr.on("data", (d) => (err += d.toString().replace(/progress [\d.]+\n?/g, "")));
    pr.on("close", (c) => (c === 0 ? resolve(err.trim()) : reject(new Error(err))));
    pr.stdin.end(JSON.stringify(job));
  });
const secs = async (fn) => {
  const t = Date.now();
  const r = await fn();
  return [((Date.now() - t) / 1000).toFixed(1), r];
};

for (const sh of shapes) {
  const base = { duration: 16, fps: 30, ...sh.job, captions: [[0, 16, "captions stay drawn by Pillow"]], scenes: [], straps: [], crf: 18, preset: "medium" };
  const pil = { ...base, out: path.join(out, `${sh.name}-pillow.mp4`), scenes: structuredClone(scenes) };
  const [tp] = await secs(() => draw(pil));
  const hfJob = { ...base, out: path.join(out, `${sh.name}-hyperframes.mp4`), scenes: structuredClone(scenes) };
  fs.rmSync(path.join(out, "cache"), { recursive: true, force: true });
  const [th, st] = await secs(() => renderHfSlides(hfJob, path.join(out, "cache"), ({ log }) => log && console.log("  " + log)));
  if (st.rendered !== 2 || hfJob.scenes.filter((s) => s._hf).length !== 2) throw new Error(`${sh.name}: expected 2 HyperFrames slides, got ${JSON.stringify(st)}`);
  const [td, warn] = await secs(() => draw(hfJob));
  if (warn) throw new Error(`${sh.name}: renderer warned: ${warn}`);
  const [tc, st2] = await secs(() => renderHfSlides({ ...hfJob, scenes: structuredClone(scenes) }, path.join(out, "cache")));
  if (st2.cached !== 2) throw new Error(`${sh.name}: cache missed`);
  const probe = (f) => execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-count_frames", "-show_entries", "stream=width,height,nb_read_frames", "-of", "csv=p=0", f]).toString().trim();
  const a = probe(pil.out), b = probe(hfJob.out);
  if (a !== b) throw new Error(`${sh.name}: shapes differ ${a} vs ${b}`);
  console.log(`${sh.name}: Pillow ${tp} s | HyperFrames ${th} s (2 slides) + draw ${td} s | cached ${tc} s | ${b}`);
  // side by side at moments in each quote: Pillow left, HyperFrames right
  for (const t of [6.4, 9.5, 13.5]) {
    const png = path.join(out, `${sh.name}-t${t}.png`);
    execFileSync("ffmpeg", ["-v", "error", "-y", "-ss", String(t), "-i", pil.out, "-ss", String(t), "-i", hfJob.out, "-filter_complex", "[0:v][1:v]hstack,scale=iw/2:-2", "-frames:v", "1", png]);
  }
}
console.log(`frames in ${out}`);
