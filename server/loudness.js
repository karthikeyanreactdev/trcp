// Loudness, as broadcasters and YouTube measure it (EBU R128 / LUFS).
//
// - measure(): integrated loudness, true peak and range of a file or of a stretch of it.
// - gainTo(): the dB that brings a measured sound to a target, kept within ±maxDb.
// - normalizeFile(): two-pass linear loudnorm of a finished video's sound to a target (the
//   picture is copied, not encoded again). YouTube plays at about −14 LUFS; quieter videos
//   sound weak next to others, louder ones are turned down.
// Measurements are cached in memory by file, size, time and stretch.
import fs from "node:fs";
import fsp from "node:fs/promises";
import { spawn as spawnRaw } from "node:child_process";
import { track } from "./jobctx.js";

const spawn = (...a) => track(spawnRaw(...a));

export const DEFAULTS = { target: -14, truePeak: -1, range: 11, voice: -16 };

function ffmpegErr(args) {
  return new Promise((resolve, reject) => {
    const p = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(err) : reject(new Error(`ffmpeg exited ${code}: ${err.slice(-800)}`))));
  });
}

// The loudnorm filter's JSON report at the end of ffmpeg's log.
export function parseLoudnorm(log) {
  const s = String(log);
  const a = s.lastIndexOf("{");
  const b = s.lastIndexOf("}");
  if (a === -1 || b < a) return null;
  try {
    const j = JSON.parse(s.slice(a, b + 1));
    const n = (k) => Number(j[k]);
    return { I: n("input_i"), TP: n("input_tp"), LRA: n("input_lra"), thresh: n("input_thresh"), offset: n("target_offset") };
  } catch {
    return null;
  }
}

const cache = new Map();
function keyOf(file, start, dur) {
  let st = { size: 0, mtimeMs: 0 };
  try {
    st = fs.statSync(file);
  } catch {}
  return `${file}|${st.size}|${st.mtimeMs}|${start ?? ""}|${dur ?? ""}`;
}

// { I, TP, LRA, thresh } of the whole file, or of [start, start + dur]. I is -Infinity for silence.
export async function measure(file, { start, dur, target = DEFAULTS.target } = {}) {
  const key = keyOf(file, start, dur);
  if (cache.has(key)) return cache.get(key);
  const args = ["-hide_banner", "-nostats"];
  if (Number.isFinite(start)) args.push("-ss", Math.max(0, start).toFixed(3));
  if (Number.isFinite(dur)) args.push("-t", Math.max(0.1, dur).toFixed(3));
  args.push("-i", file, "-vn", "-af", `loudnorm=I=${target}:TP=${DEFAULTS.truePeak}:LRA=${DEFAULTS.range}:print_format=json`, "-f", "null", "-");
  const m = parseLoudnorm(await ffmpegErr(args));
  if (!m) throw new Error(`Couldn't measure the loudness of ${file}`);
  cache.set(key, m);
  return m;
}

// dB to add so a sound measured at `measured` LUFS lands on `target`; 0 for silence or nonsense.
export function gainTo(measured, target, maxDb = 12) {
  if (!Number.isFinite(measured) || measured < -60 || !Number.isFinite(target)) return 0;
  return Math.max(-maxDb, Math.min(maxDb, target - measured));
}

// The ffmpeg filter for the second pass, from the first pass's measurement (linear: one gain for
// the whole file, so the mix is not pumped).
export function loudnormFilter(m, { target = DEFAULTS.target, truePeak = DEFAULTS.truePeak, range = DEFAULTS.range } = {}) {
  const lra = Math.max(range, Math.ceil(Number.isFinite(m.LRA) ? m.LRA : range));
  return `loudnorm=I=${target}:TP=${truePeak}:LRA=${lra}:measured_I=${m.I}:measured_TP=${m.TP}:measured_LRA=${m.LRA}:measured_thresh=${m.thresh}:offset=${m.offset}:linear=true:print_format=summary`;
}

// Bring a finished video's (or sound file's) sound to `target` LUFS, in place. The picture is
// copied. Returns { before, gain } or null when the file has no sound.
export async function normalizeFile(file, { target = DEFAULTS.target, truePeak = DEFAULTS.truePeak } = {}) {
  let m;
  try {
    m = await measure(file, { target });
  } catch {
    return null;
  }
  if (!Number.isFinite(m.I) || m.I < -70) return null; // silent: nothing to bring up
  const tmp = file.replace(/(\.\w+)$/, `.loud$1`);
  const isVideo = /\.(mp4|mov|m4v|mkv)$/i.test(file);
  const args = ["-y", "-v", "error", "-i", file, "-map", "0", "-c", "copy", "-af", loudnormFilter(m, { target, truePeak }), "-ar", "48000"];
  if (isVideo) args.push("-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart");
  else args.push("-c:a", "pcm_s16le");
  args.push(tmp);
  await ffmpegErr(args);
  await fsp.rename(tmp, file);
  cache.delete(keyOf(file));
  return { before: m.I, gain: +(target - m.I).toFixed(2) };
}
