// YouTube chapters for a full video the user uploads (their own video, not a recap).
// Each video is a small project in workspace/chapters/<id>/: the video stays where it is
// (uploads or its own folder); the project keeps the transcript, the chapters and one
// thumbnail per chapter. The AI reads the timed transcript and splits it into topics.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { run, probe } from "./ffmpeg.js";
import { compactSrt, parseSrt, tsToSeconds } from "./srt.js";
import { runOllama } from "./ollama.js";
import { runCli } from "./cli.js";
import { streamFinal, textOf } from "./script.js";
import { parseJsonText } from "./safe.js";

// YouTube shows chapters when the first starts at 0:00, there are at least 3, and each is 10 s or more.
const MIN_LEN = 10;

export function ytTime(sec) {
  const t = Math.max(0, Math.floor(sec));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}
export const chaptersText = (chapters) => chapters.map((c) => `${ytTime(c.start)} ${c.title}`).join("\n");

export function createStore(root) {
  fs.mkdirSync(root, { recursive: true });
  const dirOf = (id) => path.join(root, path.basename(String(id)));
  const fileOf = (id) => path.join(dirOf(id), "project.json");

  function load(id) {
    try {
      return JSON.parse(fs.readFileSync(fileOf(id), "utf8"));
    } catch {
      const e = new Error("That chapters project is gone.");
      e.status = 404;
      throw e;
    }
  }
  function save(p) {
    p.updatedAt = new Date().toISOString();
    fs.mkdirSync(dirOf(p.id), { recursive: true });
    fs.writeFileSync(fileOf(p.id), JSON.stringify(p, null, 2));
    return p;
  }
  // What the page gets: everything but the transcript text itself.
  function view(p) {
    const { srtText, ...rest } = p;
    const lines = srtText ? parseSrt(srtText).length : 0;
    return { ...rest, transcript: srtText ? { name: p.subtitlesName || "transcript.srt", lines } : null, base: `/chapter-files/${p.id}/`, videoOk: fs.existsSync(p.videoPath) };
  }

  return {
    root,
    list() {
      return fs
        .readdirSync(root)
        .filter((d) => fs.existsSync(fileOf(d)))
        .map((d) => {
          const p = load(d);
          return { id: p.id, title: p.title, duration: p.duration, count: p.chapters.length, updatedAt: p.updatedAt };
        })
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    get: (id) => view(load(id)),
    load,
    async create(videoPath, name) {
      videoPath = videoPath && path.resolve(String(videoPath));
      if (!videoPath || !fs.existsSync(videoPath)) throw new Error("Load the video first.");
      const info = await probe(videoPath);
      const id = `${new Date().toISOString().slice(0, 10)}-${crypto.randomBytes(3).toString("hex")}`;
      const title = String(name || path.basename(videoPath)).replace(/^\d{10,}_/, "").replace(/\.[^.]+$/, "").replace(/[._]+/g, " ").trim();
      return view(save({ id, title, videoPath, duration: info.duration, width: info.width, height: info.height, srtText: null, subtitlesName: null, chapters: [], createdAt: new Date().toISOString() }));
    },
    setTranscript(id, name, srtText) {
      const p = load(id);
      if (parseSrt(srtText).length < 2) throw new Error("No subtitle lines with times were found.");
      p.srtText = srtText;
      p.subtitlesName = name;
      return view(save(p));
    },
    rename(id, title) {
      const p = load(id);
      p.title = String(title || "").trim().slice(0, 120) || p.title;
      return view(save(p));
    },
    async setChapters(id, list, { merge = false } = {}) {
      const p = load(id);
      p.chapters = tidy(list, p.duration, merge);
      await thumbnails(dirOf(id), p.videoPath, p.chapters, p.duration);
      return view(save(p));
    },
    remove(id) {
      fs.rmSync(dirOf(id), { recursive: true, force: true });
    },
  };
}

// Sorted, inside the video, first at 0:00, titled. With merge (AI output), chapters under
// 10 s are folded into the one before, so YouTube accepts the list.
function tidy(list, total, merge) {
  let out = (Array.isArray(list) ? list : [])
    .map((c) => ({ start: Math.max(0, Math.min(Math.max(0, total - 1), Number(c.start) || 0)), title: String(c.title || "").replace(/\s+/g, " ").trim().slice(0, 100) || "Chapter" }))
    .sort((a, b) => a.start - b.start);
  if (!out.length) throw new Error("Keep at least one chapter.");
  out[0].start = 0;
  if (merge) {
    const kept = [out[0]];
    for (let i = 1; i < out.length; i++) {
      const end = out[i + 1]?.start ?? total;
      if (out[i].start - kept[kept.length - 1].start < MIN_LEN || end - out[i].start < MIN_LEN) continue;
      kept.push(out[i]);
    }
    out = kept;
  }
  return out;
}

// One small frame per chapter, a moment in (the very first frame is often a cut or black).
// Named by start time, so after an edit only chapters whose time changed get a new frame.
async function thumbnails(dir, video, chapters, total) {
  const tdir = path.join(dir, "thumbs");
  await fsp.mkdir(tdir, { recursive: true });
  const keep = new Set();
  for (let i = 0; i < chapters.length; i++) {
    const name = `t${Math.round(chapters[i].start * 10)}.jpg`;
    keep.add(name);
    chapters[i].thumb = `thumbs/${name}`;
    if (fs.existsSync(path.join(tdir, name))) continue;
    const end = chapters[i + 1]?.start ?? total;
    const at = chapters[i].start + Math.min(3, Math.max(0, (end - chapters[i].start) * 0.3));
    await run("ffmpeg", ["-y", "-v", "error", "-ss", at.toFixed(2), "-i", video, "-frames:v", "1", "-vf", "scale=320:-2", "-q:v", "4", path.join(tdir, name)]);
  }
  for (const f of await fsp.readdir(tdir)) if (!keep.has(f)) await fsp.rm(path.join(tdir, f), { force: true });
}

// ---------- the AI splits the transcript into chapters ----------
const schema = {
  type: "object",
  additionalProperties: false,
  required: ["chapters"],
  properties: {
    chapters: {
      type: "array",
      items: { type: "object", additionalProperties: false, required: ["start", "title"], properties: { start: { type: "string" }, title: { type: "string" } } },
    },
  },
};

function buildPrompt(srtText, total, wanted) {
  const cues = parseSrt(srtText);
  const min = Math.max(3, Math.round(total / 240));
  const max = Math.max(min + 2, Math.min(30, Math.round(total / 90)));
  const count = wanted ? `exactly ${wanted}` : `between ${min} and ${max}`;
  return `You make YouTube chapters for a video from its timed transcript.

The video is ${ytTime(total)} long. Split it into ${count} chapters, one per topic or section, in order.
Rules:
- The first chapter starts at 00:00:00 (an intro, promo or opening).
- Start each chapter where its topic really begins in the transcript, using the time shown on that line. Never invent times; every start must be inside the video and later than the one before.
- Each chapter lasts at least 30 seconds. Don't split a topic into tiny pieces.
- The transcript may have speech-recognition mistakes: work out what is really being discussed, and spell names of people, companies and products correctly.

Titles are what viewers scan to decide where to jump, so each one must say WHAT is actually said or shown in that part:
- Name the specific thing: the product, company, person, idea, number or question. A viewer should know what they'll learn before clicking.
- 3 to 8 words. Title Case. Use "Who/What: specifics" when it helps, e.g. "FinBox: AI Credit Scores for Small Lenders".
- Never use a bare generic label. Words like Pitch, Q&A, Intro, Remarks, Discussion, Overview, Conclusion, Part 2 are only allowed together with the specific subject: "Q&A: How FinBox Prices Its Risk Model", not "FinBox Q&A".
- Every title is different and adds something; don't repeat the video's own title.
- Write them in the main language of the video. No numbering, emojis, quotes, hashtags, clickbait or timestamps.

Bad → good (made-up examples that show the style only; your titles must use only what is said in this transcript, never invent details):
- "Opening Remarks" → "Why Singapore Runs the Hackcelerator"
- "Smile API Pitch" → "Smile API: One Login for Payroll Data"
- "Smile API Q&A" → "Judges Ask Smile API About Data Consent"
- "Thanks to Partners" → "Partner Thanks: MAS, GFTN and Sponsors"
- "Live Demo" → "Live Demo: Fraud Alert in 3 Seconds"

Reply with JSON only: {"chapters":[{"start":"HH:MM:SS","title":"..."}]}

<transcript>
${compactSrt(cues)}
</transcript>`;
}

function parseReply(text) {
  let body = String(text || "").trim();
  const fence = body.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) body = fence[1];
  const a = body.indexOf("{");
  const b = body.lastIndexOf("}");
  if (a === -1 || b <= a) throw new Error("The AI's reply had no chapters in it. Try again.");
  const data = parseJsonText(body.slice(a, b + 1));
  const list = (data.chapters || []).map((c) => ({ start: tsToSeconds(c.start), title: c.title })).filter((c) => Number.isFinite(c.start));
  if (list.length < 2) throw new Error("The AI returned too few chapters. Try again.");
  return list;
}

export async function aiChapters({ srtText, duration, engine, ollamaModel, count }, update) {
  if (!srtText) throw new Error("Add a transcript first: a subtitles file, or make one with Whisper.");
  const prompt = buildPrompt(srtText, duration, Number(count) || 0);
  const log = (m) => update({ log: m });
  update({ step: "The AI is reading the transcript…", progress: 0.2 });
  let out;
  if (engine === "ollama" || engine === "chat") {
    if (!ollamaModel) throw new Error("Pick a local model in the AI settings.");
    out = await runOllama(ollamaModel, prompt, { schema, log, maxOutputTokens: 3000 });
  } else if (engine === "api") {
    const msg = await streamFinal({ max_tokens: 4000, output_config: { effort: "medium", format: { type: "json_schema", schema } }, messages: [{ role: "user", content: prompt }] });
    out = textOf(msg);
  } else {
    out = await runCli(engine, prompt, {
      web: false,
      log,
      schema,
      onTick: (s) => update({ step: `The AI is reading the transcript… ${s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`} (a long video usually takes 2–5 min)`, quiet: true }),
    });
  }
  return parseReply(out);
}
