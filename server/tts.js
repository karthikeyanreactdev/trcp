// Tamil text-to-speech using Microsoft Edge's free neural voices (no API key).
import fs from "node:fs/promises";
import path from "node:path";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import { run } from "./ffmpeg.js";
import { PARLER_VOICES, isParlerVoice, parlerSpeak } from "./parler.js";

// Edge voices (online, instant) plus the local realistic Parler voices.
export function allVoices() {
  const out = { ...VOICES };
  for (const [id, v] of Object.entries(PARLER_VOICES)) out[id] = v.label;
  return out;
}

export const VOICES = {
  "ta-IN-PallaviNeural": "Pallavi (female, India)",
  "ta-IN-ValluvarNeural": "Valluvar (male, India)",
  "ta-LK-SaranyaNeural": "Saranya (female, Sri Lanka)",
  "ta-LK-KumarNeural": "Kumar (male, Sri Lanka)",
  "ta-MY-KaniNeural": "Kani (female, Malaysia)",
  "ta-MY-SuryaNeural": "Surya (male, Malaysia)",
  "ta-SG-VenbaNeural": "Venba (female, Singapore)",
  "ta-SG-AnbuNeural": "Anbu (male, Singapore)",
};

// Edge TTS limits the length of one request, so long text is split on sentence ends.
function chunkText(text, max = 900) {
  const sentences = text.match(/[^.!?।\n]+[.!?।]*\s*/g) || [text];
  const chunks = [];
  let cur = "";
  for (const s of sentences) {
    if ((cur + s).length > max && cur) {
      chunks.push(cur.trim());
      cur = "";
    }
    cur += s;
  }
  if (cur.trim()) chunks.push(cur.trim());
  return chunks;
}

async function synthOnce(text, outDir, voice, rate) {
  const tts = new MsEdgeTTS();
  try {
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
    await fs.mkdir(outDir, { recursive: true });
    const { audioFilePath } = await tts.toFile(outDir, text, { rate });
    return audioFilePath;
  } finally {
    tts.close();
  }
}

async function withRetry(fn, tries = 3) {
  let err;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      err = e;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  throw err;
}

/**
 * Speak `text` into `outFile` (mp3). `ratePercent` is e.g. 10 for +10% speed.
 * Returns the list of chunk files (concatenated by the caller with ffmpeg).
 */
export async function synthesize(text, workDir, { voice = "ta-IN-PallaviNeural", ratePercent = 0, cacheDir, log } = {}) {
  if (isParlerVoice(voice)) {
    // Parler speaks at its own pace; speed is applied afterwards with ffmpeg atempo
    // (keeps the pitch), so changing speed reuses the cached audio.
    const wav = await parlerSpeak(text, voice, cacheDir || path.join(workDir, "..", "parler-cache"), log);
    const tempo = Math.max(0.5, Math.min(2, 1 + ratePercent / 100));
    await fs.mkdir(workDir, { recursive: true });
    const out = path.join(workDir, "voice.mp3");
    await run("ffmpeg", ["-y", "-i", wav, "-af", `atempo=${tempo.toFixed(3)}`, "-ar", "24000", "-ac", "1", "-b:a", "96k", out]);
    return [out];
  }
  const rate = `${ratePercent >= 0 ? "+" : ""}${Math.round(ratePercent)}%`;
  const files = [];
  const chunks = chunkText(text);
  for (let i = 0; i < chunks.length; i++) {
    const dir = path.join(workDir, `chunk_${i}`);
    const file = await withRetry(() => synthOnce(chunks[i], dir, voice, rate));
    files.push(file);
  }
  return files;
}
