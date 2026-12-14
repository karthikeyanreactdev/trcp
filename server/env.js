// Runs first (index.js imports it before anything else). The app calls `ffmpeg` by name; the
// Short's captions, name straps and graphics need the `ass` filter (libass), which Homebrew's
// plain `ffmpeg` lacks. When FFMPEG_DIR is set, or Homebrew's ffmpeg-full is installed, that
// ffmpeg comes first on PATH.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const candidates = [process.env.FFMPEG_DIR, "/opt/homebrew/opt/ffmpeg-full/bin", "/usr/local/opt/ffmpeg-full/bin"].filter(Boolean);
const dir = candidates.find((d) => fs.existsSync(path.join(d, "ffmpeg")));
if (dir && !String(process.env.PATH || "").split(path.delimiter).includes(dir)) {
  process.env.PATH = `${dir}${path.delimiter}${process.env.PATH || ""}`;
}

// Which filters the ffmpeg on PATH has (asked once).
let filters = null;
export function ffmpegHas(name) {
  if (filters === null) {
    const r = spawnSync("ffmpeg", ["-hide_banner", "-filters"], { encoding: "utf8" });
    filters = new Set(String(r.stdout || "").split("\n").map((l) => l.trim().split(/\s+/)[1]).filter(Boolean));
  }
  return filters.has(name);
}
