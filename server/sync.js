// Is a subtitle file in step with this video? (From short-video's subs.py, on the loudness
// envelope ClipForge already keeps for every video.)
//
// Where people speak is read from the sound: 10 ms frames louder than a level between the
// room's background and its speech. The subtitles' lines make a second mask. The two are slid
// over each other (±5 min, 0.1 s steps): at the right shift the lines sit on speech far more
// than at any other. `lift` = coverage at the best shift minus the median coverage; the shift is
// trusted when lift ≥ 0.08 and each third of the video gives the same shift (±1 s): a wrong
// film's subtitles, or a different cut, give no clear peak and are left alone.
// Measured in short-video: right subtitles lift 0.30, another film's 0.03; a Tamil film's
// English SRT was found 77.6 s late in all three thirds.
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { buildSrt } from "./srt.js";
import { run } from "./ffmpeg.js";

export const BIN = 0.1; // seconds per step
const FRAME = 0.01; // the envelope's frame (10 ms)

// Speech per 0.1 s bin (1/0) from the envelope (Int8 dB per 10 ms).
export function speechMask(db) {
  const n = db.length;
  if (!n) return new Uint8Array(0);
  const sorted = Array.from(db).sort((a, b) => a - b);
  const q = (f) => sorted[Math.min(n - 1, Math.max(0, Math.floor(f * n)))];
  const floor = q(0.15);
  const loud = q(0.85);
  const level = floor + 0.45 * (loud - floor);
  const per = Math.round(BIN / FRAME);
  const bins = Math.ceil(n / per);
  const out = new Uint8Array(bins);
  for (let b = 0; b < bins; b++) {
    let on = 0;
    let all = 0;
    for (let i = b * per; i < Math.min(n, (b + 1) * per); i++, all++) if (db[i] > level) on++;
    out[b] = all && on / all >= 0.3 ? 1 : 0;
  }
  return out;
}

// Speech per 0.1 s bin from speech stretches [{start, end}] in seconds (Silero VAD).
export function segmentMask(segs, bins) {
  const out = new Uint8Array(bins);
  for (const g of segs) for (let i = Math.max(0, Math.floor(g.start / BIN)); i < Math.min(bins, Math.ceil(g.end / BIN)); i++) out[i] = 1;
  return out;
}

// Where people speak in a video, by Silero VAD (whisper.cpp's whisper-vad-speech-segments and
// the ggml-silero model Whisper subtitles use): [{start, end}] in seconds, or null when the tool
// or the model is missing. About 1 s per 10 min of sound on an M-series Mac.
export async function vadSegments(video, modelDir = process.env.WHISPER_MODEL_DIR || path.join(os.homedir(), ".cache", "whisper-cpp")) {
  const model = path.join(modelDir, "ggml-silero-v5.1.2.bin");
  if (!fs.existsSync(model)) return null;
  let bin = "whisper-vad-speech-segments";
  try {
    execFileSync("sh", ["-c", "command -v whisper-vad-speech-segments"], { stdio: "ignore" });
  } catch {
    return null;
  }
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "vad-"));
  try {
    const wav = path.join(dir, "a.wav");
    await run("ffmpeg", ["-y", "-v", "error", "-i", video, "-vn", "-ac", "1", "-ar", "16000", wav]);
    const out = await run(bin, ["-np", "-vsd", "200", "-f", wav, "-vm", model]);
    const segs = [];
    for (const m of String(out).matchAll(/start = ([\d.]+), end = ([\d.]+)/g)) segs.push({ start: Number(m[1]) / 100, end: Number(m[2]) / 100 });
    return segs;
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

// Subtitle lines per 0.1 s bin (1/0).
export function cueMask(cues, bins) {
  const out = new Uint8Array(bins);
  for (const c of cues) {
    const a = Math.max(0, Math.floor(c.start / BIN));
    const b = Math.min(bins, Math.ceil(c.end / BIN));
    for (let i = a; i < b; i++) out[i] = 1;
  }
  return out;
}

// For every shift (in bins, -maxShift…+maxShift), how much better subtitle bins sit on speech
// than the bins between lines do, when the subtitles are moved by that shift: P(speech | line) −
// P(speech | no line). (A panel talks almost all the time, so plain coverage hardly changes with
// the shift; the difference does.) Only bins in [from, to) whose shifted place is inside the
// video count.
function coverage(cue, speech, maxShift, from = 0, to = cue.length) {
  const out = new Float32Array(2 * maxShift + 1);
  for (let k = -maxShift; k <= maxShift; k++) {
    let nOn = 0, hitOn = 0, nOff = 0, hitOff = 0;
    const a = Math.max(from, -k);
    const b = Math.min(to, speech.length - k);
    for (let i = a; i < b; i++) {
      if (cue[i]) {
        nOn++;
        hitOn += speech[i + k];
      } else {
        nOff++;
        hitOff += speech[i + k];
      }
    }
    // too little overlap left at this shift to say anything
    const enough = b - a >= 0.5 * (to - from) && nOn >= 50 && nOff >= 20;
    out[k + maxShift] = enough ? hitOn / nOn - hitOff / nOff : 0;
  }
  return out;
}

const median = (a) => {
  const s = Array.from(a).sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};
function peak(cov, maxShift) {
  let best = 0;
  for (let k = 1; k < cov.length; k++) if (cov[k] > cov[best]) best = k;
  return { shift: (best - maxShift) * BIN, cov: cov[best], lift: cov[best] - median(cov) };
}

// { offset, lift, thirds, trusted }: add `offset` seconds to every subtitle time to put it in
// step with the sound. null when there is too little to go on.
// `sound`: { segs } (VAD speech stretches, best) or { db, seconds } (the loudness envelope).
export function findOffset(cues, sound, { maxSeconds = 300 } = {}) {
  const speech = sound.segs ? segmentMask(sound.segs, Math.ceil((sound.seconds || Math.max(...sound.segs.map((g) => g.end), 0)) / BIN)) : speechMask(sound.db || sound);
  if (cues.length < 10 || speech.length < 600) return null;
  const cue = cueMask(cues, speech.length);
  // never more than a quarter of the video either way (each third must still overlap itself)
  const maxShift = Math.round(Math.min(maxSeconds, (speech.length * BIN) / 6) / BIN);
  const all = peak(coverage(cue, speech, maxShift), maxShift);
  const third = Math.floor(cue.length / 3);
  const thirds = [0, 1, 2].map((t) => peak(coverage(cue, speech, maxShift, t * third, t === 2 ? cue.length : (t + 1) * third), maxShift).shift);
  const agree = thirds.every((x) => Math.abs(x - all.shift) <= 1);
  return {
    offset: Math.round(all.shift * 10) / 10,
    lift: Math.round(all.lift * 1000) / 1000,
    thirds: thirds.map((x) => Math.round(x * 10) / 10),
    trusted: all.lift >= 0.08 && agree,
  };
}

// The subtitles moved by `offset` seconds; lines that would start before 0 are dropped.
export function shiftedSrt(cues, offset) {
  return buildSrt(
    cues
      .map((c) => ({ start: c.start + offset, end: c.end + offset, text: c.text }))
      .filter((c) => c.start >= 0),
  );
}
