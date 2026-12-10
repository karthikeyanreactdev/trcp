// Shorts v2: a vertical Short cut from a full video (a talk, pitch, panel or interview).
//
//   [intro cards] → [clips from the video] → [outro cards]
//
// - Cards: background (blurred video frame, colour or image), optional logo, title + text,
//   optional voice-over. Before and after the video.
// - Clips: framed on whoever is talking (faces, see scripts/faces.py) or the whole frame;
//   their own sound, or a voice-over with the clip sound ducked under it.
// - On top: big centred captions of what is said (like talk Shorts), and a BBC-style name
//   strap when a new person starts talking.
//
// Everything lives on disk in workspace/shorts/<id>/: project.json (video path, transcript,
// the edit), assets/ (uploaded images and logos) and renders/<time>/short.mp4.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { run, probe, duration, concatCopy, concatAudio } from "./ffmpeg.js";
import { compactSrt, parseSrt, secondsToTs, tsToSeconds } from "./srt.js";
import { synthesize, ownPaceVoice } from "./tts.js";
import { findFaces, findVoices } from "./render.js";
import { runOllama } from "./ollama.js";
import { runCli } from "./cli.js";
import { streamFinal, textOf } from "./script.js";
import { tidyLayer, CANVAS_CARDS } from "./card-templates.js";
import { assTime, assText, assColor, chunkWords, timeWords, emphasis, buildOverlay, resolveStyle, gradeFilter, bgFor, STYLES } from "./graphics.js";

const FONTS_DIR = "/System/Library/Fonts/Supplemental";
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const PY = path.join(ROOT, "tts-env", "bin", "python");

// Editorial cards are drawn as a still by scripts/card.py (Pillow).
function drawCard(input) {
  return new Promise((resolve, reject) => {
    const p = spawn(PY, [path.join(ROOT, "scripts", "card.py")], { stdio: ["pipe", "pipe", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`Drawing the card failed: ${err.trim().split("\n").pop()}`))));
    p.stdin.end(JSON.stringify(input));
  });
}
const SIZES = { 1080: [1080, 1920], 720: [720, 1280] };
// Frame shape: width / height. The resolution is the short side.
export const ASPECTS = { "9:16": 9 / 16, "4:5": 4 / 5, "1:1": 1, "16:9": 16 / 9 };
const even = (v) => Math.round(v / 2) * 2;
export function frameSize(look, short = Number(look.resolution) || 1080) {
  const r = ASPECTS[look.aspect] || ASPECTS["9:16"];
  return r < 1 ? [short, even(short / r)] : [even(short * r), short];
}
const ENCODE = [
  "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-r", "30", "-pix_fmt", "yuv420p",
  "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
];

const uid = () => crypto.randomBytes(4).toString("hex");

// ---------- the edit: defaults and clean-up ----------

export const DEFAULT_LOOK = {
  zoom: "auto", // follow-speaker zoom: "auto" (from face size), or 1 / 1.25 / 1.5 / 2
  framing: "speaker", // "speaker" (follow who talks), "full" (whole frame, blurred edges), "crop" (centre)
  captions: true, // big captions of what is said
  strap: true, // name strap when a new person talks
  strapSeconds: 4.5,
  voice: "en-IN-PrabhatNeural",
  voiceSpeed: 10,
  underVoice: 0.15, // clip sound level while a voice-over speaks
  resolution: 1080,
  aspect: "9:16", // 9:16 (Shorts, Reels), 4:5 (feed), 1:1 (square), 16:9 (YouTube, LinkedIn)
  accent: "#BB1919", // strap accent (BBC red)
  cardAccent: "#C8102E", // editorial card highlight colour
  // Broadcast graphics (server/graphics.js): the style package and what goes in it.
  style: "wire",
  brandColor: "", // replaces the style's main colour when set
  parts: {}, // switch parts of the style on/off: opener, closer, ticker, headline, statPop, bug
  eventLogo: "", // animated in the opener (and the corner bug)
  endLogo: "", // animated in the closer
  logoAnim: "auto", // auto (the style's) | wipe | pop | slide | rise | fade
  transition: "auto", // auto | cut | line | lines | slide | flash | dip
  openerTitle: "", // headline in the opener (default: the Short's title)
  dateline: "", // e.g. "SINGAPORE · 9 DEC 2026"
  event: "", // e.g. "Global Fintech Hackcelerator"
  label: "", // label on the headline strap / ticker (default: the style's)
  tickerText: "", // the ticker's items, separated by •
  endText: "Follow for more",
  endSub: "", // e.g. a website
  introCards: true, // use the cards before the clips (off keeps them but leaves them out)
  outroCards: true, // use the cards after the clips
  // Caption word highlight: the word being said lights up (none | color | pop).
  wordHighlight: "none",
  highlightColor: "#FFD400",
  // Caption background: the style's own | box (always) | none (outlined text), its colour and
  // opacity ("" / null = the style's), and where captions sit (0 = auto, else % from the top).
  captionBg: "style",
  captionBgColor: "",
  captionBgOpacity: null,
  captionPos: 0,
  // The closer's background colour ("" = the style's).
  closerBgColor: "",
  // Background music under the whole Short, quieter while someone talks.
  music: true,
  musicMood: "auto", // auto (the style's) | upbeat | news | corporate | calm | file
  musicFile: "", // your own track (assets/…), used when musicMood is "file"
  musicVolume: 0.35, // 0 … 1
};

function card(c = {}) {
  const bg = c.bg || {};
  // A card made in the canvas editor: its headline, text, logo and photo for the simple form.
  const L = Array.isArray(c.layers) ? c.layers : [];
  const role = (r, k) => L.find((l) => l.role === r && l[k])?.[k] || "";
  if (L.length) {
    c = {
      ...c,
      style: c.style || (String(c.template || "").startsWith("editorial") ? "editorial" : "dark"),
      title: c.title || role("title", "text"),
      text: c.text || role("text", "text"),
      kicker: c.kicker || role("kicker", "text"),
      photo: c.photo || role("photo", "src"),
      logo: c.logo || (role("logo", "src") ? { image: role("logo", "src"), pos: "top" } : null),
    };
  }
  return {
    id: c.id || uid(),
    // "dark": text over a blurred video moment, colour or picture. "editorial": paper card with
    // brand line, tag chips, serif headline (*starred* words highlighted) and a photo.
    style: c.style === "editorial" ? "editorial" : "dark",
    kicker: String(c.kicker || "").slice(0, 60),
    tags: (Array.isArray(c.tags) ? c.tags : String(c.tags || "").split(","))
      .map((t) => String(t).trim())
      .filter(Boolean)
      .slice(0, 3),
    photo: c.photo || "",
    seconds:
      bg.type === "video"
        ? Math.max(1, Math.min(15, (Number(bg.to) || 0) - (Number(bg.at) || 0) || Number(c.seconds) || 4))
        : Math.max(1, Math.min(15, Number(c.seconds) || 3)),
    bg: {
      // frame: a blurred moment of the video; video: a part of the video plays behind the card
      type: ["frame", "video", "color", "image"].includes(bg.type) ? bg.type : "frame",
      to: bg.type === "video" ? Math.max((Number(bg.at) || 0) + 1, Math.min((Number(bg.at) || 0) + 15, Number(bg.to) || (Number(bg.at) || 0) + 4)) : Number(bg.to) || 0,
      fit: bg.fit === "whole" ? "whole" : "fill", // fill the frame, or the whole picture with blurred edges
      sound: bg.sound === true, // play the clip's own sound under the card
      color: /^#[0-9a-f]{6}$/i.test(bg.color || "") ? bg.color : "#111111",
      image: bg.image || "",
      at: Math.max(0, Number(bg.at) || 0),
      dim: Math.max(0, Math.min(0.9, Number.isFinite(Number(bg.dim)) && bg.dim !== null && bg.dim !== "" ? Number(bg.dim) : 0.22)),
      blur: bg.blur !== false,
    },
    // Canvas cards: layers of text, pictures and shapes (see card-templates.js). A card with
    // layers is drawn from them; older cards without layers use the fields below.
    layers: Array.isArray(c.layers) ? c.layers.slice(0, 30).map(tidyLayer) : [],
    template: String(c.template || "").slice(0, 40),
    logo: c.logo?.image ? { image: c.logo.image, pos: ["top", "center", "bottom"].includes(c.logo.pos) ? c.logo.pos : "top", size: Math.max(0.15, Math.min(0.9, Number(c.logo.size) || 0.45)) } : null,
    title: String(c.title || "").slice(0, 120),
    text: String(c.text || "").slice(0, 300),
    voiceText: String(c.voiceText || "").slice(0, 1000),
  };
}

function segment(s = {}, total = Infinity) {
  const start = Math.max(0, Math.min(total, Number(s.start) || 0));
  const end = Math.max(start + 0.5, Math.min(total, Number(s.end) || start + 5));
  return {
    id: s.id || uid(),
    start,
    end,
    audio: s.audio === "voice" ? "voice" : "clip",
    voiceText: String(s.voiceText || "").slice(0, 2000),
    speaker: String(s.speaker || "").replace(/\s+/g, " ").trim().slice(0, 120),
    note: String(s.note || "").slice(0, 300),
    // captions corrected in the clip editor, one line per transcript line ("" = the transcript)
    captionText: String(s.captionText || "").replace(/\r/g, "").slice(0, 6000),
  };
}

