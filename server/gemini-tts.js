// Tamil narration with Google's Gemini text-to-speech (online, needs a Gemini API key).
// Uses the Interactions API: https://aistudio.google.com/docs/speech-generation
// The key is the same GEMINI_API_KEY the Gemini script writer uses (saved from the app).
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { run } from "./ffmpeg.js";

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/interactions";
const MODEL = process.env.GEMINI_TTS_MODEL || "gemini-3.8-flash-tts";
// A short delivery note per request. Google advises keeping it short and leaving gender, age
// and accent out of it; the voice itself carries those.
// Tanglish (Tamil script with English words like hero, twist, climax in English letters) gets
// a note asking for casual spoken Tamil with the English words said the way Tamil speakers say
// them, like a Tamil YouTube recap. Pure Tamil gets a plain storytelling note.
const STYLES = {
  tanglish:
    process.env.GEMINI_TTS_STYLE_TANGLISH ||
    "casual spoken Tamil, like a Tamil YouTube movie recap; English words said naturally, as Tamil speakers say them; engaging, natural pace",
  tamil: process.env.GEMINI_TTS_STYLE || "engaging Tamil storyteller, natural pace",
  english: process.env.GEMINI_TTS_STYLE_ENGLISH || "engaging movie-recap storyteller, clear Indian English, natural pace",
};
const isTanglish = (text) => /[\u0B80-\u0BFF]/.test(text) && /[A-Za-z]{2,}/.test(text);
export const styleFor = (text) =>
  !/[\u0B80-\u0BFF]/.test(text) ? STYLES.english : isTanglish(text) ? STYLES.tanglish : STYLES.tamil;

// Google's prebuilt voices with the one-word character from its docs. All of them speak Tamil.
const VOICE_LIST = [
  ["Charon", "informative"], ["Sadaltager", "knowledgeable"], ["Gacrux", "mature"], ["Sulafat", "warm"],
  ["Iapetus", "clear"], ["Algenib", "gravelly"], ["Orus", "firm"], ["Alnilam", "firm"],
  ["Rasalgethi", "informative"], ["Schedar", "even"], ["Achird", "friendly"], ["Umbriel", "easy-going"],
  ["Kore", "firm"], ["Aoede", "breezy"], ["Leda", "youthful"], ["Despina", "smooth"],
  ["Algieba", "smooth"], ["Erinome", "clear"], ["Vindemiatrix", "gentle"], ["Achernar", "soft"],
  ["Callirrhoe", "easy-going"], ["Autonoe", "bright"], ["Zephyr", "bright"], ["Puck", "upbeat"],
  ["Laomedeia", "upbeat"], ["Fenrir", "excitable"], ["Sadachbia", "lively"], ["Pulcherrima", "forward"],
  ["Zubenelgenubi", "casual"], ["Enceladus", "breathy"],
];
export const GEMINI_VOICES = Object.fromEntries(
  VOICE_LIST.map(([name, kind]) => [`gemini:${name}`, `${name} (${kind} · Gemini)`])
);
export const isGeminiVoice = (v) => typeof v === "string" && v.startsWith("gemini:");

