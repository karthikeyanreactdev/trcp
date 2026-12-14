// Thin wrappers around ffmpeg / ffprobe.
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import { track } from "./jobctx.js";

export function run(cmd, args) {
  return new Promise((resolve, reject) => {
    // tracked: Stop ends a running ffmpeg at once instead of after it finishes
    const p = track(spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] }));
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) =>
      code === 0 ? resolve(out) : reject(new Error(`${cmd} exited ${code}: ${err.slice(-1500)}`))
    );
  });
}

export async function probe(file) {
  const out = await run("ffprobe", ["-v", "error", "-show_format", "-show_streams", "-of", "json", file]);
  const j = JSON.parse(out);
  const v = j.streams.find((s) => s.codec_type === "video");
  return {
    duration: parseFloat(j.format.duration) || 0,
    hasAudio: j.streams.some((s) => s.codec_type === "audio"),
    width: v?.width || 0,
    height: v?.height || 0,
  };
}

export async function duration(file) {
  return (await probe(file)).duration;
}

// Concatenate files that share codecs/parameters without re-encoding.
export async function concatCopy(files, outFile, listFile) {
  const body = files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n");
  await fs.writeFile(listFile, body);
  await run("ffmpeg", ["-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy", outFile]);
}

// Concatenate audio chunks into one wav (re-encode so durations are exact).
export async function concatAudio(files, outFile, listFile) {
  const body = files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n");
  await fs.writeFile(listFile, body);
  await run("ffmpeg", [
    "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", listFile,
    // Tighten pacing: drop leading silence and shorten pauses longer than 0.35 s to 0.2 s.
    "-af", "silenceremove=start_periods=1:start_threshold=-45dB:stop_periods=-1:stop_duration=0.35:stop_silence=0.2:stop_threshold=-45dB",
    "-ar", "48000", "-ac", "2", outFile,
  ]);
}