export function tidyShort(short = {}, total = Infinity) {
  const look = { ...DEFAULT_LOOK, ...(short.look || {}) };
  look.underVoice = Math.max(0, Math.min(1, Number(look.underVoice)));
  look.voiceSpeed = Math.max(-20, Math.min(60, Number(look.voiceSpeed) || 0));
  look.strapSeconds = Math.max(2, Math.min(10, Number(look.strapSeconds) || 4.5));
  look.resolution = SIZES[look.resolution] ? Number(look.resolution) : 1080;
  if (!ASPECTS[look.aspect]) look.aspect = "9:16";
  look.music = look.music !== false;
  look.introCards = look.introCards !== false;
  look.outroCards = look.outroCards !== false;
  if (!["none", "color", "pop"].includes(look.wordHighlight)) look.wordHighlight = "none";
  if (!/^#[0-9a-f]{6}$/i.test(look.highlightColor || "")) look.highlightColor = "#FFD400";
  if (!["style", "box", "none"].includes(look.captionBg)) look.captionBg = "style";
  if (!/^#[0-9a-f]{6}$/i.test(look.captionBgColor || "")) look.captionBgColor = "";
  look.captionBgOpacity = look.captionBgOpacity === null || look.captionBgOpacity === undefined || look.captionBgOpacity === "" || !Number.isFinite(Number(look.captionBgOpacity)) ? null : Math.max(0, Math.min(100, Math.round(Number(look.captionBgOpacity))));
  look.captionPos = Math.max(0, Math.min(90, Math.round(Number(look.captionPos) || 0)));
  if (look.captionPos && look.captionPos < 10) look.captionPos = 10;
  if (!/^#[0-9a-f]{6}$/i.test(look.closerBgColor || "")) look.closerBgColor = "";
  if (!["auto", "upbeat", "news", "corporate", "calm", "file"].includes(look.musicMood)) look.musicMood = "auto";
  look.musicFile = String(look.musicFile || "").replace(/\.\.+/g, "").slice(0, 200);
  look.musicVolume = Math.max(0, Math.min(1, Number.isFinite(Number(look.musicVolume)) ? Number(look.musicVolume) : 0.35));
  if (!["speaker", "full", "crop", "split"].includes(look.framing)) look.framing = "speaker";
  if (!STYLES.some((x) => x.id === look.style)) look.style = "wire";
  if (!/^#[0-9a-f]{6}$/i.test(look.brandColor || "")) look.brandColor = "";
  look.parts = Object.fromEntries(Object.entries(look.parts || {}).filter(([k, v]) => ["opener", "closer", "ticker", "headline", "statPop"].includes(k) ? typeof v === "boolean" : k === "bug" && ["dateline", "live", "logo", "none"].includes(v)));
  for (const k of ["eventLogo", "endLogo"]) look[k] = String(look[k] || "").replace(/\.\.+/g, "").slice(0, 200);
  for (const [k, n] of [["openerTitle", 120], ["dateline", 60], ["event", 80], ["label", 30], ["tickerText", 400], ["endText", 80], ["endSub", 80]]) look[k] = String(look[k] ?? "").slice(0, n);
  if (!["auto", "wipe", "pop", "slide", "rise", "fade"].includes(look.logoAnim)) look.logoAnim = "auto";
  if (!["auto", "cut", "line", "lines", "slide", "flash", "dip"].includes(look.transition)) look.transition = "auto";
  if (look.zoom !== "auto") look.zoom = Math.max(1, Math.min(2.5, Number(look.zoom) || 1));
  return {
    title: String(short.title || "").slice(0, 120),
    intro: (short.intro || []).slice(0, 6).map(card),
    segments: (short.segments || []).slice(0, 20).map((s) => segment(s, total)),
    outro: (short.outro || []).slice(0, 6).map(card),
    look,
  };
}

// ---------- projects on disk ----------

export function createShortsStore(root) {
  fs.mkdirSync(root, { recursive: true });
  const dirOf = (id) => path.join(root, path.basename(String(id)));
  const fileOf = (id) => path.join(dirOf(id), "project.json");

  function load(id) {
    try {
      return JSON.parse(fs.readFileSync(fileOf(id), "utf8"));
    } catch {
      const e = new Error("That Shorts project is gone.");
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
  function view(p) {
    const { srtText, ...rest } = p;
    const lines = srtText ? parseSrt(srtText).length : 0;
    return {
      ...rest,
      short: tidyShort(rest.short, rest.duration),
      transcript: srtText ? { name: p.subtitlesName || "transcript.srt", lines } : null,
      base: `/shorts-files/${p.id}/`,
      videoOk: fs.existsSync(p.videoPath),
    };
  }

  return {
    root,
    dirOf,
    // the transcript lines as [start, end, text], for showing what is said in each clip
    cues(id) {
      const p = load(id);
      return p.srtText ? parseSrt(p.srtText).map((c) => [Math.round(c.start * 100) / 100, Math.round(c.end * 100) / 100, c.text]) : [];
    },
    list() {
      return fs
        .readdirSync(root)
        .filter((d) => fs.existsSync(fileOf(d)))
        .map((d) => {
          const p = load(d);
          return { id: p.id, title: p.title, duration: p.duration, clips: p.short?.segments?.length || 0, renders: p.renders?.length || 0, updatedAt: p.updatedAt };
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
      return view(
        save({
          id, title, videoPath, duration: info.duration, width: info.width, height: info.height,
          srtText: null, subtitlesName: null, short: tidyShort({}, info.duration), renders: [], createdAt: new Date().toISOString(),
        })
      );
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
    setShort(id, short) {
      const p = load(id);
      const { topics, ...rest } = short || {};
      if (Array.isArray(topics)) p.topics = topics;
      p.short = tidyShort(rest, p.duration);
      return view(save(p));
    },
    setTopics(id, topics) {
      const p = load(id);
      p.topics = topics;
      return view(save(p));
    },
    // Images and logos are saved into the project folder; the edit refers to them by name.
    async addAsset(id, name, dataUrl) {
      load(id);
      const AUDIO = { mpeg: "mp3", mp3: "mp3", mp4: "m4a", "x-m4a": "m4a", m4a: "m4a", aac: "aac", wav: "wav", "x-wav": "wav", wave: "wav", ogg: "ogg" };
      const m = /^data:(image\/(png|jpe?g|webp|gif)|audio\/([\w.-]+));base64,(.+)$/i.exec(String(dataUrl || ""));
      if (!m || (m[3] && !AUDIO[m[3].toLowerCase()])) throw new Error("Pick a PNG, JPG, WEBP or GIF image, or an MP3, M4A, WAV or OGG music file.");
      const ext = m[3] ? AUDIO[m[3].toLowerCase()] : m[2].toLowerCase().replace("jpeg", "jpg");
      m[3] = m[4];
      const base = String(name || "image").replace(/\.[^.]+$/, "").replace(/[^a-z0-9_-]+/gi, "-").slice(0, 40) || "image";
      const file = `assets/${base}-${uid()}.${ext}`;
      await fsp.mkdir(path.join(dirOf(id), "assets"), { recursive: true });
      await fsp.writeFile(path.join(dirOf(id), file), Buffer.from(m[3], "base64"));
      return { path: file };
    },
    addRender(id, r) {
      const p = load(id);
      p.renders = [r, ...(p.renders || [])].slice(0, 20);
      return view(save(p));
    },
    removeRender(id, rid) {
      const p = load(id);
      p.renders = (p.renders || []).filter((r) => r.id !== rid);
      fs.rmSync(path.join(dirOf(id), "renders", path.basename(rid)), { recursive: true, force: true });
      return view(save(p));
    },
    remove(id) {
      fs.rmSync(dirOf(id), { recursive: true, force: true });
    },
  };
}

// ---------- AI: pick the best moments ----------

// One topic of the video: what is talked about from start to end.
const TOPIC_ITEM = {
  type: "object",
  additionalProperties: false,
  required: ["title", "category", "start", "end", "about"],
  properties: { title: { type: "string" }, category: { type: "string" }, start: { type: "string" }, end: { type: "string" }, about: { type: "string" } },
};
const TOPIC_RULES = (n) => `- "topics": the ${n} main topics the video covers, in the order they come up, together covering the whole talk (skip only greetings and housekeeping). Each: "title" (2-6 words, specific, e.g. "Why credit and fraud are one risk", not "Introduction"), "start" and "end" (HH:MM:SS, from the transcript), "about" (one line, under 120 characters, on what is said), "category" (the subject area, 1-2 words, e.g. "Payments", "Technology", "Fraud & risk", "Lending", "Regulation", "Customers", "Business", "Funding"; reuse the same category name for topics in the same area, so they group; 2 to 6 different categories in all).`;
function tidyTopics(list, total) {
  return (Array.isArray(list) ? list : [])
    .map((t) => {
      const start = tsToSeconds(t.start);
      const end = tsToSeconds(t.end);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
      return { id: uid(), title: String(t.title || "").trim().slice(0, 80), category: String(t.category || "").replace(/\s+/g, " ").trim().slice(0, 30), about: String(t.about || "").trim().slice(0, 200), start: Math.max(0, start), end: Math.min(total || Infinity, end) };
    })
    .filter((t) => t && t.title)
    .slice(0, 16);
}

// The topics a video covers, so the editor can pick one (or several) to cut a Short from.
export async function findTopics(p, { engine, ollamaModel }, update) {
  const cues = p.srtText ? parseSrt(p.srtText) : [];
  if (!cues.length) throw new Error("Add the transcript first (step 1).");
  const mins = (cues[cues.length - 1].end || 0) / 60;
  const n = mins < 8 ? "3 to 5" : mins < 25 ? "4 to 8" : "6 to 12";
  const prompt = `List the topics this video covers, from its timed transcript.

Video: ${p.title}

Rules:
${TOPIC_RULES(n)}
- Use the transcript times. Topics must not overlap and must follow the talk's order.
- Write in the video's language. Correct obvious transcription mistakes in names.

<transcript>
${compactSrt(cues)}
</transcript>

Reply with ONLY one JSON object: {"topics": [{"title": "...", "category": "...", "start": "HH:MM:SS", "end": "HH:MM:SS", "about": "..."}]}`;
  update({ step: "The AI is listing the topics in the video… (it reads the whole talk: often 1–4 min)", progress: 0.15 });
  const d = parseJson(await askAI({ engine, ollamaModel }, prompt, { type: "object", additionalProperties: false, required: ["topics"], properties: { topics: { type: "array", items: TOPIC_ITEM } } }, (m) => update({ log: m })));
  const topics = tidyTopics(d.topics, p.duration);
  if (!topics.length) throw new Error("The AI didn't list any topics. Try again or try another AI.");
  update({ log: `Found ${topics.length} topics.` });
  return topics;
}

const draftSchema = {
  type: "object",
  additionalProperties: false,
  required: ["title", "segments", "intro", "outro"],
  properties: {
    title: { type: "string" },
    segments: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["start", "end", "speaker", "why"],
        properties: { start: { type: "string" }, end: { type: "string" }, speaker: { type: "string" }, why: { type: "string" } },
      },
    },
    intro: { type: "object", additionalProperties: false, required: ["title", "text"], properties: { title: { type: "string" }, text: { type: "string" } } },
    outro: { type: "object", additionalProperties: false, required: ["title", "text"], properties: { title: { type: "string" }, text: { type: "string" } } },
    topics: { type: "array", items: TOPIC_ITEM },
  },
};
// The words the broadcast graphics show (see graphics.js), as the AI fills them in.
const GFX_FIELDS = ["openerTitle", "dateline", "event", "label", "tickerText", "endText", "endSub"];
const graphicsSchema = {
  type: "object",
  additionalProperties: false,
  required: GFX_FIELDS,
  properties: Object.fromEntries(GFX_FIELDS.map((k) => [k, { type: "string" }])),
};
draftSchema.properties.graphics = graphicsSchema;
draftSchema.required.push("graphics");
const GFX_RULES = `- graphics.openerTitle: the headline in the animated opener, 3-8 words, a news-style hook (like a wire-service headline), in the video's language.
- graphics.dateline: "PLACE · D MON YYYY" in capitals (for example "SINGAPORE · 9 DEC 2026") from what is said or the video title. Leave out a part that is not known; never invent a place or date. "" if neither is known.
- graphics.event: the event, conference or show name (for example "Global Fintech Hackcelerator 2026"), or "".
- graphics.label: one or two words for the headline strap label, in capitals (for example "DEMO DAY", "FINTECH", "INTERVIEW", "KEYNOTE").
- graphics.tickerText: 3-5 short news-ticker items about the talk's key facts and numbers, separated by " • ", each under 60 characters.
- graphics.endText: a short closing call to action (for example "Follow for more pitches").
- graphics.endSub: a website, handle or event name from the transcript or title, or "".`;

// Fill in empty graphics fields of a look (or all of them with replace).
function withGraphics(look, g = {}, replace = false) {
  const out = { ...look };
  for (const k of GFX_FIELDS) {
    const v = String(g[k] || "").trim();
    if (v && (replace || !String(look[k] || "").trim() || (k === "endText" && look[k] === DEFAULT_LOOK.endText))) out[k] = v;
  }
  return out;
}

function parseJson(text) {
  const body = String(text || "").replace(/```(?:json)?/g, "");
  const a = body.indexOf("{");
  const b = body.lastIndexOf("}");
  if (a === -1 || b <= a) throw new Error("The AI's reply had no Short in it. Try again.");
  return JSON.parse(body.slice(a, b + 1).replace(/,\s*([}\]])/g, "$1"));
}

async function askAI({ engine, ollamaModel }, prompt, schema, log) {
  if (engine === "ollama" || engine === "chat") {
    if (!ollamaModel) throw new Error("Pick a local model in the AI settings.");
    return runOllama(ollamaModel, prompt, { schema, log, maxOutputTokens: 6000 });
  }
  if (engine === "api") {
    const msg = await streamFinal({
      max_tokens: 8000,
      output_config: { effort: "medium", format: { type: "json_schema", schema } },
      messages: [{ role: "user", content: prompt }],
    });
    if (msg.stop_reason === "refusal") throw new Error("Claude declined this request.");
    return textOf(msg);
  }
  return runCli(engine, prompt, { web: false, log, schema });
}

// The AI reads the timed transcript and picks the moments that make the strongest Short,
// names who is talking, and writes the intro and outro card text.
export { GFX_FIELDS };
// mode "summary": the key points, in order, as a highlight reel (of the whole video or the
// chosen topics); "insights": the boldest, freshest, most quotable statements (older projects
// may still say "moment": one strong idea, treated as insights).
export async function draftShort(p, { engine, ollamaModel, seconds = 45, focus = "", mode = "insights", topicIds = [] }, update) {
  const all = p.srtText ? parseSrt(p.srtText) : [];
  if (!all.length) throw new Error("Add the transcript first (step 1).");
  const target = Math.max(15, Math.min(300, Number(seconds) || 45));
  const summary = mode === "summary";
  // the chosen topics (none = the whole video); the AI only sees their part of the transcript
  const chosen = (p.topics || []).filter((t) => (topicIds || []).includes(t.id));
  const inTopics = (c) => chosen.some((t) => c.end > t.start - 3 && c.start < t.end + 3);
  const cues = chosen.length ? all.filter(inTopics) : all;
  if (!cues.length) throw new Error("No transcript lines in the chosen topics. Pick other topics or the whole video.");
  const scope = chosen.length
    ? `THE CHOSEN TOPIC${chosen.length > 1 ? "S" : ""}: ${chosen.map((t) => `"${t.title}" (${t.about})`).join("; ")}`
    : "THE WHOLE VIDEO";
  const task = summary
    ? `cut ONE Short of about ${target} seconds that SUMMARISES ${scope} through its best moments: a highlight reel someone can watch instead of that part of the talk. Cover its key points from beginning to end, each told by the speaker's own strongest line`
    : `cut ONE vertical Short (YouTube Shorts / Reels) of about ${target} seconds made of the BOLDEST, FRESHEST, MOST INSIGHTFUL STATEMENTS from ${scope}: lines that make people stop scrolling, such as a contrarian claim, a surprising number, a sharp lesson learned, a prediction, or a memorable one-liner. Each statement must make sense on its own`;
  const pick = summary
    ? `- Pick ${Math.max(3, Math.min(8, Math.round(target / 12)))} to ${Math.max(4, Math.min(12, Math.round(target / 6)))} moments (segments) spread across ${chosen.length ? "the chosen topic(s)" : "the WHOLE video, not just one part"}. Together they must last about ${target} seconds (within 15%). Each segment 4-25 seconds: the single best sentence or two for that point.
- Keep them in the order they appear in the video, so the summary follows the talk. Leave out repeats, filler, slides being read out and Q&A small talk.`
    : `- Pick ${Math.max(2, Math.min(5, Math.round(target / 20)))} to ${Math.max(3, Math.min(8, Math.round(target / 8)))} statements (segments). Together they must last about ${target} seconds (within 15%). Each segment 4-25 seconds: the whole statement, with just enough lead-in to understand it.
- Only genuinely bold or new insights: no generic advice, no obvious facts, no set-up without a payoff, no repeats of the same point. Put the strongest one first.`;
  const onScreen = await screenText(p, update);
  const prompt = `You are a short-form video editor. From the timed transcript of this video, ${task}.

Video: ${p.title}
${focus ? `The creator wants it to be about: ${focus}\n` : ""}${chosen.length ? `Only use moments from the chosen topic${chosen.length > 1 ? "s" : ""}; the transcript below is cut to ${chosen.length > 1 ? "them" : "it"}.\n` : ""}
Rules:
${pick}
- Start and end each segment on a full sentence: never cut a sentence in half. Use the transcript times (HH:MM:SS).
- The first segment must open with a hook: a bold claim, a surprising number, or a question. Skip greetings, thank-yous, "can you hear me", housekeeping and applause.
- Keep the segments in the order they appear in the video unless another order clearly tells the idea better.
- "speaker": who is talking in that segment, as "Full name, role, company" (for example "Priya Raman, Head of Risk, GXS Bank"), or "" if unknown.
${SPEAKER_RULES}
- "why": one short line on why this moment works${summary ? " (for a summary: which key point it covers)" : " (the insight, in a few words)"}.
- "title": the Short's title, under 70 characters, punchy, no hashtags.
- intro.title: a 3-7 word headline shown on the opening card (a hook, not a label). intro.text: one short line of context (event, speaker or topic), under 60 characters.
- outro.title: a short closing line or call to action (for example "Follow for more pitches"). outro.text: one short line (event name, date or website from the transcript), or "".
${GFX_RULES}
${chosen.length ? "" : `${TOPIC_RULES(all[all.length - 1].end / 60 < 8 ? "3 to 5" : all[all.length - 1].end / 60 < 25 ? "4 to 8" : "6 to 12")}\n`}- Write titles in the video's language. Correct obvious transcription mistakes in names when the right spelling is clear.

${onScreen}<transcript>
${compactSrt(cues)}
</transcript>

Reply with ONLY one JSON object: {"title": "...", "segments": [{"start": "HH:MM:SS", "end": "HH:MM:SS", "speaker": "...", "why": "..."}], "intro": {"title": "...", "text": "..."}, "outro": {"title": "...", "text": "..."}, "graphics": {"openerTitle": "...", "dateline": "...", "event": "...", "label": "...", "tickerText": "...", "endText": "...", "endSub": "..."}${chosen.length ? "" : `, "topics": [{"title": "...", "category": "...", "start": "HH:MM:SS", "end": "HH:MM:SS", "about": "..."}]`}}`;

  update({ step: "The AI is watching for the best moments…", progress: 0.15 });
  const t0 = Date.now();
  const timer = setInterval(() => {
    const s = Math.round((Date.now() - t0) / 1000);
    update({ step: `The AI is watching for the best moments… ${s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`} (${summary ? "summarising a whole talk reads all of it: often 3–8 min with Grok, Claude or Gemini CLI" : "a long video usually takes 1–5 min"}; it is still working)`, quiet: true });
  }, 1000);
  let out;
  try {
    out = await askAI({ engine, ollamaModel }, prompt, draftSchema, (m) => update({ log: m }));
  } finally {
    clearInterval(timer);
  }
  const d = parseJson(out);

  // Snap every segment to whole subtitle lines, so no sentence is cut off.
  const snap = (s, e) => {
    const inside = cues.filter((c) => c.end > s + 0.2 && c.start < e - 0.2);
    if (!inside.length) return [s, e];
    return [inside[0].start, inside[inside.length - 1].end];
  };
  const segments = (d.segments || [])
    .map((x) => {
      const s = tsToSeconds(x.start);
      const e = tsToSeconds(x.end);
      if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return null;
      const [a, b] = snap(s, e);
      return segment({ start: a, end: b + 0.15, speaker: x.speaker, note: x.why }, p.duration);
    })
    .filter(Boolean)
    // no two clips may repeat the same words: a clip that starts inside the one before it
    // (in the video) starts where that one ends, or is dropped if nothing is left of it
    .reduce((list, seg) => {
      const prev = list.find((x) => seg.start < x.end && seg.end > x.start);
      if (!prev) return [...list, seg];
      if (seg.start >= prev.start && seg.end > prev.end + 2) return [...list, { ...seg, start: prev.end }];
      return list;
    }, []);
  if (!segments.length) throw new Error("The AI didn't pick any usable moments. Try again or try another AI.");

  const total = segments.reduce((a, s) => a + s.end - s.start, 0);
  update({ log: `Picked ${segments.length} moment${segments.length > 1 ? "s" : ""}, ${Math.round(total)} s in all.` });
  // the topics come back with a whole-video pick; a pick inside topics keeps the list as it is
  const topics = chosen.length ? null : tidyTopics(d.topics, p.duration);
  if (topics?.length) update({ log: `The video covers ${topics.length} topics.` });
  const prev = tidyShort(p.short, p.duration);
  const fill = (c, t) => (c?.layers?.length ? { ...c, layers: c.layers.map((l) => (l.type === "text" && l.role === "title" && t.title ? { ...l, text: t.title } : l.type === "text" && l.role === "text" && t.text ? { ...l, text: t.text } : l)) } : c);
  if (CANVAS_CARDS && prev.intro[0]?.layers?.length) prev.intro[0] = fill(prev.intro[0], d.intro || {});
  if (CANVAS_CARDS && prev.outro[0]?.layers?.length) prev.outro[0] = fill(prev.outro[0], d.outro || {});
  return {
    topics: topics?.length ? topics : null,
    ...prev,
    title: String(d.title || "").trim(),
    segments,
    look: withGraphics(prev.look, d.graphics),
    // Fresh cards with the AI's text; keep any logo/image the user already set up.
    // New text goes on the first card (its title/text layers on a canvas card); the user's
    // other cards, logos and pictures stay.
    intro: [card({ ...(prev.intro[0] || { bg: { type: "frame", at: segments[0].start } }), title: d.intro?.title, text: d.intro?.text }), ...prev.intro.slice(1)],
    outro: [card({ ...(prev.outro[0] || { bg: { type: "color", color: "#111111" } }), title: d.outro?.title, text: d.outro?.text }), ...prev.outro.slice(1)],
  };
}

// Ask the AI only for the graphics words (opener headline, dateline, event, label, ticker,
// closer), from the start and end of the talk (where events and places get named) and the
// clips in the Short. Quick next to a full draft.
export async function fillGraphics(p, { engine, ollamaModel, replace = false }, update) {
  const cues = p.srtText ? parseSrt(p.srtText) : [];
  if (!cues.length) throw new Error("Add the transcript first (step 1).");
  const short = tidyShort(p.short, p.duration);
  const end = cues[cues.length - 1].end;
  const near = (c) => c.start < 360 || c.end > end - 180 || short.segments.some((s) => c.end > s.start - 20 && c.start < s.end + 20);
  const prompt = `You write the on-screen words for a news-style vertical Short cut from a talk.

Video: ${p.title}
Short's title: ${short.title || "(none yet)"}
Card text already written: ${[...short.intro, ...short.outro].map((c) => [c.title, c.text].filter(Boolean).join(" / ")).filter(Boolean).join(" | ") || "(none)"}
Speakers: ${[...new Set(short.segments.map((s) => s.speaker).filter(Boolean))].join("; ") || "(unknown)"}

Rules:
${GFX_RULES}

<transcript excerpts>
${compactSrt(cues.filter(near))}
</transcript excerpts>

Reply with ONLY one JSON object: {"openerTitle": "...", "dateline": "...", "event": "...", "label": "...", "tickerText": "...", "endText": "...", "endSub": "..."}`;
  update({ step: "The AI is writing the graphics text…", progress: 0.2 });
  const d = parseJson(await askAI({ engine, ollamaModel }, prompt, graphicsSchema, (m) => update({ log: m })));
  const filled = GFX_FIELDS.filter((k) => String(d[k] || "").trim());
  update({ log: `Filled ${filled.length} of ${GFX_FIELDS.length} fields.` });
  return { ...short, look: withGraphics(short.look, d, replace) };
}

// ---------- the clip editor (like Edit scenes): the AI helps with the clips' text ----------

const clipCues = (cues, s) => cues.filter((c) => c.end > s.start && c.start < s.end);
const hms = (t) => secondsToTs(t);
const SAYS = (cues, s) => clipCues(cues, s).map((c) => c.text).join(" ");

// How to tell who is speaking from a transcript (it has no speaker labels).
const SPEAKER_RULES = `- Who is speaking: work it out from the transcript (the main source) and, when there is any, the text shown on screen.
  - A host's hand-over NAMES THE NEXT speaker when it comes before their answer ("David, let me start with you", "over to you, Priya", "Priya, what do you think?").
  - "Thank you, X" / "Thanks, X" right after an answer CLOSES X's turn: X is the person who was speaking BEFORE it, not the next one.
  - Self-introductions ("I'm Priya from GXS") and references to earlier answers ("building on what Shailesh said": the person saying it is NOT Shailesh) also tell you.
  - Use the full name and role/company when the transcript or the on-screen text gives them (for example "Shailesh Baidwan, Group President, Maya Group"). Name cards on slides list a name with the role under it.
  - Never invent a name or role. Correct obvious transcription mistakes in names using the on-screen spelling.`;

// The text shown on screen (slides, name captions), read once per video and kept: it gives full
// names and roles that talks rarely say out loud. Empty when the video shows none.
const SCREEN_DIR = path.join(ROOT, "workspace", "screen-text");
async function screenText(p, update = () => {}) {
  if (!p.videoPath || !fs.existsSync(p.videoPath)) return "";
  const st = fs.statSync(p.videoPath);
  const key = crypto.createHash("sha1").update(`${p.videoPath}|${st.size}|${st.mtimeMs}`).digest("hex").slice(0, 16);
  const file = path.join(SCREEN_DIR, `${key}.json`);
  let blocks = null;
  try {
    blocks = JSON.parse(fs.readFileSync(file, "utf8")).blocks;
  } catch {}
  if (!blocks) {
    update({ step: "Reading names and titles shown on screen… (once per video, about a minute)" });
    blocks = await new Promise((resolve) => {
      const pr = spawn(PY, [path.join(ROOT, "scripts", "screentext.py")], { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      pr.stdout.on("data", (d) => (out += d));
      pr.on("error", () => resolve(null));
      pr.on("close", () => {
        try {
          resolve(JSON.parse(out).blocks || []);
        } catch {
          resolve(null);
        }
      });
      pr.stdin.end(JSON.stringify({ video: p.videoPath, duration: p.duration || 0 }));
    });
    if (!blocks) return ""; // reading failed: carry on with the transcript alone
    fs.mkdirSync(SCREEN_DIR, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ video: p.videoPath, blocks }));
  }
  // the pieces that look like people (a name with a role/company), the most often seen first
  const useful = blocks
    .filter((b) => b.text.split(",").length >= 2 || /\b(CEO|CTO|CFO|COO|founder|president|director|head|manager|officer|advisor|adviser|governor|minister|partner|chair|professor|lead|vice|senior|chief|moderator|host)\b/i.test(b.text))
    .sort((a, b) => b.n - a.n)
    .slice(0, 50);
  if (!useful.length) return "";
  const text = useful.map((b) => `[${hms(b.t)}] ${b.text}`).join("\n").slice(0, 3500);
  update({ log: `Read ${useful.length} name/title captions on screen.` });
  return `<on-screen text>\nRead from the video's slides and captions by OCR (expect spelling mistakes and pieces of other text mixed in; a line may belong to a slide shown for a while):\n${text}\n</on-screen text>\n`;
}

// One clip's text, rewritten: its captions (fixing what transcription misheard) or its
// voice-over narration. Returns the proposal; the editor decides whether to use it.
export async function rewriteClipText(p, { engine, ollamaModel, short: raw, index, kind, instruction = "" }) {
  const cues = p.srtText ? parseSrt(p.srtText) : [];
  const short = tidyShort(raw || p.short, p.duration);
  const s = short.segments[index];
  if (!s) throw new Error("That clip is gone.");
  const lines = clipCues(cues, s).map((c) => c.text);
  const ask = instruction.trim() ? `What the editor wants: ${instruction.trim()}\n` : "";
  if (kind === "captions") {
    if (!lines.length) throw new Error("This clip has no transcript lines to fix.");
    const current = s.captionText ? s.captionText.split("\n") : lines;
    const prompt = `You correct the captions of one clip from a talk. They came from automatic transcription, so they can have misheard words, wrong names and missing punctuation.

Video: ${p.title}
Speaker: ${s.speaker || "unknown"}
${ask}
Rules:
- Fix only what was misheard or misspelled, and add punctuation and capitals. Never change the meaning, never add or drop what was said, never shorten or summarise.
- Spell people's, company and product names correctly when the right spelling is clear from the context.
- Keep exactly ${current.length} lines in the same order: line k of your reply replaces line k below (each is timed to the video).

Lines:
${current.map((l, k) => `${k + 1}. ${l}`).join("\n")}

Context (the transcript around the clip):
${compactSrt(cues.filter((c) => c.end > s.start - 60 && c.start < s.end + 30))}

Reply with ONLY one JSON object: {"lines": ["...", "..."]}`;
    const d = parseJson(await askAI({ engine, ollamaModel }, prompt, { type: "object", additionalProperties: false, required: ["lines"], properties: { lines: { type: "array", items: { type: "string" } } } }));
    const out = (d.lines || []).map((l) => String(l).replace(/^\s*\d+[.)]\s*/, "").trim());
    if (!out.length) throw new Error("The AI sent back no captions. Try again.");
    return { text: (out.length === current.length ? out : [out.join(" ")]).join("\n") };
  }
  const secs = s.end - s.start;
  const prev = short.segments[index - 1];
  const next = short.segments[index + 1];
  const nearText = (x) => (!x ? "(none: this is the " + (x === prev ? "first" : "last") + " clip)" : x.audio === "voice" && x.voiceText ? `narration: ${x.voiceText}` : `the speaker says: ${SAYS(cues, x).slice(0, 400)}`);
  const prompt = `You write the voice-over narration for one clip of a vertical Short cut from a talk. The narrator speaks over the clip while the speaker's own sound goes quiet underneath.

Video: ${p.title}
Short's title: ${short.title || "(none yet)"}
This clip: ${hms(s.start)}-${hms(s.end)}, ${Math.round(secs)} seconds, speaker: ${s.speaker || "unknown"}
The clip before: ${prev ? nearText(prev) : "(none: this is the first clip)"}
The clip after: ${next ? nearText(next) : "(none: this is the last clip)"}
Current narration: ${s.voiceText || "(empty: write it)"}
${ask}
Rules:
- About ${Math.max(6, Math.round(secs * 2.4))} words, so it fits the clip.
- Tell what this moment is about in third person: clear, warm and conversational, easy for a text-to-speech voice to read. Link naturally from the clip before.
- Never copy the speaker's lines word for word, no quotation marks, no emojis, no stage directions.
- Do not invent facts, names or numbers. Write in the video's language.

What is said in the clip:
${SAYS(cues, s) || "(no transcript here)"}

Reply with ONLY one JSON object: {"text": "..."}`;
  const d = parseJson(await askAI({ engine, ollamaModel }, prompt, { type: "object", additionalProperties: false, required: ["text"], properties: { text: { type: "string" } } }));
  const text = String(d.text || "").trim();
  if (!text) throw new Error("The AI sent back no narration. Try again.");
  return { text };
}

// Name who is talking in every clip, from introductions in the transcript.
export async function findClipSpeakers(p, { engine, ollamaModel }, update) {
  const cues = p.srtText ? parseSrt(p.srtText) : [];
  if (!cues.length) throw new Error("Add the transcript first (step 1).");
  const short = tidyShort(p.short, p.duration);
  if (!short.segments.length) throw new Error("Add some clips first.");
  const onScreen = await screenText(p, update);
  const prompt = `Name who is talking in each clip of this talk, panel or interview.

Video: ${p.title}

Clips:
${short.segments.map((s, k) => `Clip ${k + 1} (${hms(s.start)}-${hms(s.end)}): ${SAYS(cues, s).slice(0, 500)}`).join("\n")}

Rules:
- One entry per clip, in order (${short.segments.length} in all): "Full name, role, company" (for example "Priya Raman, Head of Risk, GXS Bank"), as much of it as is known.
- Look at what is said just BEFORE and just AFTER each clip in the full transcript: the hand-over before it and the "thank you" after it.
${SPEAKER_RULES}
- "" when it is not clear.

${onScreen}<transcript>
${compactSrt(cues)}
</transcript>

Reply with ONLY one JSON object: {"speakers": ["...", "..."]}`;
  update({ step: "The AI is finding who speaks in each clip…", progress: 0.2 });
  const d = parseJson(await askAI({ engine, ollamaModel }, prompt, { type: "object", additionalProperties: false, required: ["speakers"], properties: { speakers: { type: "array", items: { type: "string" } } } }, (m) => update({ log: m })));
  let n = 0;
  const segments = short.segments.map((s, k) => {
    const name = String(d.speakers?.[k] || "").replace(/\s+/g, " ").trim().slice(0, 120);
    if (!name || name === s.speaker) return s;
    n += 1;
    return { ...s, speaker: name };
  });
  update({ log: `Named the speaker in ${n} clip${n === 1 ? "" : "s"}.` });
  return { ...short, segments };
}

// Rewrite every voice-over narration so the Short flows as one story.
export async function polishClips(p, { engine, ollamaModel }, update) {
  const cues = p.srtText ? parseSrt(p.srtText) : [];
  const short = tidyShort(p.short, p.duration);
  const voiced = short.segments.map((s, k) => [s, k]).filter(([s]) => s.audio === "voice");
  if (!voiced.length) throw new Error("No clip uses a voice-over yet: switch a clip to Voice-over to narrate it.");
  const prompt = `You polish the voice-over narration of a vertical Short cut from a talk, so it flows as one story.

Video: ${p.title}
Short's title: ${short.title || "(none yet)"}

The clips in order:
${short.segments.map((s, k) => `Clip ${k + 1} (${Math.round(s.end - s.start)} s, ${s.audio === "voice" ? `VOICE-OVER, about ${Math.max(6, Math.round((s.end - s.start) * 2.4))} words: ${s.voiceText || "(empty: write it)"}` : `the speaker is heard: ${SAYS(cues, s).slice(0, 400)}`})`).join("\n")}

Rules:
- Rewrite only the VOICE-OVER clips (${voiced.length} in all), in order. Smooth links from clip to clip, no repeats, the same facts, each about the length shown.
- Third person, clear and conversational, easy for a text-to-speech voice to read. No quotation marks, emojis or stage directions. Do not invent facts, names or numbers. Write in the video's language.

Reply with ONLY one JSON object: {"narrations": ["...", "..."]}`;
  update({ step: "The AI is polishing the narration…", progress: 0.2 });
  const d = parseJson(await askAI({ engine, ollamaModel }, prompt, { type: "object", additionalProperties: false, required: ["narrations"], properties: { narrations: { type: "array", items: { type: "string" } } } }, (m) => update({ log: m })));
  const out = (d.narrations || []).map((x) => String(x || "").trim());
  const segments = [...short.segments];
  voiced.forEach(([s, k], j) => {
    if (out[j]) segments[k] = { ...s, voiceText: out[j].slice(0, 2000) };
  });
  update({ log: `Polished ${Math.min(out.length, voiced.length)} narration${voiced.length === 1 ? "" : "s"}.` });
  return { ...short, segments };
}

// Find one moment in the talk that matches a description and add it as a clip at index.
export async function findMoment(p, { engine, ollamaModel, what = "", index = 0 }, update) {
  const cues = p.srtText ? parseSrt(p.srtText) : [];
  if (!cues.length) throw new Error("Add the transcript first (step 1).");
  if (!String(what).trim()) throw new Error("Say what the clip should be about.");
  const short = tidyShort(p.short, p.duration);
  const onScreen = await screenText(p, update);
  const prompt = `From the timed transcript of this video, find the ONE moment that best matches: "${String(what).trim()}".

Video: ${p.title}
Already in the Short (pick something else): ${short.segments.map((s) => `${hms(s.start)}-${hms(s.end)}`).join(", ") || "(nothing yet)"}

Rules:
- 4 to 40 seconds, starting and ending on full sentences. Use the transcript times (HH:MM:SS).
- "speaker": who is talking, as "Full name, role, company", or "" if unknown.
${SPEAKER_RULES}
- "why": one short line on what the moment says.

${onScreen}<transcript>
${compactSrt(cues)}
</transcript>

Reply with ONLY one JSON object: {"start": "HH:MM:SS", "end": "HH:MM:SS", "speaker": "...", "why": "..."}`;
  update({ step: "The AI is looking for that moment… (it reads the whole talk: often 1–5 min)", progress: 0.15 });
  const d = parseJson(await askAI({ engine, ollamaModel }, prompt, { type: "object", additionalProperties: false, required: ["start", "end", "speaker", "why"], properties: { start: { type: "string" }, end: { type: "string" }, speaker: { type: "string" }, why: { type: "string" } } }, (m) => update({ log: m })));
  let a = tsToSeconds(d.start);
  let b = tsToSeconds(d.end);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) throw new Error("The AI didn't find a usable moment. Try describing it differently.");
  const inside = cues.filter((c) => c.end > a + 0.2 && c.start < b - 0.2);
  if (inside.length) [a, b] = [inside[0].start, inside[inside.length - 1].end + 0.15];
  const seg = segment({ start: a, end: b, speaker: d.speaker, note: d.why }, p.duration);
  const segments = [...short.segments];
  segments.splice(Math.max(0, Math.min(segments.length, Number(index) || 0)), 0, seg);
  update({ log: `Added ${hms(seg.start)}-${hms(seg.end)}: ${seg.note}` });
  return { ...short, segments };
}

// ---------- captions and name straps (one .ass subtitle file over the whole Short) ----------

function srtFile(list) {
  list = [...list].sort((a, b) => a.start - b.start);
  for (let k = 0; k + 1 < list.length; k++) list[k] = { ...list[k], end: Math.min(list[k].end, list[k + 1].start) };
  return list
    .map((c, k) => `${k + 1}\n${secondsToTs(c.start, true).replace(".", ",")} --> ${secondsToTs(c.end, true).replace(".", ",")}\n${c.text}\n`)
    .join("\n");
}

// ---------- render ----------

// Video filter for a clip: follow the speaker, whole frame with blurred edges, or centre crop.
// How much to zoom in when following a speaker. "auto" makes the face about a sixth of the
// frame's width (a medium shot), capped at 2x so a small 1080p face doesn't get too soft.
export function speakerZoom(zoom, track, info, W, H) {
  if (zoom !== "auto") return Number(zoom) || 1;
  if (!track?.fw || !info?.width || !info?.height) return 1.4;
  const facePx = track.fw * info.width * (H / info.height); // face width with no zoom
  return Math.max(1, Math.min(2, (Math.min(W, H) / 6) / facePx));
}

function clipVideo(inLabel, outLabel, framing, W, H, track, z = 1) {
  const tail = `fps=30,setsar=1,format=yuv420p[${outLabel}]`;
  if (framing === "split" && W > H) {
    // landscape: the whole stage (or the slides) on the left, the speaker on the right
    const LW = even(W * 0.6);
    const RW = W - LW;
    const right =
      track && !track.wide
        ? clipVideo(`b_${outLabel}`, `r_${outLabel}`, "speaker", RW, H, track, z).replace(/,fps=30,setsar=1,format=yuv420p\[/, "[").replace(`[r_${outLabel}]`, `,setsar=1[r_${outLabel}]`)
        : `[b_${outLabel}]scale=${RW}:${H}:force_original_aspect_ratio=increase,crop=${RW}:${H},setsar=1[r_${outLabel}]`;
    return (
      `[${inLabel}]split[a_${outLabel}][b_${outLabel}];` +
      `[a_${outLabel}]scale=${LW}:${H}:force_original_aspect_ratio=increase,crop=${LW}:${H},setsar=1[l_${outLabel}];` +
      `${right};` +
      `[l_${outLabel}][r_${outLabel}]hstack,${tail}`
    );
  }
  if (framing === "split") {
    // the whole stage (or the slides) on top, the speaker below
    const TH = Math.round((H * 0.42) / 2) * 2;
    const BH = H - TH;
    const bottom =
      track && !track.wide
        ? clipVideo(`b_${outLabel}`, `bot_${outLabel}`, "speaker", W, BH, track, z).replace(/,fps=30,setsar=1,format=yuv420p\[/, "[").replace(`[bot_${outLabel}]`, `,setsar=1[bot_${outLabel}]`)
        : Number.isFinite(track?.y)
          ? // nobody to follow: the row of people (not the slides above them), over a blurred copy
            `[b_${outLabel}]split[bb_${outLabel}][bf_${outLabel}];` +
            `[bb_${outLabel}]scale=${W}:${BH}:force_original_aspect_ratio=increase,crop=${W}:${BH},boxblur=20:2[bg_${outLabel}];` +
            `[bf_${outLabel}]crop=iw:ih*0.42:0:ih*${Math.max(0, Math.min(0.58, (track?.y ?? 0.7) - 0.2)).toFixed(3)},scale=${even(W * 1.25)}:-2,crop=${W}:ih[fg_${outLabel}];` +
            `[bg_${outLabel}][fg_${outLabel}]overlay=0:(H-h)/2,setsar=1[bot_${outLabel}]`
          : `[b_${outLabel}]scale=${W}:${BH}:force_original_aspect_ratio=increase,crop=${W}:${BH},setsar=1[bot_${outLabel}]`;
    return (
      `[${inLabel}]split[a_${outLabel}][b_${outLabel}];` +
      `[a_${outLabel}]scale=${W}:${TH}:force_original_aspect_ratio=increase,crop=${W}:${TH},setsar=1[top_${outLabel}];` +
      `${bottom};` +
      `[top_${outLabel}][bot_${outLabel}]vstack,${tail}`
    );
  }
  if (framing === "speaker" && track && !track.wide) {
    const SH = Math.round((H * z) / 2) * 2; // zoomed height
    // keep the face about a third of the way down, clear of the captions lower down
    const cy = Number.isFinite(track.y) ? track.y : 0.4;
    const y = Math.round(Math.max(0, Math.min(SH - H, cy * SH - H * 0.3)));
    const pts = [];
    track.t.forEach((t, k) => {
      const x = track.x[k];
      if (k === 0 || k === track.t.length - 1 || x !== track.x[k - 1] || x !== track.x[k + 1]) pts.push([t, x]);
    });
    const at = (k) => `(${pts[k][1]}*iw-${W / 2})`;
    let e = at(pts.length - 1);
    for (let k = pts.length - 2; k >= 0; k--) {
      const [t0, x0] = pts[k];
      const [t1, x1] = pts[k + 1];
      const seg = x0 === x1 ? at(k) : `(${x0}+(${x1 - x0})*(t-${t0})/${Math.max(0.01, t1 - t0)})*iw-${W / 2}`;
      e = `if(lt(t,${t1}),${seg},${e})`;
    }
    return `[${inLabel}]scale=-2:${SH},crop=${W}:${H}:x='max(0,min(iw-${W},${e}))':y=${y},${tail}`;
  }
  if (framing === "crop") return `[${inLabel}]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},${tail}`;
  // whole frame: sharp video in the middle, a blurred, darker copy filling the rest
  const w4 = Math.round(W / 4 / 2) * 2;
  const h4 = Math.round(H / 4 / 2) * 2;
  return (
    `[${inLabel}]split[b_${outLabel}][f_${outLabel}];` +
    `[b_${outLabel}]scale=${w4}:${h4}:force_original_aspect_ratio=increase,crop=${w4}:${h4},boxblur=10:2,eq=brightness=-0.08,scale=${W}:${H}[bb_${outLabel}];` +
    `[f_${outLabel}]scale=${W}:-2[ff_${outLabel}];` +
    `[bb_${outLabel}][ff_${outLabel}]overlay=(W-w)/2:(H-h)/2,${tail}`
  );
}

async function renderClipPiece({ video, info, it, W, H, look, track, out, framing, grade = "" }) {
  const s = it.seg;
  const dur = it.t1 - it.t0;
  const args = ["-y", "-v", "error", "-ss", s.start.toFixed(3), "-t", dur.toFixed(3), "-i", video];
  if (it.voiceWav) args.push("-i", it.voiceWav);
  const f = [clipVideo("0:v", "v", framing || look.framing, W, H, track, speakerZoom(look.zoom, track, info, framing === "split" && W > H ? W - even(W * 0.6) : W, framing === "split" && W <= H ? H - Math.round((H * 0.42) / 2) * 2 : H))];
  const fadeV = `[v]${grade ? `${grade},` : ""}fade=t=in:st=0:d=0.12,fade=t=out:st=${Math.max(0, dur - 0.12).toFixed(3)}:d=0.12[vo]`;
  f.push(fadeV);
  const clipA = info.hasAudio ? `[0:a]aresample=48000,aformat=channel_layouts=stereo` : `anullsrc=r=48000:cl=stereo`;
  if (it.voiceWav) {
    // Duck the clip sound under the voice-over, then let it come back up when the voice ends.
    const v = it.voiceDur + 0.1;
    const lo = look.underVoice;
    f.push(`${clipA},volume='if(lt(t,${v.toFixed(3)}),${lo},min(1,${lo}+(1-${lo})*(t-${v.toFixed(3)})/0.6))':eval=frame,apad[ca]`);
    f.push(`[1:a]aresample=48000,aformat=channel_layouts=stereo,volume=1.5,adelay=100|100,apad[va]`);
    f.push(`[ca][va]amix=inputs=2:duration=longest:normalize=0,afade=t=in:st=0:d=0.08,afade=t=out:st=${Math.max(0, dur - 0.15).toFixed(3)}:d=0.15[ao]`);
  } else {
    f.push(`${clipA},apad,afade=t=in:st=0:d=0.08,afade=t=out:st=${Math.max(0, dur - 0.15).toFixed(3)}:d=0.15[ao]`);
  }
  args.push("-filter_complex", f.join(";"), "-map", "[vo]", "-map", "[ao]", "-t", dur.toFixed(3), ...ENCODE, out);
  await run("ffmpeg", args);
}

// Draw a card's layers into a transparent PNG (scripts/layers.py).
function drawLayers(input) {
  return new Promise((resolve, reject) => {
    const p = spawn(PY, [path.join(ROOT, "scripts", "layers.py")], { stdio: ["pipe", "pipe", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`Drawing the card failed: ${err.trim().split("\n").pop()}`))));
    p.stdin.end(JSON.stringify(input));
  });
}

// A canvas card: background by ffmpeg (moving blurred video, colour or picture with a slow
// push-in), the layers on top as one still, a fade in and out, and the voice-over if any.
async function renderLayeredCard({ video, dir, it, W, H, out }) {
  const c = it.card;
  const dur = it.t1 - it.t0;
  const png = out.replace(/\.mp4$/, "-layers.png");
  await drawLayers({ W, H, out: png, dir, layers: c.layers });
  const args = ["-y", "-v", "error"];
  const f = [];
  const dim = c.bg.dim ?? 0.22;
  if (c.bg.type === "image" && c.bg.image && fs.existsSync(path.join(dir, c.bg.image))) {
    args.push("-loop", "1", "-t", dur.toFixed(3), "-i", path.join(dir, c.bg.image));
    f.push(`[0:v]scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase,crop=${W * 2}:${H * 2},zoompan=z='min(1+on/900,1.08)':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${W}x${H}:fps=30,eq=brightness=${(-dim).toFixed(2)},setsar=1[bg]`);
  } else if (c.bg.type === "color") {
    args.push("-f", "lavfi", "-t", dur.toFixed(3), "-i", `color=c=${c.bg.color}:s=${W}x${H}:r=30`);
    f.push(`[0:v]setsar=1[bg]`);
  } else {
    args.push("-ss", (c.bg.at || 0).toFixed(3), "-t", dur.toFixed(3), "-i", video);
    const blur = c.bg.blur ? `,boxblur=${Math.max(4, Math.round((18 * W) / 1080))}:3` : "";
    f.push(`[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}${blur},eq=brightness=${(-dim).toFixed(2)},fps=30,setsar=1[bg]`);
  }
  args.push("-loop", "1", "-t", dur.toFixed(3), "-i", png);
  f.push(`[bg][1:v]overlay=0:0:format=auto,format=yuv420p,fade=t=in:st=0:d=0.25,fade=t=out:st=${Math.max(0, dur - 0.25).toFixed(3)}:d=0.25[vo]`);
  if (it.voiceWav) {
    args.push("-i", it.voiceWav);
    f.push(`[2:a]aresample=48000,aformat=channel_layouts=stereo,volume=1.5,adelay=150|150,apad[ao]`);
  } else f.push(`anullsrc=r=48000:cl=stereo[ao]`);
  args.push("-filter_complex", f.join(";"), "-map", "[vo]", "-map", "[ao]", "-t", dur.toFixed(3), ...ENCODE, out);
  await run("ffmpeg", args);
}

// One frame of the video, for the canvas editor's background (cached per time).
export async function frameAt(p, dir, t) {
  const at = Math.max(0, Math.min(p.duration - 0.1, Number(t) || 0));
  const name = `previews/frame-${at.toFixed(1)}.jpg`;
  const file = path.join(dir, name);
  if (!fs.existsSync(file)) {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await run("ffmpeg", ["-y", "-v", "error", "-ss", at.toFixed(2), "-i", p.videoPath, "-frames:v", "1", "-vf", "scale=-2:960", "-q:v", "3", file]);
  }
  return file;
}

async function renderCardPiece({ video, dir, it, W, H, out, accent, hasAudio = false }) {
  const c = it.card;
  const dur = it.t1 - it.t0;
  const args = ["-y", "-v", "error"];
  const f = [];
  if (CANVAS_CARDS && c.layers?.length) return renderLayeredCard({ video, dir, it, W, H, out });
  if (c.style === "editorial") {
    const png = out.replace(/\.mp4$/, ".jpg");
    const asset = (a) => (a && fs.existsSync(path.join(dir, a)) ? path.join(dir, a) : "");
    await drawCard({
      W, H, out: png, kicker: c.kicker, tags: c.tags, title: c.title, text: c.text,
      image: asset(c.photo), logo: asset(c.logo?.image), logoPos: c.logo?.pos, accent: accent || "#C8102E",
    });
    args.push("-loop", "1", "-t", dur.toFixed(3), "-i", png);
    // a gentle push-in keeps a still card alive
    f.push(`[0:v]scale=${W * 2}:${H * 2},zoompan=z='min(1+on/1400,1.05)':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${W}x${H}:fps=30,setsar=1,format=yuv420p,fade=t=in:st=0:d=0.25,fade=t=out:st=${Math.max(0, dur - 0.25).toFixed(3)}:d=0.25[vo]`);
    if (it.voiceWav) {
      args.push("-i", it.voiceWav);
      f.push(`[1:a]aresample=48000,aformat=channel_layouts=stereo,volume=1.5,adelay=150|150,apad[ao]`);
    } else f.push(`anullsrc=r=48000:cl=stereo[ao]`);
    args.push("-filter_complex", f.join(";"), "-map", "[vo]", "-map", "[ao]", "-t", dur.toFixed(3), ...ENCODE, out);
    return run("ffmpeg", args);
  }
  // input 0: background
  if (c.bg.type === "image" && c.bg.image && fs.existsSync(path.join(dir, c.bg.image))) {
    args.push("-loop", "1", "-t", dur.toFixed(3), "-i", path.join(dir, c.bg.image));
    // slow push-in so a still doesn't look frozen
    f.push(`[0:v]scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase,crop=${W * 2}:${H * 2},zoompan=z='min(1+on/900,1.08)':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${W}x${H}:fps=30,setsar=1[bg]`);
  } else if (c.bg.type === "color") {
    args.push("-f", "lavfi", "-t", dur.toFixed(3), "-i", `color=c=${c.bg.color}:s=${W}x${H}:r=30`);
    f.push(`[0:v]setsar=1[bg]`);
  } else if (c.bg.type === "video") {
    // a part of the uploaded video plays behind the card, sharp and a little darker
    args.push("-ss", (c.bg.at || 0).toFixed(3), "-t", dur.toFixed(3), "-i", video);
    const dim = c.bg.dim ?? 0.22;
    f.push(clipVideo("0:v", "bv", c.bg.fit === "whole" ? "full" : "crop", W, H, null).replace(/\[bv\]$/, `,eq=brightness=${(-dim).toFixed(2)}[bg]`));
  } else {
    // a blurred, darkened moment of the video itself
    args.push("-ss", (c.bg.at || 0).toFixed(3), "-t", dur.toFixed(3), "-i", video);
    f.push(`[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=${Math.max(4, Math.round((18 * W) / 1080))}:3,eq=brightness=-0.22:saturation=0.8,fps=30,setsar=1[bg]`);
  }
  let last = "bg";
  // input 1: logo (optional)
  if (c.logo?.image && fs.existsSync(path.join(dir, c.logo.image))) {
    args.push("-loop", "1", "-t", dur.toFixed(3), "-i", path.join(dir, c.logo.image));
    const lw = Math.round(Math.min(W, H) * c.logo.size);
    const y = c.logo.pos === "top" ? `${Math.round(H * 0.14)}` : c.logo.pos === "bottom" ? `${Math.round(H * 0.8)}-h` : `${Math.round(H * 0.44)}-h/2`;
    f.push(`[1:v]scale='min(${lw},iw*${Math.round(H * 0.22)}/ih)':-1,format=rgba,fade=t=in:st=0.1:d=0.35:alpha=1[lg]`);
    f.push(`[${last}][lg]overlay=(W-w)/2:${y}[wl]`);
    last = "wl";
  }
  f.push(`[${last}]format=yuv420p,fade=t=in:st=0:d=0.25,fade=t=out:st=${Math.max(0, dur - 0.25).toFixed(3)}:d=0.25[vo]`);
  const ai = args.filter((a) => a === "-i").length;
  // the clip's own sound, if asked for (quieter under a voice-over)
  const clipSound = c.bg.type === "video" && c.bg.sound && hasAudio;
  const fades = `afade=t=in:st=0:d=0.2,afade=t=out:st=${Math.max(0, dur - 0.3).toFixed(3)}:d=0.3`;
  if (it.voiceWav) {
    args.push("-i", it.voiceWav);
    if (clipSound) {
      f.push(`[0:a]aresample=48000,aformat=channel_layouts=stereo,volume=0.15,apad[cs]`);
      f.push(`[${ai}:a]aresample=48000,aformat=channel_layouts=stereo,volume=1.5,adelay=150|150,apad[vv]`);
      f.push(`[cs][vv]amix=inputs=2:duration=longest:normalize=0,${fades}[ao]`);
    } else f.push(`[${ai}:a]aresample=48000,aformat=channel_layouts=stereo,volume=1.5,adelay=150|150,apad[ao]`);
  } else if (clipSound) {
    f.push(`[0:a]aresample=48000,aformat=channel_layouts=stereo,apad,${fades}[ao]`);
  } else {
    f.push(`anullsrc=r=48000:cl=stereo[ao]`);
  }
  args.push("-filter_complex", f.join(";"), "-map", "[vo]", "-map", "[ao]", "-t", dur.toFixed(3), ...ENCODE, out);
  await run("ffmpeg", args);
}

// The music for a Short: your own file (looped), or a generated bed in the style's mood.
async function musicTrack({ look, st, dir, work, seconds }) {
  if (look.musicMood === "file") {
    const f = look.musicFile && path.join(dir, look.musicFile);
    return f && fs.existsSync(f) ? { file: f, loop: true } : null;
  }
  const mood = look.musicMood === "auto" ? st.music || "news" : look.musicMood;
  const out = path.join(work, `music-${mood}.wav`);
  await new Promise((resolve, reject) => {
    const pr = spawn(PY, [path.join(ROOT, "scripts", "music.py")], { stdio: ["pipe", "pipe", "pipe"] });
    let err = "";
    pr.stderr.on("data", (d) => (err += d));
    pr.on("error", reject);
    pr.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`Making the music failed: ${err.trim().split("\n").pop()}`))));
    pr.stdin.end(JSON.stringify({ mood, seconds: seconds + 0.5, out }));
  });
  return { file: out, loop: false };
}

// Animate a logo into PNG frames (scripts/logoanim.py); returns the frame pattern.
function animateLogo(input) {
  return new Promise((resolve, reject) => {
    const pr = spawn(PY, [path.join(ROOT, "scripts", "logoanim.py")], { stdio: ["pipe", "pipe", "pipe"] });
    let err = "";
    pr.stderr.on("data", (d) => (err += d));
    pr.on("error", reject);
    pr.on("close", (code) => (code === 0 ? resolve(path.join(input.dir, "f_%03d.png")) : reject(new Error(`Animating the logo failed: ${err.trim().split("\n").pop()}`))));
    pr.stdin.end(JSON.stringify(input));
  });
}

// Where the logo goes in each kind of opener / closer (fractions of the frame).
const LOGO_SPOT = {
  wire: { cx: 0.5, cy: 0.36, maxw: 0.62, maxh: 0.12 },
  news: { cx: 0.5, cy: 0.2, maxw: 0.6, maxh: 0.12 },
  breaking: { cx: 0.5, cy: 0.2, maxw: 0.6, maxh: 0.12 },
  corporate: { cx: 0.5, cy: 0.36, maxw: 0.62, maxh: 0.12 },
  data: { cx: 0.5, cy: 0.36, maxw: 0.62, maxh: 0.12 },
  kinetic: { cx: 0.5, cy: 0.88, maxw: 0.45, maxh: 0.07 },
  documentary: { cx: 0.5, cy: 0.44, maxw: 0.5, maxh: 0.09 },
  minimal: { cx: 0.5, cy: 0.45, maxw: 0.5, maxh: 0.1 },
  // closers
  logo: { cx: 0.5, cy: 0.44, maxw: 0.62, maxh: 0.15 },
  lines: { cx: 0.5, cy: 0.44, maxw: 0.62, maxh: 0.15 },
};

// The opener (event logo + headline) or closer (end logo + call to action) of a style:
// background by ffmpeg, the logo animated over it; the text comes later with the overlay.
async function renderBrandPiece({ video, dir, it, W, H, st, look = {}, logo, work, out, at }) {
  const dur = it.t1 - it.t0;
  const which = it.kind;
  const kind = which === "opener" ? st.opener : st.closer;
  const bg = bgFor(st, which, look);
  const hex = (c) => `0x${String(c).replace("#", "")}`;
  const args = ["-y", "-v", "error"];
  const f = [];
  if (bg.type === "video") {
    args.push("-ss", Math.max(0, at).toFixed(3), "-t", dur.toFixed(3), "-i", video);
    f.push(`[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=${Math.max(4, Math.round((14 * W) / 1080))}:2,eq=brightness=-${bg.dim}:saturation=0.7,fps=30,setsar=1[bg]`);
  } else if (bg.type === "gradient") {
    args.push("-f", "lavfi", "-t", dur.toFixed(3), "-i", `gradients=s=${W}x${H}:c0=${hex(bg.c0)}:c1=${hex(bg.c1)}:x0=0:y0=0:x1=${W}:y1=${H}:speed=0.004:r=30`);
    f.push(`[0:v]format=yuv420p,setsar=1[bg]`);
  } else {
    args.push("-f", "lavfi", "-t", dur.toFixed(3), "-i", `color=c=${hex(bg.color)}:s=${W}x${H}:r=30`);
    f.push(`[0:v]setsar=1[bg]`);
  }
  let last = "bg";
  const logoFile = logo && fs.existsSync(path.join(dir, logo)) ? path.join(dir, logo) : "";
  if (logoFile) {
    const spot = LOGO_SPOT[kind] || LOGO_SPOT.logo;
    const frames = await animateLogo({
      W, H, logo: logoFile, ...spot, anim: st.logoAnim, delay: which === "opener" ? 0.45 : 0.3, dur: st.logoAnim === "wipe" ? 0.8 : 0.7,
      fps: 30, accent: st.colors.primary, dir: path.join(work, `${which}-logo`),
    });
    args.push("-framerate", "30", "-i", frames);
    f.push(`[${last}][1:v]overlay=0:0:eof_action=repeat:format=auto[lg]`);
    last = "lg";
  }
  f.push(`[${last}]format=yuv420p,fade=t=in:st=0:d=${which === "opener" ? 0.2 : 0.15},fade=t=out:st=${Math.max(0, dur - 0.3).toFixed(3)}:d=0.3[vo]`);
  f.push(`anullsrc=r=48000:cl=stereo[ao]`);
  args.push("-filter_complex", f.join(";"), "-map", "[vo]", "-map", "[ao]", "-t", dur.toFixed(3), ...ENCODE, out);
  await run("ffmpeg", args);
}

// Old-style card text (dark cards), drawn in the overlay with the rest of the graphics.
function cardText(W, H, look) {
  const titleSize = Math.round(Math.min(W, H) * 0.085);
  return (it, add, srt) => {
    const c = it.card;
    const capLine = (y) => {
      if (!look.captions || !c.voiceText) return;
      for (const line of chunkWords(timeWords(c.voiceText, it.t0 + 0.15, it.t0 + 0.15 + it.voiceDur))) {
        const txt = line.map((w) => w.text).join(" ");
        add(1, line[0].start, line[line.length - 1].end, "Text", `{\\pos(${W / 2},${y})}${assText(txt)}`);
        srt.push({ start: line[0].start, end: line[line.length - 1].end, text: txt });
      }
    };
    if (c.style === "editorial" || (CANVAS_CARDS && c.layers?.length)) return capLine(Math.round(H * 0.93));
    const ty = Math.round(H * (c.logo?.pos === "center" ? 0.66 : 0.47));
    if (c.title) add(2, it.t0 + 0.1, it.t1 - 0.05, "Title", `{\\pos(${W / 2},${ty})\\fad(250,250)\\q0}${assText(c.title)}`);
    if (c.text) add(2, it.t0 + 0.3, it.t1 - 0.05, "Text", `{\\pos(${W / 2},${ty + Math.round(titleSize * (c.title.length > 18 ? 1.75 : 1.05))})\\fad(250,250)}${assText(c.text)}`);
    capLine(Math.round(H * 0.84));
  };
}

function metaFor(short, p) {
  const look = short.look;
  return {
    title: look.openerTitle || short.title || short.intro[0]?.title || p.title,
    dateline: look.dateline,
    event: look.event,
    ticker: look.tickerText,
    endText: look.endText,
    endSub: look.endSub,
  };
}

export async function renderShort(p, dir, update, opts = {}) {
  const short = tidyShort(p.short, p.duration);
  if (!short.segments.length) throw new Error("Add at least one clip (or let the AI pick them).");
  if (!fs.existsSync(p.videoPath)) throw new Error("The video file is missing.");
  const [W, H] = frameSize(short.look);
  const info = await probe(p.videoPath);
  const cues = p.srtText ? parseSrt(p.srtText) : [];
  const rid = new Date().toISOString().replace(/[:.]/g, "-");
  const out = opts.outDir || path.join(dir, "renders", rid);
  const work = path.join(out, "work");
  await fsp.mkdir(work, { recursive: true });
  const look = short.look;
  const rate = ownPaceVoice(look.voice) ? 0 : look.voiceSpeed;
  const st = resolveStyle(look);
  const framing = st.framing === "split" ? "split" : look.framing;
  const meta = metaFor(short, p);

  // 1. Timeline: the style's opener, cards and clips in order, the closer; voice-overs are
  //    voiced first (they set lengths).
  const plan = [
    ...(st.opener !== "none" && (look.eventLogo || meta.title) ? [{ kind: "opener", len: st.openerSeconds }] : []),
    ...(look.introCards ? short.intro : []).map((c) => ({ kind: "card", card: c, text: c.voiceText })),
    ...short.segments.map((s) => ({ kind: "clip", seg: s, text: s.audio === "voice" ? s.voiceText : "" })),
    ...(look.outroCards ? short.outro : []).map((c) => ({ kind: "card", card: c, text: c.voiceText })),
    ...(st.closer !== "none" && (look.endLogo || meta.endText) ? [{ kind: "closer", len: st.closerSeconds }] : []),
  ];
  const voiced = plan.filter((it) => it.text?.trim());
  for (let k = 0; k < voiced.length; k++) {
    const it = voiced[k];
    update({ step: `Voice-over ${k + 1}/${voiced.length}`, progress: 0.05 + 0.25 * (k / Math.max(1, voiced.length)) });
    const vdir = path.join(work, `voice_${k}`);
    await fsp.mkdir(vdir, { recursive: true });
    const chunks = await synthesize(it.text, vdir, { voice: look.voice, ratePercent: rate, cacheDir: path.join(path.dirname(dir), "..", "parler-cache"), log: (m) => update({ log: m }) });
    it.voiceWav = path.join(work, `voice_${k}.wav`);
    await concatAudio(chunks, it.voiceWav, path.join(vdir, "list.txt"));
    it.voiceDur = await duration(it.voiceWav);
  }
  let t = 0;
  for (const it of plan) {
    const base = it.len || (it.kind === "card" ? it.card.seconds : it.seg.end - it.seg.start);
    // whole frames (30 fps), so every part's picture and sound are exactly the same length
    const len = Math.max(1, Math.round(Math.max(base, it.voiceWav ? it.voiceDur + (it.kind === "card" ? 0.6 : 0.4) : 0) * 30)) / 30;
    it.t0 = t;
    it.t1 = t + len;
    t += len;
    if (it.kind === "clip") it.cues = cues.filter((c) => c.end > it.seg.start && c.start < it.seg.start + len);
  }

  // 2. Where the speaker is in each clip.
  const clipsInPlan = plan.filter((it) => it.kind === "clip");
  let tracks = [];
  if (framing === "speaker" || framing === "split") {
    const spans = clipsInPlan.map((it) => ({ start: it.seg.start, len: it.t1 - it.t0, speaker: it.seg.speaker || "" }));
    // listen first: who is heard when (the clips only), so the frame follows the voice
    update({ step: "Listening for who speaks in each clip", progress: 0.3 });
    const t0 = Date.now();
    const voices = await findVoices(p.videoPath, spans);
    if (voices?.clips) {
      spans.forEach((s, k) => (s.turns = voices.clips[k] || []));
      update({ log: `Heard ${voices.voices} voice${voices.voices === 1 ? "" : "s"} in the clips (${Math.round((Date.now() - t0) / 1000)} s).` });
    } else update({ log: "Voice models not installed (Models page): following faces only." });
    update({ step: "Finding the speaker in each clip", progress: 0.34 });
    try {
      tracks = await findFaces(p.videoPath, spans);
      const n = tracks.filter((x) => !x.wide).length;
      update({ log: `Following the speaker in ${n} of ${tracks.length} clips${n < tracks.length ? "; the others show the whole frame" : ""}.` });
    } catch (e) {
      update({ log: `Couldn't find faces (${e.message}); showing the whole frame instead.` });
    }
  }

  // 3. One piece per card / clip, all with the same format so they join without re-encoding.
  const pieces = [];
  for (let k = 0; k < plan.length; k++) {
    const it = plan[k];
    update({ step: `Making part ${k + 1}/${plan.length}`, progress: 0.35 + 0.45 * (k / plan.length) });
    const file = path.join(work, `piece_${String(k).padStart(2, "0")}.mp4`);
    if (it.kind === "opener" || it.kind === "closer") {
      const at = it.kind === "opener" ? short.segments[0].start : Math.max(0, short.segments[short.segments.length - 1].end - it.len);
      await renderBrandPiece({ video: p.videoPath, dir, it, W, H, st, look, logo: it.kind === "opener" ? look.eventLogo : look.endLogo || look.eventLogo, work, out: file, at });
    } else if (it.kind === "card") await renderCardPiece({ video: p.videoPath, dir, it, W, H, out: file, accent: look.cardAccent, hasAudio: info.hasAudio });
    else await renderClipPiece({ video: p.videoPath, info, it, W, H, look, track: tracks[clipsInPlan.indexOf(it)], out: file, framing, grade: gradeFilter(st) });
    pieces.push(file);
  }
  // The parts are joined in the final pass below, each trimmed to its exact length. (Joining
  // the encoded files as they are let each part's AAC padding push the sound later and later:
  // over 100 ms behind the lips by the third clip.)

  // 4. The style's graphics on top, in one pass: captions, straps, ticker, wipes, opener and
  //    closer text, and the event logo in the corner if the style has one.
  update({ step: `Adding the ${st.name} graphics`, progress: 0.85 });
  const { ass, srt } = buildOverlay({ W, H, items: plan, look, st, meta, cardText: cardText(W, H, look) });
  const assFile = path.join(work, "overlay.ass");
  await fsp.writeFile(assFile, ass);
  const final = path.join(out, "short.mp4");
  const esc = (f) => f.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
  const assF = `ass='${esc(assFile)}':fontsdir='${esc(FONTS_DIR)}'`;
  const bugLogo = st.bug === "logo" && look.eventLogo && fs.existsSync(path.join(dir, look.eventLogo)) ? path.join(dir, look.eventLogo) : "";
  const clipSpan = clipsInPlan.length ? [clipsInPlan[0].t0 + 0.3, clipsInPlan[clipsInPlan.length - 1].t1] : null;
  const total = plan.reduce((a, it) => a + (it.t1 - it.t0), 0);
  const args = ["-y", "-v", "error"];
  const f = [];
  for (const file of pieces) args.push("-i", file);
  plan.forEach((it, k) => {
    const d = (it.t1 - it.t0).toFixed(6);
    f.push(`[${k}:v]trim=duration=${d},setpts=PTS-STARTPTS[pv${k}]`);
    f.push(`[${k}:a]aresample=48000,apad,atrim=duration=${d},asetpts=PTS-STARTPTS[pa${k}]`);
  });
  f.push(`${plan.map((_, k) => `[pv${k}][pa${k}]`).join("")}concat=n=${plan.length}:v=1:a=1[jv][ja]`);
  let v = "jv";
  if (bugLogo && clipSpan) {
    const bi = args.filter((x) => x === "-i").length;
    args.push("-loop", "1", "-i", bugLogo);
    const bw = Math.round(Math.min(W, H) * 0.2);
    f.push(`[${bi}:v]scale='min(${bw},iw*${Math.round(Math.min(W, H) * 0.09)}/ih)':-1,format=rgba,colorchannelmixer=aa=0.9[bug]`);
    f.push(`[jv][bug]overlay=W-w-${Math.round(Math.min(W, H) * 0.05)}:${Math.round(H * 0.04)}:shortest=1:enable='between(t,${clipSpan[0].toFixed(2)},${clipSpan[1].toFixed(2)})'[b]`);
    v = "b";
  }
  f.push(`[${v}]${assF}[v]`);
  // background music, ducked under speech and voice-overs
  let a = "[ja]";
  const music = look.music && look.musicVolume > 0 ? await musicTrack({ look, st, dir, work, seconds: total }) : "";
  if (music) {
    update({ step: "Mixing the music", progress: 0.95 });
    const mi = args.filter((x) => x === "-i").length;
    if (music.loop) args.push("-stream_loop", "-1");
    args.push("-i", music.file);
    const vol = (0.15 + 0.85 * look.musicVolume) * (music.loop ? 0.35 : 1); // own tracks are usually mastered loud
    f.push(`[ja]asplit[sp][sc]`);
    f.push(`[${mi}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=0:${total.toFixed(3)},volume=${vol.toFixed(3)},afade=t=in:st=0:d=0.8,afade=t=out:st=${Math.max(0, total - 2).toFixed(3)}:d=2[mu]`);
    f.push(`[mu][sc]sidechaincompress=threshold=0.015:ratio=8:attack=40:release=700[md]`);
    f.push(`[sp][md]amix=inputs=2:duration=first:normalize=0[a]`);
    a = "[a]";
  }
  args.push("-filter_complex", f.join(";"), "-map", "[v]", "-map", a, ...ENCODE, "-movflags", "+faststart", final);
  await run("ffmpeg", args);
  await fsp.writeFile(path.join(out, "short.srt"), srtFile(srt));
  await fsp.writeFile(path.join(out, "edit.json"), JSON.stringify(short, null, 2));
  if (!process.env.KEEP_WORK) await fsp.rm(work, { recursive: true, force: true });

  return { id: rid, file: `renders/${rid}/short.mp4`, captions: `renders/${rid}/short.srt`, duration: await duration(final), title: short.title || p.title, createdAt: new Date().toISOString() };
}

// A still of one card, made exactly like the real render (same drawing, text and logo),
// at half size so it is quick. Saved as previews/<card id>.jpg in the project folder.
export async function previewCard(p, dir, rawCard, rawLook) {
  const c = card(rawCard);
  const look = tidyShort({ look: rawLook }, p.duration).look;
  const [W, H] = frameSize(look, 540);
  const work = await fsp.mkdtemp(path.join(dir, ".preview-"));
  try {
    const it = { kind: "card", card: { ...c, seconds: Math.min(c.seconds, 2) }, t0: 0, t1: Math.min(c.seconds, 2), voiceDur: 0 };
    const clip = path.join(work, "card.mp4");
    await renderCardPiece({ video: p.videoPath, dir, it, W, H, out: clip, accent: look.cardAccent });
    const { ass } = buildOverlay({ W, H, items: [it], look: { ...look, captions: false }, st: resolveStyle(look), cardText: cardText(W, H, { ...look, captions: false }) });
    const assFile = path.join(work, "card.ass");
    await fsp.writeFile(assFile, ass);
    await fsp.mkdir(path.join(dir, "previews"), { recursive: true });
    const name = `previews/${path.basename(String(c.id)).replace(/[^\w-]/g, "")}.jpg`;
    const esc = (f) => f.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
    // grab the moment after the fade-in, when everything is on screen
    await run("ffmpeg", ["-y", "-v", "error", "-i", clip, "-ss", String(Math.min(1, it.t1 - 0.3)), "-vf", `ass='${esc(assFile)}':fontsdir='${esc(FONTS_DIR)}'`, "-frames:v", "1", "-q:v", "3", path.join(dir, name)]);
    return { path: name, at: Date.now() };
  } finally {
    await fsp.rm(work, { recursive: true, force: true });
  }
}

// A quick look at a graphics style on this project: a short 720p render of the opener, the
// first few seconds of the first clip and the closer, then three stills side by side.
export async function previewStyle(p, dir, look) {
  const short = tidyShort({ ...p.short, look: { ...(p.short?.look || {}), ...look, resolution: 720 } }, p.duration);
  const seg = short.segments[0];
  if (!seg) throw new Error("Add a clip first: the preview uses the first one.");
  const st = resolveStyle(short.look);
  const clip = { ...seg, end: Math.min(seg.end, seg.start + 5), audio: "clip", voiceText: "" };
  const outDir = path.join(dir, "previews", `style-${Date.now()}`);
  try {
    await renderShort({ ...p, short: { ...short, intro: [], outro: [], segments: [clip] } }, dir, () => {}, { outDir });
    const file = path.join(outDir, "short.mp4");
    const len = await duration(file);
    const op = st.opener !== "none" ? st.openerSeconds : 0;
    const times = [op ? op - 0.5 : null, op + Math.min(3.2, clip.end - clip.start - 0.3), st.closer !== "none" ? len - 0.4 : null].filter((t) => t !== null);
    const stills = [];
    for (const [k, t] of times.entries()) {
      const f = path.join(outDir, `s${k}.png`);
      await run("ffmpeg", ["-y", "-v", "error", "-ss", t.toFixed(2), "-i", file, "-frames:v", "1", "-vf", "scale=-2:560", f]);
      stills.push(f);
    }
    await fsp.mkdir(path.join(dir, "previews"), { recursive: true });
    const name = "previews/style.jpg";
    const ins = stills.flatMap((f) => ["-i", f]);
    const filt = stills.length > 1 ? `${stills.map((_, k) => `[${k}:v]pad=iw+12:ih:0:0:color=0x0E0E10[p${k}]`).join(";")};${stills.map((_, k) => `[p${k}]`).join("")}hstack=inputs=${stills.length}` : "null";
    await run("ffmpeg", ["-y", "-v", "error", ...ins, "-filter_complex", filt, "-q:v", "3", path.join(dir, name)]);
    return { path: name, at: Date.now(), video: path.relative(dir, file) };
  } catch (e) {
    await fsp.rm(outDir, { recursive: true, force: true });
    throw e;
  }
}
