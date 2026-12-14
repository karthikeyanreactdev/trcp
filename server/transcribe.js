// Makes subtitles (.srt with timestamps) from the movie's own audio with Whisper (whisper.cpp), locally.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { run } from "./ffmpeg.js";
import { buildSrt, parseSrt } from "./srt.js";
import { track } from "./jobctx.js";

const MODEL_DIR = process.env.WHISPER_MODEL_DIR || path.join(os.homedir(), ".cache", "whisper-cpp");
const MODEL = path.join(MODEL_DIR, process.env.WHISPER_MODEL || "ggml-large-v3-turbo-q5_0.bin");
const VAD_MODEL = path.join(MODEL_DIR, "ggml-silero-v5.1.2.bin");

const LANGS = {
  tamil: "ta",
  english: "en",
  afrikaans: "af",
  albanian: "sq",
  amharic: "am",
  arabic: "ar",
  armenian: "hy",
  assamese: "as",
  azerbaijani: "az",
  basque: "eu",
  belarusian: "be",
  bengali: "bn",
  bosnian: "bs",
  bulgarian: "bg",
  burmese: "my",
  cantonese: "yue",
  catalan: "ca",
  chinese: "zh",
  croatian: "hr",
  czech: "cs",
  danish: "da",
  dutch: "nl",
  estonian: "et",
  filipino: "tl",
  finnish: "fi",
  french: "fr",
  galician: "gl",
  georgian: "ka",
  german: "de",
  greek: "el",
  gujarati: "gu",
  hausa: "ha",
  hebrew: "he",
  hindi: "hi",
  hungarian: "hu",
  icelandic: "is",
  indonesian: "id",
  italian: "it",
  japanese: "ja",
  javanese: "jw",
  kannada: "kn",
  kazakh: "kk",
  khmer: "km",
  korean: "ko",
  lao: "lo",
  latvian: "lv",
  lithuanian: "lt",
  macedonian: "mk",
  malay: "ms",
  malayalam: "ml",
  maltese: "mt",
  maori: "mi",
  marathi: "mr",
  mongolian: "mn",
  nepali: "ne",
  norwegian: "no",
  odia: "or",
  pashto: "ps",
  persian: "fa",
  polish: "pl",
  portuguese: "pt",
  punjabi: "pa",
  romanian: "ro",
  russian: "ru",
  sanskrit: "sa",
  serbian: "sr",
  sindhi: "sd",
  sinhala: "si",
  slovak: "sk",
  slovenian: "sl",
  somali: "so",
  spanish: "es",
  swahili: "sw",
  swedish: "sv",
  tajik: "tg",
  telugu: "te",
  thai: "th",
  turkish: "tr",
  ukrainian: "uk",
  urdu: "ur",
  uzbek: "uz",
  vietnamese: "vi",
  welsh: "cy",
  yoruba: "yo",
  odiya: "or", oriya: "or", tagalog: "tl", mandarin: "zh",
};

function whisperBin() {
  try {
    return execFileSync("/bin/sh", ["-lc", "command -v whisper-cli"], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}

export function whisperStatus() {
  const bin = whisperBin();
  return { installed: !!bin, model: fs.existsSync(MODEL), vad: fs.existsSync(VAD_MODEL), modelPath: MODEL };
}

// Whisper can repeat a line many times over music; drop consecutive duplicates.
function cleanCues(cues) {
  const out = [];
  for (const c of cues) {
    const prev = out[out.length - 1];
    if (prev && prev.text === c.text) {
      prev.end = c.end;
      continue;
    }
    out.push(c);
  }
  return out;
}

export async function transcribeMovie(moviePath, { language = "", update = () => {} } = {}) {
  const st = whisperStatus();
  if (!st.installed) throw new Error("whisper-cli is not installed. Run: brew install whisper-cpp");
  if (!st.model) throw new Error(`Whisper model missing at ${MODEL}.`);

  const lang = LANGS[language.trim().toLowerCase()] || (language.trim().length === 2 ? language.trim() : "auto");
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "recap-whisper-"));
  const wav = path.join(dir, "audio.wav");
  const base = path.join(dir, "subs");

  try {
    update({ step: "Extracting audio", progress: 0.02 });
    await run("ffmpeg", ["-y", "-v", "error", "-i", moviePath, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav]);

    const threads = Math.max(4, Math.min(8, os.cpus().length - 2));
    const args = ["-m", MODEL, "-f", wav, "-l", lang, "-osrt", "-of", base, "-pp", "-t", String(threads), "-ml", "60", "-sow"];
    if (st.vad) args.push("--vad", "-vm", VAD_MODEL);
    update({ step: `Transcribing speech (${lang === "auto" ? "auto-detect language" : lang})`, progress: 0.05 });

    await new Promise((resolve, reject) => {
      const p = track(spawn(whisperBin(), args, { stdio: ["ignore", "pipe", "pipe"] }));
      let err = "";
      const onData = (d) => {
        const s = d.toString();
        err = (err + s).slice(-4000);
        const m = [...s.matchAll(/progress\s*=\s*(\d+)%/g)].pop();
        if (m) update({ step: `Transcribing speech: ${m[1]}%`, progress: 0.05 + 0.93 * (Number(m[1]) / 100) });
      };
      p.stdout.on("data", onData);
      p.stderr.on("data", onData);
      p.on("error", reject);
      p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`whisper-cli exited ${code}: ${err.slice(-800)}`))));
    });

    const raw = await fsp.readFile(`${base}.srt`, "utf8");
    const cues = cleanCues(parseSrt(raw));
    if (!cues.length) throw new Error("No speech was found in the audio.");
    return { srtText: buildSrt(cues), cues: cues.length, language: lang };
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

// whisper.cpp's DTW preset for word timing, from the model's file name
// ("ggml-large-v3-turbo-q5_0.bin" → "large.v3.turbo", "ggml-small.en.bin" → "small.en");
// "" when the model is not one whisper.cpp has a preset for (then no -dtw is passed).
const DTW_PRESETS = ["tiny", "tiny.en", "base", "base.en", "small", "small.en", "medium", "medium.en", "large.v1", "large.v2", "large.v3", "large.v3.turbo"];
export function dtwPreset(modelPath) {
  const m = /ggml-([a-z0-9.-]+?)(?:-q\d.*)?\.bin$/i.exec(path.basename(String(modelPath || "")));
  if (!m) return "";
  const name = m[1].toLowerCase().replace(/-/g, ".");
  return DTW_PRESETS.includes(name) ? name : "";
}
