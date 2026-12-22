// Small pictures of a video at a moment, for the transcript (one per line). Made on demand with
// ffmpeg (seeking first, so each is quick), at most three at a time, and kept in the project's
// previews/thumbs/ so each is made once.
import fs from "node:fs";
import path from "node:path";
import { run } from "./ffmpeg.js";

let running = 0;
const waiting = [];
const slot = () => (running < 3 ? (running++, Promise.resolve()) : new Promise((r) => waiting.push(r)));
const free = () => (waiting.length ? waiting.shift()() : running--);
const busy = new Map(); // file → the picture being made

export async function lineThumb(file, dir, key, t) {
  const at = Math.max(0, Number(t) || 0);
  const out = path.join(dir, "previews", "thumbs", `${String(key).replace(/[^\w-]/g, "") || "main"}-${at.toFixed(1)}.jpg`);
  if (fs.existsSync(out)) return out;
  if (!busy.has(out)) {
    busy.set(out, (async () => {
      await slot();
      try {
        fs.mkdirSync(path.dirname(out), { recursive: true });
        const tmp = `${out}.${process.pid}.tmp.jpg`;
        await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-ss", at.toFixed(2), "-i", file, "-frames:v", "1", "-vf", "scale=192:-2", "-q:v", "5", tmp]);
        fs.renameSync(tmp, out);
      } finally {
        free();
      }
    })().finally(() => busy.delete(out)));
  }
  await busy.get(out);
  return out;
}