// Scenes are usually well under this; very long text is split on sentence ends so each
// request stays far below the model's input limit and a retry never redoes much.
function pieces(text, max = 1500) {
  const sentences = text.match(/[^.!?।\n]+[.!?।]*\s*/g) || [text];
  const out = [];
  let cur = "";
  for (const s of sentences) {
    if ((cur + s).length > max && cur) {
      out.push(cur.trim());
      cur = "";
    }
    cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.length ? out : [text];
}

class GeminiError extends Error {
  constructor(message, retry, waitMs) {
    super(message);
    this.retry = retry;
    this.waitMs = waitMs;
  }
}

// "Please retry in 3h27m30s" / "retry in 20.5s" -> milliseconds (null if not given).
function retryDelayMs(msg) {
  const m = /retry in ((?:\d+h)?(?:\d+m)?(?:[\d.]+s)?)/i.exec(msg || "");
  if (!m || !m[1]) return null;
  const part = (u) => Number((new RegExp(`([\\d.]+)${u}`).exec(m[1]) || [0, 0])[1]);
  return ((part("h") * 60 + part("m")) * 60 + part("s")) * 1000;
}
const human = (ms) => {
  const min = Math.ceil(ms / 60000);
  return min >= 60 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${min} min`;
};

async function requestAudio(text, voiceName, style) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new GeminiError("Gemini voices need a Gemini API key. Paste one under the voice list.", false);
  const body = {
    model: MODEL,
    input: [
      {
        type: "user_input",
        content: [{ type: "text", text, annotations: [{ type: "speech_metadata", style }] }],
      },
    ],
    response_format: { type: "audio" },
    generation_config: { speech_config: [{ voice: voiceName }] },
  };
  let res;
  try {
    res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(180000),
    });
  } catch (e) {
    throw new GeminiError(`Couldn't reach Gemini (${e.name === "TimeoutError" ? "timed out" : e.message}). Check the internet connection.`, true);
  }
  const raw = await res.text();
  let json = null;
  try {
    json = JSON.parse(raw);
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const msg = json?.error?.message || raw.slice(0, 300) || `HTTP ${res.status}`;
    if (res.status === 400 && /api key/i.test(msg)) throw new GeminiError("Gemini rejected the API key. Paste a valid key under the voice list.", false);
    if (res.status === 401 || res.status === 403) throw new GeminiError(`Gemini refused the request: ${msg}`, false);
    if (res.status === 429) {
      // A per-minute limit clears in seconds and is worth waiting for. A daily limit (the free
      // tier allows only a few requests a day) won't clear during this render, so stop at once.
      const wait = retryDelayMs(msg);
      if (/per day|daily/i.test(msg) || (wait && wait > 120000)) {
        throw new GeminiError(
          `Gemini's daily limit for this key is used up${/free tier/i.test(msg) ? " (free tier)" : ""}.` +
            (wait ? ` Try again in about ${human(wait)},` : " Try again tomorrow,") +
            " or turn on billing for the key's Google Cloud project (ai.dev/rate-limit). Scenes already voiced are saved and won't be requested again.",
          false
        );
      }
      throw new GeminiError(`Gemini's per-minute limit was hit.`, true, wait ? Math.min(wait + 1000, 120000) : null);
    }
    throw new GeminiError(`Gemini voice failed (HTTP ${res.status}): ${msg}`, res.status >= 500);
  }
  // The audio is base64 in the last "audio" item of the model_output steps.
  const audio = (json?.steps || [])
    .filter((s) => s.type === "model_output")
    .flatMap((s) => s.content || [])
    .filter((c) => c.type === "audio" && c.data)
    .pop();
  const data = audio?.data || json?.output_audio?.data;
  if (!data) throw new GeminiError("Gemini returned no audio for this text.", true);
  return Buffer.from(data, "base64");
}

async function requestWithRetry(text, voiceName, log) {
  let last;
  for (let i = 0; i < 4; i++) {
    try {
      return await requestAudio(text, voiceName, styleFor(text));
    } catch (e) {
      last = e;
      if (!e.retry) throw e;
      const wait = e.waitMs || 4000 * 2 ** i;
      log?.(`${e.message} Trying again in ${Math.round(wait / 1000)}s…`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw last;
}

/**
 * Speak `text` with a Gemini voice into a WAV file and return its path.
 * Results are cached by model, voice, style and text, so re-rendering (or changing the speed,
 * which is applied afterwards) doesn't call Google again or cost anything.
 */
export async function geminiSpeak(text, voice, cacheDir, log) {
  const voiceName = voice.slice("gemini:".length);
  if (!GEMINI_VOICES[voice]) throw new Error(`Unknown Gemini voice: ${voiceName}`);
  await fs.mkdir(cacheDir, { recursive: true });
  const id = crypto.createHash("sha256").update(JSON.stringify([MODEL, voiceName, styleFor(text), text])).digest("hex").slice(0, 32);
  const out = path.join(cacheDir, `gemini_${id}.wav`);
  try {
    await fs.access(out);
    return out;
  } catch {
    /* not cached yet */
  }
  const parts = pieces(text);
  const files = [];
  for (let i = 0; i < parts.length; i++) {
    const f = path.join(cacheDir, `gemini_${id}_${i}.wav`);
    await fs.writeFile(f, await requestWithRetry(parts[i], voiceName, log));
    files.push(f);
  }
  if (files.length === 1) {
    await fs.rename(files[0], out);
  } else {
    // Join the pieces with a short breath between them.
    const inputs = files.flatMap((f) => ["-i", f]);
    const filter = files.map((_, i) => `[${i}:a]apad=pad_dur=0.25[a${i}]`).join(";") +
      ";" + files.map((_, i) => `[a${i}]`).join("") + `concat=n=${files.length}:v=0:a=1[out]`;
    await run("ffmpeg", ["-y", ...inputs, "-filter_complex", filter, "-map", "[out]", out]);
    await Promise.all(files.map((f) => fs.rm(f, { force: true })));
  }
  return out;
}
