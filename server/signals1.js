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
import os from "node:os";
import crypto from "node:crypto";
import { spawn as spawnRaw, execFileSync } from "node:child_process";
import { probe, duration, concatCopy, concatAudio } from "./ffmpeg.js";
import { track, onStop } from "./jobctx.js";
import { assetRef, parseLooseJson, num } from "./safe.js";
import { findOffset, shiftedSrt, vadSegments } from "./sync.js";
import { cached } from "./analysis-cache.js";
import { cachedPiece, prunePieces, fileStamp, fileHash, codeStamp } from "./piece-cache.js";
import { calmTrack } from "./calm.js";
import { rulePunch, findPunch, keyWord, punchAss, quietCaptions, pushInFilter, sfxCues } from "./signals1-flair.js";
import { cleanClips } from "./clip-clean.js";
import { sourcesOf, sourcesView, cuesWithin, keepInOwnVideo, splitSrt, videosBrief, videoRef, partAt, inputAt, boundsAt, refFiles, refExists, perVideo } from "./signals1-sources.js";
import { measure as measureLoudness, gainTo, normalizeFile, DEFAULTS as LOUD } from "./loudness.js";
// v4: every program a job starts is tracked, so Stop can end it at once
const spawn = (...a) => track(spawnRaw(...a));
function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`${cmd} exited ${code}: ${err.slice(-1500)}`))));
  });
}
import { compactSrt, parseSrt, secondsToTs, tsToSeconds } from "./srt.js";
import { synthesize, ownPaceVoice } from "./tts.js";
import { findFaces, findVoices } from "./render.js";
import { runOllama } from "./ollama.js";
import { whisperStatus, dtwPreset } from "./transcribe.js";
import { runCli } from "./cli.js";
import { streamFinal, textOf } from "./script.js";
import { tidyLayer, CANVAS_CARDS } from "./card-templates.js";
import { rosterLine, toRoster, rosterPerson, saveHeadshot, dateline } from "./signals1-events.js";
import { assTime, assText, assColor, chunkWords, timeWords, emphasis, buildOverlay, resolveStyle, gradeFilter, bgFor, STYLES } from "./signals1-graphics.js";

const FONTS_DIR = "/System/Library/Fonts/Supplemental";
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const PY = path.join(ROOT, "tts-env", "bin", "python");
// the app's own music (scripts/music.py MOODS)
export const MUSIC_MOODS = ["upbeat", "news", "corporate", "calm", "cinematic", "tech", "lofi", "inspire"];
// the app's workspace (WORKSPACE_DIR, as in index.js), for caches shared by all projects
const WORKSPACE = process.env.WORKSPACE_DIR || path.join(ROOT, "workspace");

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
// The pieces a Short is joined from (.mkv): picture at a near-lossless quality and the sound as
// plain PCM, so the Short is lossy-encoded once, in the final pass (before, every piece was
// AAC/crf 20 and then encoded again).
const PIECE_ENCODE = [
  "-c:v", "libx264", "-preset", "veryfast", "-crf", "12", "-r", "30", "-pix_fmt", "yuv420p",
  "-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2",
];

const uid = () => crypto.randomBytes(4).toString("hex");

// ---------- the edit: defaults and clean-up ----------

export const DEFAULT_LOOK = {
  zoom: "auto", // follow-speaker zoom: "auto" (from face size), or 1 / 1.25 / 1.5 / 2
  framing: "speaker", // "speaker" (follow who talks), "full" (whole frame, blurred edges), "crop" (centre)
  captions: true, // big captions of what is said
  strap: true, // name strap when a new person talks
  strapStyle: "auto", // v3: the name strap's look ("auto" = the style's own)
  strapWhen: "every", // v3: "every" line and scene, or only when the speaker "change"s
  openerShow: "reveal", // v3: the opener: "reveal" (logo + title), "montage" (speaker photos) or "both"
  closerShow: "reveal", // v3: the closer, the same choices
  strapHeight: 0, // v3: 0 = automatic, else 5..90 (% from the top)
  strapPos: "bl", // v3: name strap placement: bl / br / tl / tr
  linesLogo: "", // v3: a logo / GIF in the top-right corner while the Lines-first clips play
  linesLogoSize: "m", // v3: s / m / l
  sceneMax: 12, // v3: the longest a scene may be (seconds), for the AI's picks
  pickMode: "insights", // v5 Moments: "insights" (bold statements) or "summary" (the key points in order)
  pickSeconds: 45, // v5 Moments: about how long the Short should be
  quoteMax: 20, // v3: the Bold / Fresh / Insightful lines before the key-point scenes, at most this many seconds
  wordTimes: true, // captions timed by Whisper's word times (also for clips in several parts)
  wholeSentences: true, // v4: a line or scene always ends after the last word of a complete sentence
  tighten: true, // v4: remove the pauses between words and sentences (jump cuts)
  silenceDb: 0, // v4: below this level (dB) the sound counts as silence; 0 = automatic (from the video)
  silenceMin: 0.15, // v4: only pauses longer than this (seconds) are removed
  silencePad: 0.04, // v4: kept before and after each word (seconds), so words aren't chopped
  flags: {}, // v3: the top-right flag on those lines, per kind: { text, color, ink }
  musicLib: "", // v3: a track from the music library (workspace/music-library), used when musicMood is "lib"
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
  captionWords: false, // true: only the word being said is on screen
  unsaidColor: "", // the words not said yet ("" = the caption colour)
  // Caption background: the style's own | box (always) | none (outlined text), its colour and
  // opacity ("" / null = the style's), and where captions sit (0 = auto, else % from the top).
  captionBg: "style",
  captionBgColor: "",
  captionBgOpacity: null,
  captionPos: 0,
  // Caption text: size in % of the style's (100 = the style's), font ("" = the style's) and colour ("" = white).
  captionScale: 100,
  captionFont: "",
  captionColor: "",
  // The closer's background colour ("" = the style's).
  closerBgColor: "",
  // Background music under the whole Short, quieter while someone talks.
  music: true,
  musicMood: "auto", // auto (the style's) | one of MUSIC_MOODS (scripts/music.py) | file | lib
  musicFile: "", // your own track (assets/…), used when musicMood is "file"
  musicVolume: 0.35, // 0 … 1
  // final loudness of the Short in LUFS (YouTube plays at about -14); 0 = leave it as mixed
  loudness: -14,
  // every speaker (and the voice-over) brought to the same level before mixing, so a quiet
  // microphone is not lost next to a loud one
  voiceLevel: true,
  // the speaker crop holds still through small moves and eases to a new place (calm.js)
  calmCamera: true,
  // the event's speaker photos tell who is who in a panel (SFace face match, Models page)
  faceId: true,
  // the music starts where its beats fall on the most cuts (beats.py)
  beatSync: true,
  // every cut on a beat: the part before a cut runs up to one beat longer
  cutOnBeat: false,
  // flair (off by default): punch lines in big type, a slow push-in, sound effects
  punchLines: false,
  coldOpen: false,
  pushIn: false,
  sfx: false,
};

// a picture a card uses: a file in the project (never outside it), or a link / data URL as is
const fileRef = (v) => (/^(https?:|data:)/i.test(String(v || "")) ? String(v) : assetRef(v));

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
    photo: fileRef(c.photo),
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
      image: fileRef(bg.image),
      at: Math.max(0, Number(bg.at) || 0),
      dim: Math.max(0, Math.min(0.9, Number.isFinite(Number(bg.dim)) && bg.dim !== null && bg.dim !== "" ? Number(bg.dim) : 0.22)),
      blur: bg.blur !== false,
    },
    // Canvas cards: layers of text, pictures and shapes (see card-templates.js). A card with
    // layers is drawn from them; older cards without layers use the fields below.
    layers: Array.isArray(c.layers) ? c.layers.slice(0, 30).map(tidyLayer) : [],
    template: String(c.template || "").slice(0, 40),
    logo: c.logo?.image ? { image: fileRef(c.logo.image), pos: ["top", "center", "bottom"].includes(c.logo.pos) ? c.logo.pos : "top", size: Math.max(0.15, Math.min(0.9, Number(c.logo.size) || 0.45)) } : null,
    title: String(c.title || "").slice(0, 120),
    text: String(c.text || "").slice(0, 300),
    voiceText: String(c.voiceText || "").slice(0, 1000),
  };
}

// v3: lines the user gives (Bold / Fresh / Insightful), found in the subtitles and played first
export const TAGS = ["bold", "fresh", "insightful"]; // in priority order
// orange, parrot green, sky blue
export const FLAG_DEFAULT = { bold: { text: "BOLD", color: "#F97316", ink: "#FFFFFF" }, fresh: { text: "FRESH", color: "#22C55E", ink: "#FFFFFF" }, insightful: { text: "INSIGHTFUL", color: "#0EA5E9", ink: "#FFFFFF" } };
export const MAX_SCENES = 10;
function tidySpeakersCard(c) {
  if (!c || typeof c !== "object") return null;
  const n = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  return {
    on: c.on === true,
    title: String(c.title ?? "Speakers").slice(0, 40),
    seconds: Math.max(2, Math.min(8, n(c.seconds, 4))),
    people: (Array.isArray(c.people) ? c.people : []).slice(0, 12).map((x) => ({
      speaker: String(x.speaker || "").replace(/\s+/g, " ").trim().slice(0, 160),
      include: x.include !== false,
      photo: String(x.photo || "").replace(/\.\.+/g, "").slice(0, 200),
      t: n(x.t, 0),
      x: Math.max(0, Math.min(1, n(x.x, 0.5))),
      y: Math.max(0, Math.min(1, n(x.y, 0.4))),
      fw: Math.max(0.01, Math.min(0.5, n(x.fw, 0.06))),
      wide: !!x.wide,
    })),
  };
}
function tidyCheck(c) {
  if (!c || typeof c !== "object" || !c.items) return null;
  const items = {};
  for (const [id, v] of Object.entries(c.items).slice(0, 60)) {
    items[String(id).slice(0, 40)] = {
      t: Number(v.t) || 0,
      x: Math.max(0, Math.min(1, Number(v.x) || 0.5)),
      y: Math.max(0, Math.min(1, Number(v.y) || 0.4)),
      fw: Math.max(0.01, Math.min(0.5, Number(v.fw) || 0.06)),
      wide: !!v.wide,
      voice: v.voice === null || v.voice === undefined ? null : String(v.voice).slice(0, 8),
      start: Number(v.start) || 0,
      end: Number(v.end) || 0,
    };
  }
  return { at: String(c.at || "").slice(0, 40), items };
}
function quote(q = {}) {
  return {
    id: q.id || uid(),
    kind: TAGS.includes(q.kind) ? q.kind : "bold",
    text: String(q.text || "").replace(/\s+/g, " ").trim().slice(0, 600),
    off: q.off === true, // unticked: kept in the list, never shown
    source: q.source ? String(q.source).replace(/[^\w-]/g, "").slice(0, 40) : undefined, // the video it is from (several videos)
    speaker: String(q.speaker || "").replace(/\s+/g, " ").trim().slice(0, 160), // "Name, role, company"
    parts: tidyParts(q.parts), // several pieces cut together (hand-set)
    // the line as it should play, edited from the words said (trimmed at the start or end);
    // "" = the line as given. Its words are found in the subtitles, which give the times.
    refined: String(q.refined || "").replace(/\s+/g, " ").trim().slice(0, 600),
    // captions corrected in the Preview, one line per transcript line ("" = the transcript)
    captionText: String(q.captionText || "").replace(/\r/g, "").slice(0, 6000),
    // older projects: times set by hand, used only when there is no refined text
    start: Number.isFinite(Number(q.start)) && q.start !== null && q.start !== "" ? Math.max(0, Number(q.start)) : null,
    end: Number.isFinite(Number(q.end)) && q.end !== null && q.end !== "" ? Math.max(0, Number(q.end)) : null,
    focus: (() => {
  const f = q.focus;
  if (!f || typeof f !== "object" || !Number.isFinite(Number(f.x))) return undefined;
  return { x: Math.max(0, Math.min(1, Number(f.x))), y: Math.max(0, Math.min(1, Number(f.y) || 0.5)) };
})(), // v4: where the speaker is, clicked by hand
  };
}
const norm = (w) => w.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]/gu, "");

// ---------- v4: whole sentences ----------
// A clip must end after the last word of a complete sentence. Speakers pause mid-sentence and a
// subtitle line often ends mid-sentence ("…we're going to talk about something a" / "lot of
// discussion…"), so the end is found word by word: from the clip's last word, on through the
// next subtitle lines until a word that ends a sentence (. ? ! …). An abbreviation ("Dr.",
// "U.S.") doesn't end one. Cases that can't be decided for sure come back with a reason.
const TERMINAL = /[.?!…]["'”’)\]]*$/;
const ABBR = /^(mr|mrs|ms|dr|prof|st|vs|etc|e\.g|i\.e|u\.s|u\.k|u\.n|inc|ltd|co|corp|no|jr|sr|approx|dept|est|fig|govt|mt)\.$/i;
const CONTINUES = new Set("and or but so because that which who whom whose where of to in on at for with from by as than if when while about into over under between through like the a an my our your their his her its this these those is are was were be been being have has had will would can could should not very more most".split(" "));
// a sentence never ends on these (a full stop after them is a subtitle mistake: "and I'll." /
// "Add to it as we go")
const DANGLING = new Set("and or but so because of to in on at for with from by as than if when while the a an my our your their his her its ill im ive id weve youll youre theyll theyre hell shell itll its would could should will can is are was were".split(" "));
const endsSentence = (w) => TERMINAL.test(w) && !ABBR.test(w.replace(/["'”’)\]]+$/, "")) && !(/\.["'”’)\]]*$/.test(w) && DANGLING.has(norm(w)));
export function wordsOf(cues) {
  return cues.flatMap((c) => timeWords(c.text, c.start, c.end));
}
// The end of the sentence that the word nearest before time t belongs to: { end, added, unsure }
export function sentenceEndAt(words, t, maxExtra = 15) {
  let j = -1;
  for (let k = 0; k < words.length; k++) if ((words[k].start + words[k].end) / 2 <= t) j = k;
  if (j < 0) return { end: t, added: 0, unsure: "" };
  const punct = words.some((w) => /[.?!]/.test(w.text));
  let k = j;
  let unsure = "";
  if (punct) {
    while (k < words.length - 1 && !endsSentence(words[k].text)) {
      if (words[k + 1].end - words[j].end > maxExtra) {
        unsure = "the sentence is very long";
        break;
      }
      k += 1;
    }
    if (k === words.length - 1 && !endsSentence(words[k].text)) unsure = "the subtitles end mid-sentence";
    // a full stop followed by a small letter: an abbreviation, or a sentence split by the captions
    const nx = words[k + 1];
    if (!unsure && nx && /^[a-z]/.test(nx.text) && /\.["'”’)\]]*$/.test(words[k].text)) unsure = "it may continue";
  } else {
    // no punctuation in this transcript: go on while the words clearly continue
    while (k < words.length - 1 && words[k + 1].end - words[j].end <= maxExtra && (CONTINUES.has(norm(words[k].text)) || (/^[a-z]/.test(words[k + 1].text) && words[k + 1].start - words[k].end < 0.35))) k += 1;
    unsure = "no full stops in the subtitles";
  }
  // the clip ends after that word (a little after, but not into the next word)
  const next = words[k + 1];
  const end = Math.max(t, Math.min(words[k].end + 0.25, next ? next.start + 0.03 : Infinity));
  return { end, added: Math.max(0, end - t), unsure, last: words[k].text };
}
// The start of the sentence that the first word at or after time t belongs to: back to the
// word after the previous sentence's end (at most maxBack seconds): { start, added, unsure }
export function sentenceStartAt(words, t, maxBack = 6) {
  let i = words.findIndex((w) => (w.start + w.end) / 2 >= t);
  if (i < 0) return { start: t, added: 0, unsure: "" };
  const at = i;
  let unsure = "";
  if (!words.some((w) => /[.?!]/.test(w.text))) return { start: t, added: 0, unsure: "no full stops in the subtitles" };
  while (i > 0 && !endsSentence(words[i - 1].text)) {
    if (words[at].start - words[i - 1].start > maxBack) {
      unsure = "it starts mid-sentence (the sentence began long before)";
      i = at;
      break;
    }
    i -= 1;
  }
  const prev = words[i - 1];
  const start = Math.min(t, Math.max(words[i].start - 0.15, prev ? prev.end : 0));
  return { start, added: Math.max(0, t - start), unsure, first: words[i].text };
}
// v4: subtitle times are often 0.1-0.5 s off the voice, so a clip's edges are moved to where the
// voice really starts and stops (from the measured sound): the start goes back to the beginning
// of the word under way (after a short silence), the end on to the end of the word under way.
// Only a word's own onset / tail (up to 0.35 s of voice) is taken in: a longer stretch of voice
// is another word, from the sentence before or after. Never later / earlier than given.
export function voiceEdges(env, a, b, look = {}) {
  if (!env || !(b > a)) return { start: a, end: b };
  const pad = look.silencePad ?? 0.04;
  const thr = silenceLevel(env, a, b, look);
  const db = env.db;
  const quiet = (i) => i < 0 || i >= db.length || db[i] < thr;
  const run = 6; // 60 ms of quiet marks the gap before / after a word
  let start = a;
  let i = Math.round(a / STEP) + 3;
  if (![1, 2, 3, 4, 5, 6].every((k) => quiet(Math.round(a / STEP) - k))) {
    const lim = Math.round((a - 0.6) / STEP);
    for (let n = 0; i > lim; i--) {
      n = quiet(i) ? n + 1 : 0;
      if (n >= run) {
        if (a - (i + run) * STEP <= 0.35) start = Math.min(a, Math.max(0, (i + run) * STEP - pad));
        break;
      }
    }
  }
  let end = b;
  const j0 = Math.round(b / STEP) - 3;
  if (![0, 1, 2, 3, 4, 5].every((k) => quiet(Math.round(b / STEP) + k))) {
    const lim = Math.round((b + 0.6) / STEP);
    for (let j = j0, n = 0; j < lim; j++) {
      n = quiet(j) ? n + 1 : 0;
      if (n >= run) {
        if ((j - run + 1) * STEP - b <= 0.35) end = Math.max(b, (j - run + 1) * STEP + 0.25);
        break;
      }
    }
  }
  return { start, end };
}
// v4: where a clip's first and last words are really said. Subtitle times can be a second or
// two off inside a long stretch of talk (and Whisper's own word times are no better), so the
// cut is checked by ear instead: the real pauses near each edge are tried, nearest first, and
// Whisper listens to the 2.5 s after (or before) each one. The pause after which it hears the
// clip's first words (or before which it hears its last words) is the cut. What it heard is
// kept per video. When no pause passes, the subtitle times are used.
let whisperCli;
async function heardIn(videoPath, t0, len) {
  t0 = Math.max(0, Math.round(t0 * 100) / 100);
  const file = silenceFile(videoPath).replace(/\.env$/, `-h${t0.toFixed(2)}-${len}.json`);
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {}
  if (whisperCli === undefined) {
    try {
      whisperCli = execFileSync("/bin/sh", ["-lc", "command -v whisper-cli"], { encoding: "utf8" }).trim() || null;
    } catch {
      whisperCli = null;
    }
  }
  const st = whisperStatus();
  if (!whisperCli || !st.model) return null;
  const tmp = path.join(SILENCE_DIR, `tmp-${uid()}`);
  await fsp.mkdir(tmp, { recursive: true });
  try {
    const wav = path.join(tmp, "w.wav");
    await run("ffmpeg", ["-y", "-v", "error", ...inputAt(videoPath, t0, len), "-ar", "16000", "-ac", "1", wav]);
    await run(whisperCli, ["-m", st.modelPath, "-f", wav, "-l", "auto", "-oj", "-of", path.join(tmp, "w"), "-np"]);
    const j = JSON.parse(await fsp.readFile(path.join(tmp, "w.json"), "utf8"));
    const words = (j.transcription || []).map((x) => String(x.text || "")).join(" ").split(/\s+/).map(norm).filter(Boolean);
    await fsp.writeFile(file, JSON.stringify(words));
    return words;
  } catch {
    return null;
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
}
// the pauses (50 ms or more) between two times: [start, end]
function pausesNear(env, from, to, look) {
  const thr = silenceLevel(env, from - 2, to + 2, look);
  const out = [];
  let open = -1;
  const last = Math.round(to / STEP);
  for (let i = Math.max(0, Math.round(from / STEP)); i <= last; i++) {
    const quiet = env.db[i] < thr;
    if (quiet && open < 0) open = i;
    if ((!quiet || i === last) && open >= 0) {
      if (i - open >= 5) out.push([open * STEP, i * STEP]);
      open = -1;
    }
  }
  return out;
}
// the same word, allowing Whisper's spelling slips ("dennis" / "tennis", "rackett" / "racket",
// "tokenised" / "tokenized"), but never half of one ("rack" is not "racket")
const sameWord = (a, b) => {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 3) return false;
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return 1 - d[b.length] / Math.max(a.length, b.length) >= 0.75;
};
async function cutByEar(videoPath, env, look, t, want, side, other = []) {
  const ws = want.map(norm).filter(Boolean);
  const os = other.map(norm).filter(Boolean);
  if (!env || ws.length < 2) return null;
  const ps = pausesNear(env, t - 2.5, t + 2.5, look);
  // the longest pauses first: a sentence ends in a pause, the words inside it in short ones
  const tries = ps.sort((x, y) => y[1] - y[0] - (x[1] - x[0])).slice(0, 8);
  // the words heard first / last (allowing, on the clip's own side, up to 2 words before / after
  // them that the subtitle file left out)
  const headAt = (h, w, off) => h && h.length >= off + 2 && sameWord(h[off], w[0]) && sameWord(h[off + 1], w[1]);
  const tailAt = (h, w, off) => h && h.length >= off + 2 && sameWord(h[h.length - 1 - off], w[w.length - 1]) && sameWord(h[h.length - 2 - off], w[w.length - 2]);
  const heads = (h, w, loose) => [0, ...(loose ? [1, 2] : [])].some((o) => headAt(h, w, o));
  const tails = (h, w, loose) => [0, ...(loose ? [1, 2] : [])].some((o) => tailAt(h, w, o));
  // what is heard just before and just after a pause
  const sides = async (g) => [await heardIn(videoPath, g[0] - 2.5, 2.55), await heardIn(videoPath, g[1] - 0.05, 2.5)];
  let best = null;
  for (const g of tries) {
    if (best) break;
    const [pre, post] = await sides(g);
    // the clip's words on its side, and (when known) the other sentence's on the other: Whisper
    // can add expected words or drop a short bit at the edge of what it hears, one side can't
    // (the loose match only with the other side checked too)
    const ok = side === "start" ? heads(post, ws, os.length >= 2) && (os.length < 2 || tails(pre, os)) : tails(pre, ws, os.length >= 2) && (os.length < 2 || heads(post, os));
    // Whisper also fills in a word cut in a short gap inside it: of the pauses that pass, the
    // longest is the one between the sentences
    if (ok && (!best || g[1] - g[0] > best[1] - best[0] + 0.02)) best = g;
  }
  if (!best) return null;
  return side === "start" ? best[1] - Math.min(EDGE_LEAD, Math.max(0.02, best[1] - best[0] - 0.02)) : best[0] + Math.min(EDGE_TAIL, Math.max(0.02, best[1] - best[0] - 0.02));
}
// v4: caption timing from the real sound. The clip's own words (its whole sentences) are laid
// over the time the speaker is actually talking: each sentence break on a real pause near where
// it falls, and the words of a sentence spread over its talking time by their length. Subtitle
// times can be a second or two off; this follows the voice.
export async function timeBySound(texts, a, b, env, look = {}, startsAt = null) {
  if (!env || !texts.length || !(b > a)) return null;
  const thr = silenceLevel(env, a, b, look);
  const runs = [];
  let open = -1;
  const i1 = Math.round(b / STEP);
  for (let i = Math.round(a / STEP); i <= i1; i++) {
    const loud = i < i1 && env.db[i] >= thr;
    if (loud && open < 0) open = i;
    if (!loud && open >= 0) {
      const r = [open * STEP, i * STEP];
      const prev = runs[runs.length - 1];
      if (prev && r[0] - prev[1] < 0.08) prev[1] = r[1];
      else runs.push(r);
      open = -1;
    }
  }
  const voiced = runs.filter((r) => r[1] - r[0] >= 0.04);
  const total = voiced.reduce((t, r) => t + r[1] - r[0], 0);
  if (total < 0.3) return null;
  // voiced time <-> clip time; the pauses as places in voiced time
  const gaps = [];
  let acc = 0;
  for (let k = 0; k < voiced.length; k++) {
    acc += voiced[k][1] - voiced[k][0];
    if (k < voiced.length - 1) gaps.push({ v: acc, len: voiced[k + 1][0] - voiced[k][1] });
  }
  const toT = (v, side) => {
    let left = v;
    for (const r of voiced) {
      const d = r[1] - r[0];
      if (left < d || (side === "end" && left <= d + 1e-6)) return r[0] + left;
      left -= d;
    }
    return voiced[voiced.length - 1][1];
  };
  const weight = (w) => Math.max(2, norm(w).length + 1);
  const W = texts.map(weight);
  const sum = W.reduce((x, y) => x + y, 0);
  // sentence breaks (. ? !) and clause breaks (, ; :) on a real pause near where each would fall
  // by length, measured from the break before (so an error doesn't carry on). Speakers also pause
  // inside a clause, so a pause is used only when Whisper hears the next word start right after
  // it (startsAt); otherwise the words are spread by length.
  const cuts = [{ at: 0, v: 0 }];
  for (let k = 0; k < texts.length - 1; k++) {
    const full = endsSentence(texts[k]);
    if (!full && !/[,;:—–]["'”’)\]]*$/.test(texts[k])) continue;
    const prev = cuts[cuts.length - 1];
    const doneW = W.slice(prev.at, k + 1).reduce((x, y) => x + y, 0);
    const restW = W.slice(prev.at).reduce((x, y) => x + y, 0);
    const want = prev.v + (doneW / restW) * (total - prev.v);
    const reach = Math.max(0.6, (want - prev.v) * 0.5);
    const near = gaps
      .filter((g) => g.len >= 0.12 && g.v > prev.v + 0.15 && g.v < total - 0.15 && Math.abs(g.v - want) <= reach)
      .sort((x, y) => Math.abs(x.v - want) - x.len - (Math.abs(y.v - want) - y.len))
      .slice(0, 3);
    let hit = null;
    for (const g of near) {
      if (!startsAt) break;
      const t = toT(g.v, "start");
      if (await startsAt(t, texts[k + 1], texts[k + 2])) {
        hit = g;
        break;
      }
    }
    if (hit) cuts.push({ at: k + 1, v: hit.v });
  }
  const bounds = [...cuts, { at: texts.length, v: total }];
  const out = [];
  for (let s0 = 0; s0 < bounds.length - 1; s0++) {
    const { at: w0, v: v0 } = bounds[s0];
    const { at: w1, v: v1 } = bounds[s0 + 1];
    const ws = W.slice(w0, w1);
    const tot = ws.reduce((x, y) => x + y, 0) || 1;
    let v = v0;
    for (let k = w0; k < w1; k++) {
      const len = ((v1 - v0) * W[k]) / tot;
      out.push({ text: texts[k], start: toT(v, "start"), end: Math.max(toT(v, "start") + 0.05, toT(v + len, "end")) });
      v += len;
    }
  }
  return out;
}
// v4: word times by ear, for captions and the word highlight: Whisper listens to the whole clip
// once with its token timing (DTW; needs flash attention off) and the caption words are matched
// to what it hears. Words it didn't catch are placed between their neighbours. Kept per video.
async function heardTimed(videoPath, a, b) {
  a = Math.max(0, Math.round(a * 100) / 100);
  b = Math.round(b * 100) / 100;
  const file = silenceFile(videoPath).replace(/\.env$/, `-t2-${a.toFixed(2)}-${b.toFixed(2)}.json`);
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {}
  if (whisperCli === undefined) await heardIn(videoPath, a, 0.5); // finds whisper-cli
  const st = whisperStatus();
  if (!whisperCli || !st.model) return null;
  const tmp = path.join(SILENCE_DIR, `tmp-${uid()}`);
  await fsp.mkdir(tmp, { recursive: true });
  try {
    const wav = path.join(tmp, "c.wav");
    await run("ffmpeg", ["-y", "-v", "error", ...inputAt(videoPath, a, b - a + 0.3), "-ar", "16000", "-ac", "1", wav]);
    await run(whisperCli, ["-m", st.modelPath, "-f", wav, "-l", "auto", "-ojf", "-of", path.join(tmp, "c"), "-np", "-nfa", ...(dtwPreset(st.modelPath) ? ["-dtw", dtwPreset(st.modelPath)] : [])]);
    const j = JSON.parse(await fsp.readFile(path.join(tmp, "c.json"), "utf8"));
    const words = [];
    for (const seg of j.transcription || []) {
      for (const t of seg.tokens || []) {
        const tx = String(t.text || "");
        if (/^\[_/.test(tx) || !tx.trim()) continue;
        const at = Number.isFinite(t.t_dtw) && t.t_dtw >= 0 ? a + t.t_dtw / 100 : null;
        if (/^\s/.test(tx) || !words.length) words.push({ w: tx.trim(), t: at });
        else words[words.length - 1].w += tx.trim();
      }
    }
    const out = words.map((x) => ({ n: norm(x.w), t: x.t, w: x.w })).filter((x) => x.n && x.t !== null);
    await fsp.writeFile(file, JSON.stringify(out));
    return out;
  } catch {
    return null;
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
}
export async function timeByEar(videoPath, texts, a, b, padded = {}) {
  const heard = await heardTimed(videoPath, a, b);
  if (!heard || heard.length < 2) return null;
  const cw = texts.map(norm);
  // the caption words matched to the heard words, in order (longest common run of same words)
  const n = cw.length;
  const m = heard.length;
  const L = Array.from({ length: n + 1 }, () => new Int16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = cw[i] && sameWord(cw[i], heard[j].n) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const at = new Array(n).fill(null);
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (cw[i] && sameWord(cw[i], heard[j].n) && L[i][j] === L[i + 1][j + 1] + 1) {
      at[i] = heard[j].t - 0.05; // the token time is a moment into the word
      i++;
      j++;
    } else if (L[i + 1][j] >= L[i][j + 1]) i++;
    else j++;
  }
  const hits = at.filter((x) => x !== null).length;
  if (hits < Math.max(2, n * 0.5)) return null;
  // v4: a whole sentence of the subtitles at the clip's start / end that isn't heard in it (the
  // subtitle times put it inside, the voice says it outside): left out of the captions
  {
    const fh = at.findIndex((x) => x !== null);
    const lh = at.findLastIndex((x) => x !== null);
    const cutTail = lh < n - 2 && endsSentence(texts[lh]);
    const cutHead = fh >= 2 && endsSentence(texts[fh - 1]);
    if (cutTail || cutHead) return timeByEar(videoPath, texts.slice(cutHead ? fh : 0, cutTail ? lh + 1 : n), a, b, padded);
  }
  // words heard at the clip's start / end that the subtitle file left out ("And I'll" before
  // "add to it"): put in, as Whisper spells them (up to 3 each side)
  const firstHit = at.findIndex((x) => x !== null);
  const j0 = heard.findIndex((h) => Math.abs(h.t - 0.05 - at[firstHit]) < 0.005);
  if (!padded.pre && firstHit === 0 && j0 > 0) {
    const pre = heard.slice(Math.max(0, j0 - 3), j0).filter((h) => h.t >= a - 0.05 && h.w);
    if (pre.length) {
      const words = pre.map((h, k) => (k === 0 ? h.w.charAt(0).toUpperCase() + h.w.slice(1) : h.w));
      const low = texts[0].charAt(0).toLowerCase() + texts[0].slice(1);
      return timeByEar(videoPath, [...words, low, ...texts.slice(1)], a, b, { ...padded, pre: true });
    }
  }
  // and at its end: words still said in the clip after the last caption word (the clip runs on
  // into another sentence when its end couldn't be checked): captioned too, up to 14 words
  const lastHit = at.findLastIndex((x) => x !== null);
  const j1 = heard.findIndex((h) => Math.abs(h.t - 0.05 - at[lastHit]) < 0.005);
  if (!padded.post && lastHit === n - 1 && j1 >= 0 && j1 < m - 1) {
    const post = heard.slice(j1 + 1).filter((h) => h.t <= b - 0.15 && h.w).slice(0, 14);
    const cap = (w, k) => (k === 0 && endsSentence(texts[n - 1]) ? w.charAt(0).toUpperCase() + w.slice(1) : w);
    if (post.length) return timeByEar(videoPath, [...texts, ...post.map((h, k) => cap(h.w, k))], a, b, { ...padded, post: true });
  }
  // the rest between their neighbours (by length), in order, inside the clip
  const W = texts.map((w) => Math.max(2, norm(w).length + 1));
  let i = 0;
  while (i < n) {
    if (at[i] !== null) {
      i++;
      continue;
    }
    let j = i;
    while (j < n && at[j] === null) j++;
    const t0 = i > 0 ? at[i - 1] + 0.1 : a;
    const t1 = j < n ? at[j] : b - 0.2;
    const tot = W.slice(i, j).reduce((x, y) => x + y, 0) + (i > 0 ? W[i - 1] : 0);
    let acc = i > 0 ? W[i - 1] : 0;
    for (let k = i; k < j; k++) {
      at[k] = t0 + ((t1 - t0) * acc) / tot;
      acc += W[k];
    }
    i = j;
  }
  for (let k = 0; k < n; k++) at[k] = Math.max(a, Math.min(b - 0.05, at[k], ...(k ? [] : [Infinity])));
  for (let k = 1; k < n; k++) if (at[k] < at[k - 1] + 0.05) at[k] = at[k - 1] + 0.05;
  return texts.map((text, k) => ({ text, start: at[k], end: k + 1 < n ? Math.max(at[k] + 0.05, at[k + 1]) : Math.min(b, at[k] + Math.max(0.3, W[k] * 0.07)) }));
}
// a clip's start and end moved to where its first and last words are really said
export async function alignClip(p, sg, words, env, look) {
  const multi = sg.parts?.length >= 2;
  const a = multi ? sg.parts[0].start : sg.start;
  const b = multi ? sg.parts[sg.parts.length - 1].end : sg.end;
  const mid = (w) => (w.start + w.end) / 2;
  let i0 = words.findIndex((w) => mid(w) >= a);
  let i1 = words.length - 1;
  while (i1 >= 0 && mid(words[i1]) > b) i1--;
  if (i0 < 0 || i1 - i0 < 1) return { sg, moved: 0 };
  // a stray word of the sentence before / after (the edges were padded) is left out
  // (v4: also the start of the next sentence when it falls in the last 1.2 s: with no pause
  // between the sentences, the voice edge runs on into it; likewise the first 1.2 s)
  for (let k = i0; k < i1 - 2 && (k < i0 + 2 || words[k].end <= a + 1.2); k++) if (endsSentence(words[k].text)) i0 = k + 1;
  if (!endsSentence(words[i1].text))
    for (let k = i1 - 1; k > i0 + 2 && (k >= i1 - 2 || words[k + 1].start >= b - 1.2); k--)
      if (endsSentence(words[k].text)) {
        i1 = k;
        break;
      }
  const inside = words.slice(i0, i1 + 1).map((w) => w.text);
  if (inside.length < 2) return { sg, moved: 0 };
  const before = words.slice(Math.max(0, i0 - 3), i0).map((w) => w.text); // the end of what is said before
  const after = words.slice(i1 + 1, i1 + 4).map((w) => w.text); // the start of what is said after
  let start = a;
  let end = b;
  const c1 = await cutByEar(videoRef(p), env, look, a, inside.slice(0, 3), "start", before);
  if (c1 !== null) start = Math.max(0, c1);
  const c2 = await cutByEar(videoRef(p), env, look, b, inside.slice(-3), "end", after);
  if (c2 !== null) end = Math.min(p.duration || c2, c2);
  // an edge the check above couldn't settle (no pause between the sentences, or Whisper spells a
  // word differently: "1" / "one", "other" / "another"): Whisper listens a little past the edge,
  // the clip's first / last word is found among what it hears (loosely), and the cut goes between
  // that word and the one next to it, in the pause there or else just before the next word. This
  // moves the edge either way: later when the subtitle cut off the last word, earlier when the
  // clip ran on into the next sentence.
  let e1 = null;
  let e2 = null;
  if (c1 === null && env) e1 = await edgeByWords(videoRef(p), env, look, start, end, inside, "start");
  if (e1 !== null) start = Math.max(0, e1);
  if (c2 === null && env) e2 = await edgeByWords(videoRef(p), env, look, start, end, inside, "end");
  if (e2 !== null) end = Math.min(p.duration || e2, e2);
  // v4: a scene doesn't open on a reply or filler word ("Right.", "Yeah,", "You know, so"): the
  // cut moves to just before the next word (as Whisper hears it), and the captions drop them too
  let dropLead = 0;
  let dropHeard = "";
  if (!multi && env) {
    const f = await skipFillers(videoRef(p), env, look, start, end, inside);
    if (f) (start = f.start), (dropLead = f.drop), (dropHeard = f.heard);
  }
  const moved = Math.abs(start - a) + Math.abs(end - b);
  const w1 = c1 !== null || e1 !== null;
  const w2 = c2 !== null || e2 !== null;
  if (!(end > start + 0.5)) return { sg, moved: 0 };
  // v4: the captions: these words, timed by the voice (one-piece clips; the caption text
  // edited in the clip editor replaces the words when it is set)
  let capWords = sg.captionText ? sg.captionText.split(/\s+/).filter(Boolean) : inside.slice(dropLead);
  if (dropLead && sg.captionText) {
    capWords = capWords.slice(fillerLead(capWords));
    sg = { ...sg, captionText: capWords.join(" ") };
  }
  const startsAt = async (t, w1, w2) => {
    const h = await heardIn(videoRef(p), t - 0.03, 1.6);
    if (!h || !h.length) return false;
    const a1 = norm(w1 || "");
    const a2 = norm(w2 || "");
    return sameWord(h[0], a1) && (!a2 || h.length < 2 || sameWord(h[1], a2));
  };
  const sayTimed = multi ? null : (await timeByEar(videoRef(p), capWords, start, end)) || (await timeBySound(capWords, start, end, env, look, startsAt));
  if (sayTimed) sg = { ...sg, sayTimed };
  // a clip in several parts: each part's words timed by the voice on their own
  if (multi && !sg.captionText) {
    const parts = sg.parts.map((x, k) => ({ ...x, ...(k === 0 ? { start } : {}), ...(k === sg.parts.length - 1 ? { end } : {}) }));
    const timed = await timePartsByEar(videoRef(p), parts, words);
    if (timed) sg = { ...sg, sayTimed: timed };
  }
  const out = multi ? { ...sg, start, end, parts: sg.parts.map((x, k) => ({ ...x, ...(k === 0 ? { start } : {}), ...(k === sg.parts.length - 1 ? { end } : {}) })) } : { ...sg, start, end };
  return { sg: out, moved, heard: !!(w1 || w2), both: !!(w1 && w2), unsure: [...(w1 ? [] : ["start"]), ...(w2 ? [] : ["end"])], dropped: dropHeard };
}
// The words of each part (from the subtitles), timed where Whisper hears them in that part; null
// when no part could be heard. A part that couldn't be heard keeps its subtitle times.
export async function timePartsByEar(videoPath, parts, words) {
  const mid = (w) => (w.start + w.end) / 2;
  const out = [];
  let heard = 0;
  for (const x of parts) {
    const inside = words.filter((w) => mid(w) >= x.start && mid(w) <= x.end);
    if (!inside.length) continue;
    const t = inside.length >= 2 ? await timeByEar(videoPath, inside.map((w) => w.text), x.start, x.end) : null;
    if (t) {
      heard += 1;
      out.push(...t);
    } else out.push(...inside.map((w) => ({ text: w.text, start: Math.max(x.start, w.start), end: Math.min(x.end, w.end) })));
  }
  return heard ? out : null;
}

// v4: reply words count only with their punctuation ("Right." / "Yeah," and not "right now");
// the fillers at the very start of a scene count as they are ("You know, so ultimately…")
const REPLY_WORDS = new Set(["right", "yeah", "yes", "yep", "okay", "ok", "absolutely", "exactly", "sure", "correct", "true", "indeed", "no", "now", "well", "perfect", "great", "thanks"]);
const FILLERS = [["you", "know"], ["i", "mean"], ["so"], ["and"], ["um"], ["uh"], ["erm"]];
function fillerLead(texts) {
  let k = 0;
  for (let guard = 0; guard < 4 && k < texts.length; guard++) {
    const w = norm(String(texts[k] || ""));
    if (REPLY_WORDS.has(w) && /[.,!?;:\u2014\u2013-]["'\u201d\u2019)]*$/.test(String(texts[k]))) {
      k += 1;
      continue;
    }
    const f = FILLERS.find((x) => x.every((y, j) => norm(String(texts[k + j] || "")) === y));
    if (!f) break;
    k += f.length;
  }
  return texts.length - k >= 4 ? k : 0; // a real sentence is left after them
}
// the new start just before the first real word: null when Whisper doesn't hear the fillers
// and the words after them at the start, in order
async function skipFillers(videoPath, env, look, start, end, inside) {
  // what Whisper hears from the start (a "Right." the subtitles leave out is heard here)
  // (the whole clip: Whisper leaves out a short "Right." when it hears only a few seconds)
  const h = await heardTimed(videoPath, start, end);
  if (!h || h.length < 3) return null;
  const hs = h.slice(Math.max(0, h.findIndex((x) => x.t >= start + 0.02)));
  if (hs.length && hs[0].t > start + 3) return null;
  const k = fillerLead(hs.map((x) => x.w));
  if (!k || hs.length < k + 2) return null;
  const prev = hs[k - 1];
  const t = hs[k].t - 0.05; // the token time is a moment into the word
  const g = pausesNear(env, prev.t + 0.1, t, look).filter((x) => x[1] - x[0] >= 0.05).sort((x, y) => y[1] - y[0] - (x[1] - x[0]))[0];
  const at = g ? g[1] - Math.min(EDGE_LEAD, Math.max(0.02, g[1] - g[0] - 0.02)) : Math.max(prev.t + 0.15, t - 0.15);
  if (!(at > start + 0.1 && at - start < 3)) return null;
  return { start: at, drop: fillerLead(inside), heard: hs.slice(0, k).map((x) => x.w).join(" ") };
}
// v4: words that count as the same when finding a clip's edge word: Whisper's spelling slips,
// numbers as figures or words ("1" / "one"), and a word with a short extra front ("other" /
// "another", "cause" / "because")
const NUMS = "zero one two three four five six seven eight nine ten eleven twelve".split(" ");
const numWord = (w) => (/^\d+$/.test(w) && NUMS[+w] ? NUMS[+w] : w);
const likeWord = (a, b) => {
  a = numWord(a);
  b = numWord(b);
  if (!a || !b) return false;
  if (sameWord(a, b)) return true;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  return s.length >= 4 && l.length - s.length <= 3 && (l.endsWith(s) || l.startsWith(s));
};
// v4: a clip edge by Whisper's word times: null when the edge word isn't found clearly
async function edgeByWords(videoPath, env, look, start, end, inside, side) {
  const K = Math.min(5, inside.length);
  const want = (side === "start" ? inside.slice(0, K) : inside.slice(-K)).map(norm).filter(Boolean);
  if (want.length < 2) return null;
  const h = side === "start" ? await heardTimed(videoPath, Math.max(0, start - 1.5), Math.min(end, start + 7)) : await heardTimed(videoPath, Math.max(start, end - 7), end + 1.5);
  if (!h || h.length < 3) return null;
  // the edge words matched to what is heard, in order (longest common run), from the clip's edge
  // inwards: the start's words from the front, the end's from the back (so a word said again
  // earlier isn't taken)
  const n = want.length;
  const m = h.length;
  const W = side === "start" ? want : [...want].reverse();
  const H = side === "start" ? h.map((x) => x.n) : h.map((x) => x.n).reverse();
  const L = Array.from({ length: n + 1 }, () => new Int16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = likeWord(W[i], H[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  let first = null;
  let hits = 0;
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (likeWord(W[i], H[j]) && L[i][j] === L[i + 1][j + 1] + 1) {
      if (!first) first = [i, j];
      hits++;
      i++;
      j++;
    } else if (L[i + 1][j] >= L[i][j + 1]) i++;
    else j++;
  }
  if (hits < 2 || first[0] > 1) return null;
  // the clip's own edge word among the heard ones (at most 1 edge word missed)
  // (when that missed word would be across a sentence end heard by Whisper, it isn't said here)
  const at = (r) => (side === "start" ? r : m - 1 - r);
  let jr = first[1] - first[0];
  if (jr < 0) return null;
  if (first[0] === 1 && /[.?!]["'”’)\]]*$/.test(h[side === "start" ? at(jr) : at(first[1])].w)) jr = first[1];
  const j = at(jr);
  const thr = (g) => g[1] - g[0] >= 0.05;
  let out;
  if (side === "start") {
    const t = h[j].t - 0.05; // the token time is a moment into the word
    const prev = h[j - 1];
    const g = pausesNear(env, prev ? prev.t + 0.05 : t - 0.8, t, look).filter(thr).sort((x, y) => y[1] - y[0] - (x[1] - x[0]))[0];
    if (g) out = g[1] - Math.min(EDGE_LEAD, Math.max(0.02, g[1] - g[0] - 0.02));
    else out = prev ? Math.max(prev.t + 0.1, t - 0.15) : t - 0.15;
  } else {
    const t = h[j].t;
    const next = h[j + 1];
    // (a dip inside the word itself, "licen-sing", isn't its end: the token time is partway in)
    const g = pausesNear(env, t, next ? next.t - 0.05 : t + 1.0, look).filter((x) => thr(x) && x[0] >= t + 0.1).sort((x, y) => y[1] - y[0] - (x[1] - x[0]))[0];
    if (g) out = g[0] + Math.min(EDGE_TAIL, Math.max(0.02, g[1] - g[0] - 0.02));
    else if (next) out = Math.max(t + 0.15, next.t - 0.15);
    else return null;
  }
  // only a nearby correction: a bigger jump is a mismatch
  const was = side === "start" ? start : end;
  return Math.abs(out - was) <= 1.6 ? out : null;
}
// The last sentence end inside [a, b] (at least 2 s after a), for trimming a long scene without
// cutting a sentence; null when there is none.
export function lastSentenceEndIn(words, a, b) {
  let best = null;
  for (let k = 0; k < words.length; k++) {
    const w = words[k];
    if (w.end > b) break;
    if (w.start >= a + 2 && endsSentence(w.text)) best = Math.min(w.end + 0.25, words[k + 1] ? words[k + 1].start + 0.03 : Infinity);
  }
  return best;
}

// ---------- v4: pauses (silence) ----------
// The video's loudness is measured once, every 10 ms, and kept per video (workspace/silence).
// The pauses are then found in it for any clip and setting with no new scan: runs quieter than
// the level, longer than silenceMin. The automatic level is set per clip, from that stretch's
// own background and speech levels (rooms and microphones differ across a talk).
const SILENCE_DIR = path.join(WORKSPACE, "silence");
const STEP = 0.01;
function silenceFile(v) {
  // several videos: the key of each, joined (one video: the same key as before)
  const stamp = refFiles(v).map((f) => {
    let size = 0;
    let mtime = 0;
    try {
      const st = fs.statSync(f);
      size = st.size;
      mtime = Math.round(st.mtimeMs);
    } catch {}
    // the file's time is part of the key: a video replaced by another of the same size is measured again
    return `${f}|${size}|${mtime}`;
  }).join("+");
  return path.join(SILENCE_DIR, `${crypto.createHash("sha1").update(stamp).digest("hex").slice(0, 16)}.env`);
}
const envs = new Map();
// the loudness envelope (dB, one value per 10 ms) when the video was measured already, else null
export function cachedSilence(p) {
  const v = videoRef(p);
  if (typeof v !== "string") {
    // several videos: each measured on its own, put one after another on the timeline
    const each = v.parts.map((x) => cachedSilence({ videoPath: x.path }));
    return each.every(Boolean) ? stitchEnvs(v, each) : null;
  }
  const f = silenceFile(v);
  if (envs.has(f)) return envs.get(f);
  try {
    const buf = fs.readFileSync(f);
    const env = { db: new Int8Array(buf.buffer, buf.byteOffset, buf.length) };
    envs.set(f, env);
    return env;
  } catch {
    return null;
  }
}
const scanning = new Map();
// several videos: their envelopes one after another, each exactly as long as its video
function stitchEnvs(v, each) {
  const f = silenceFile(v);
  if (envs.has(f)) return envs.get(f);
  const lens = v.parts.map((x) => Math.round(x.duration / STEP));
  const db = new Int8Array(lens.reduce((a, n) => a + n, 0)).fill(-100);
  let at = 0;
  v.parts.forEach((x, i) => {
    db.set(each[i].db.subarray(0, lens[i]), at);
    at += lens[i];
  });
  const env = { db };
  envs.set(f, env);
  return env;
}
export async function silenceMap(p, look, update = () => {}) {
  const have = cachedSilence(p);
  if (have) return have;
  const v = videoRef(p);
  if (typeof v !== "string") {
    const each = [];
    for (const x of v.parts) each.push(await silenceMap({ videoPath: x.path }, look, update));
    return stitchEnvs(v, each);
  }
  const f = silenceFile(v);
  if (!scanning.has(f)) {
    update({ step: "Measuring the sound, to find the pauses" });
    scanning.set(f, new Promise((resolve, reject) => {
      const per = 80; // 8000 samples a second: 80 per 10 ms
      const pr = spawn("ffmpeg", ["-v", "error", "-i", v, "-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", "-"], { stdio: ["ignore", "pipe", "pipe"] });
      const out = [];
      let sum = 0;
      let n = 0;
      let carry = Buffer.alloc(0);
      pr.stdout.on("data", (d) => {
        const b = carry.length ? Buffer.concat([carry, d]) : d;
        const whole = b.length - (b.length % 2);
        for (let i = 0; i < whole; i += 2) {
          const v = b.readInt16LE(i) / 32768;
          sum += v * v;
          if (++n === per) {
            out.push(Math.max(-100, Math.min(0, Math.round(10 * Math.log10(sum / per + 1e-12)))));
            sum = 0;
            n = 0;
          }
        }
        carry = b.subarray(whole);
      });
      pr.on("error", reject);
      pr.on("close", async (code) => {
        if (code !== 0) return reject(new Error(`ffmpeg exited ${code}`));
        const db = Int8Array.from(out);
        await fsp.mkdir(SILENCE_DIR, { recursive: true });
        await fsp.writeFile(f, Buffer.from(db.buffer));
        const env = { db };
        envs.set(f, env);
        resolve(env);
      });
    }).finally(() => scanning.delete(f)));
  }
  return scanning.get(f);
}
// the level below which [a, b] counts as silent: the one set, or automatic: 45% of the way from
// the stretch's background level (its quietest 10%) up to its speech level (its loudest 30%)
export function silenceLevel(env, a, b, look) {
  if (look.silenceDb) return look.silenceDb;
  const i0 = Math.max(0, Math.floor((a - 5) / STEP));
  const i1 = Math.min(env.db.length, Math.ceil((b + 5) / STEP));
  const v = Array.from(env.db.subarray(i0, i1)).sort((x, y) => x - y);
  if (v.length < 50) return -40;
  const floor = v[Math.floor(v.length * 0.1)];
  const speech = v[Math.floor(v.length * 0.7)];
  return Math.round(Math.max(-60, Math.min(-20, floor + 0.45 * (speech - floor))));
}
// the silent runs in [a, b]: [start, end] in seconds (a blip under 30 ms inside a pause, a
// click or breath, doesn't break it)
function silencesIn(env, a, b, look) {
  const thr = silenceLevel(env, a, b, look);
  const i0 = Math.max(0, Math.floor(a / STEP));
  const i1 = Math.min(env.db.length, Math.ceil(b / STEP));
  const runs = [];
  let open = -1;
  for (let i = i0; i <= i1; i++) {
    const quiet = i < i1 && env.db[i] < thr;
    if (quiet && open < 0) open = i;
    if (!quiet && open >= 0) {
      const prev = runs[runs.length - 1];
      if (prev && open - prev[1] <= 3) prev[1] = i;
      else runs.push([open, i]);
      open = -1;
    }
  }
  return runs.map(([x, y]) => [x * STEP, y * STEP]);
}
// What plays of [a, b] with the pauses taken out: the spoken pieces, each with silencePad kept
// before and after its words. A pause shorter than silenceMin stays (it is part of the speech).
const EDGE_TAIL = 0.25; // kept after the clip's last word
const EDGE_LEAD = 0.1; // kept before its first word
export function keepPieces(a, b, env, look) {
  if (!env || b - a < 0.2) return [{ start: a, end: b }];
  const pad = look.silencePad ?? 0.04;
  const min = look.silenceMin ?? 0.15;
  let keep = [{ start: a, end: b }];
  for (const [s0, s1] of silencesIn(env, a, b, look)) {
    const gs = Math.max(a, s0);
    const ge = Math.min(b, s1);
    if (ge - gs < min) continue;
    // at the clip's own start and end a little more is kept (a breath before the first word,
    // the last word's fading tail after it): the clip's sound fades in / out there, and a scene
    // change must never clip the last word
    const cutA = gs <= a + 0.001 ? a : gs + (ge >= b - 0.001 ? EDGE_TAIL : pad);
    const cutB = ge >= b - 0.001 ? b : ge - (gs <= a + 0.001 ? EDGE_LEAD : pad);
    if (cutB - cutA < 0.02) continue;
    keep = keep.flatMap((r) => (cutB <= r.start || cutA >= r.end ? [r] : [{ start: r.start, end: Math.min(r.end, cutA) }, { start: Math.max(r.start, cutB), end: r.end }])).filter((r) => r.end - r.start >= 0.06);
  }
  return keep.length ? keep : [{ start: a, end: b }];
}
const piecesLength = (l) => l.reduce((t, r) => t + r.end - r.start, 0);
// how long a line or scene plays (its parts, minus the pauses when they are removed)
export function playLength(x, look, silences) {
  const ranges = x.parts?.length >= 2 ? x.parts : [{ start: x.start, end: x.end }];
  if (!look?.tighten || !silences) return ranges.reduce((t, r) => t + r.end - r.start, 0);
  return ranges.reduce((t, r) => t + piecesLength(keepPieces(r.start, r.end, silences, look)), 0);
}
// Where a line is said: the run of subtitle words that best matches it (word overlap, in
// order), with its start and end in the video. null when nothing matches well enough.
export function matchQuote(text, cues) {
  const q = String(text || "").split(/\s+/).map(norm).filter(Boolean);
  if (q.length < 2 || !cues.length) return null;
  const words = cues.flatMap((c) => timeWords(c.text, c.start, c.end)).map((w) => ({ ...w, n: norm(w.text) })).filter((w) => w.n);
  const want = {};
  for (const w of q) want[w] = (want[w] || 0) + 1;
  let best = null;
  const maxLen = Math.ceil(q.length * 1.5) + 2;
  for (let i = 0; i < words.length; i++) {
    if (!want[words[i].n]) continue;
    const have = {};
    let hit = 0;
    for (let j = i; j < Math.min(words.length, i + maxLen); j++) {
      const n = words[j].n;
      if ((have[n] || 0) < (want[n] || 0)) hit += 1;
      have[n] = (have[n] || 0) + 1;
      if (!want[n]) continue;
      const len = j - i + 1;
      const f1 = (2 * hit) / (q.length + len);
      // on a tie, the run that starts and ends with the line's own first and last words
      const rank = f1 + (words[i].n === q[0] ? 0.002 : 0) + (n === q[q.length - 1] ? 0.002 : 0);
      if (!best || rank > best.rank + 1e-9) best = { f1, rank, i, j };
    }
  }
  if (!best || best.f1 < 0.55) return null;
  return { start: Math.max(0, words[best.i].start - 0.12), end: words[best.j].end + 0.25, score: Math.round(best.f1 * 100) / 100 };
}
// Are the subtitles in step with the sound? (sync.js) Subtitles made by Whisper from this video
// are; a file from elsewhere (another release, a cut intro) can be seconds or minutes off, and
// then every clip lands on the wrong words. Returns { info, text }: `text` is the subtitles
// moved into step when the check is sure (null otherwise).
export async function syncTranscript(p, update = () => {}) {
  // several videos: each video's subtitles are its own (a single offset can't fit them all)
  if (!p.srtText || /^whisper/i.test(p.subtitlesName || "") || typeof videoRef(p) !== "string" || !fs.existsSync(p.videoPath)) return null;
  const cues = parseSrt(p.srtText);
  update({ step: "Checking the subtitles' timing against the sound" });
  const segs = await vadSegments(p.videoPath).catch(() => null);
  const sound = segs ? { segs, seconds: p.duration } : { db: (await silenceMap(p, {}, update)).db };
  const r = findOffset(cues, sound);
  if (!r) return null;
  const info = { ...r, by: segs ? "vad" : "level", at: new Date().toISOString() };
  if (!r.trusted || Math.abs(r.offset) < 0.3) {
    update({ log: r.trusted ? "Subtitles are in step with the sound." : `Couldn't tell for sure whether the subtitles are in step with the sound (lift ${r.lift}); kept as they are.` });
    return { info: { ...info, applied: 0 }, text: null };
  }
  update({ log: `The subtitles were ${Math.abs(r.offset).toFixed(1)} s ${r.offset < 0 ? "late" : "early"} (the same in every third of the video): moved into step.` });
  return { info: { ...info, applied: r.offset }, text: shiftedSrt(cues, r.offset) };
}

// Does [start, end] hold the words the AI quoted for it? "ok" when the quote is found there (or
// there is no quote to check), "moved" with the stretch where the quote is said elsewhere (the
// same length, starting there), "missing" when the quote is nowhere in the transcript.
export function checkQuote(quote, start, end, cues) {
  const words = String(quote || "").split(/\s+/).filter(Boolean);
  if (words.length < 4 || !cues?.length) return { status: "ok", start, end };
  const near = cues.filter((c) => c.end > start - 3 && c.start < end + 3);
  const here = matchQuote(quote, near);
  if (here && here.start < end && here.end > start - 1) return { status: "ok", start, end };
  const there = matchQuote(quote, cues);
  if (!there) return { status: "missing", start, end };
  const s = Math.max(0, there.start);
  return { status: "moved", start: s, end: s + Math.max(end - start, there.end - there.start), score: there.score };
}

// Every line with where it was found, and which ones play: Bold first, then Fresh, then
// Insightful (each kind in the order given), while they fit in quoteMax seconds.
export function placeQuotes(quotes, cues, max, look = {}, silences = null, sources = null) {
  const words = cues.flatMap((c) => timeWords(c.text, c.start, c.end));
  // several videos: a Signal is looked for only in its own video's lines
  const byVideo = new Map();
  const cuesOf = (q) => {
    const src = q.source && sources?.length > 1 ? sources.find((x) => x.id === q.source) : null;
    if (!src) return cues;
    if (!byVideo.has(src.id)) byVideo.set(src.id, cuesWithin(cues, src));
    return byVideo.get(src.id);
  };
  // the subtitle words said between two times (a word counts when its middle is inside)
  const said = (a, b) => words.filter((w) => (w.start + w.end) / 2 >= a && (w.start + w.end) / 2 <= b).map((w) => w.text).join(" ");
  const found = quotes.map((q) => {
    if (q.parts?.length >= 2) {
      // cut together by hand: those pieces, their words joined
      const pt = q.parts;
      return { ...q, start: pt[0].start, end: pt[pt.length - 1].end, edited: true, score: 1, said: pt.map((x) => said(x.start, x.end)).filter(Boolean).join(" … ") };
    }
    const hand = !q.refined && q.start !== null && q.end !== null && q.end > q.start + 0.3;
    const m = q.refined ? matchQuote(q.refined, cuesOf(q)) : hand ? { start: q.start, end: q.end, score: 1 } : (q.text && matchQuote(q.text, cuesOf(q))) || null;
    // v4: found from its words: on to the end of the sentence (never cut mid-sentence)
    let finish = null;
    if (m && !hand && look.wholeSentences !== false) {
      const e = sentenceEndAt(words, m.end - 0.25);
      const was = m.end;
      m.end = e.end; // (also when the line already ends a sentence: never into the next one)
      const b0 = sentenceStartAt(words, m.start + 0.12);
      m.start = b0.start;
      finish = { added: Math.max(0, Math.round((m.end - was) * 10) / 10), before: Math.round(b0.added * 10) / 10, unsure: e.unsure || b0.unsure, last: e.last };
    }
    if (m && !hand && silences) Object.assign(m, voiceEdges(silences, m.start, m.end, look));
    const at = m ? { start: m.start, end: m.end } : { start: null, end: null };
    return { ...q, ...at, finish, edited: !!q.refined || hand, score: m?.score || 0, said: at.start === null ? "" : said(at.start, at.end) };
  });
  let used = 0;
  for (const q of found) q.len = q.start === null ? 0 : Math.round(playLength(q, look, silences) * 10) / 10;
  for (const k of TAGS) {
    for (const q of found.filter((x) => x.kind === k)) {
      const d = q.start === null || q.off ? 0 : playLength(q, look, silences);
      q.use = d > 0 && used + d <= max + 0.01;
      if (q.use) used += d;
    }
  }
  return { quotes: found, seconds: Math.round(used * 10) / 10, tightened: !!(look.tighten && silences) };
}
// v3: a scene or line made of several parts of the video played back to back (hard cuts),
// to leave out what's said in between. In time order, not overlapping, each at least 0.5 s.
// Fewer than 2 parts = one plain range.
export function tidyParts(parts, total = Infinity) {
  if (!Array.isArray(parts)) return [];
  const out = parts
    .map((x) => ({ start: Math.max(0, Math.min(total, Number(x?.start))), end: Math.max(0, Math.min(total, Number(x?.end))) }))
    .filter((x) => Number.isFinite(x.start) && Number.isFinite(x.end) && x.end >= x.start + 0.5)
    .sort((a, b) => a.start - b.start)
    .reduce((l, x) => (l.length && x.start < l[l.length - 1].end ? (l[l.length - 1].end = Math.max(l[l.length - 1].end, x.end), l) : [...l, x]), [])
    .slice(0, 8);
  return out.length >= 2 ? out : [];
}
export const partsLength = (x) => (x.parts?.length >= 2 ? x.parts.reduce((a, p) => a + p.end - p.start, 0) : x.end - x.start);
// v3: the times a list of lines uses (each part of a line cut into parts)
export function usedRanges(items) {
  return items.flatMap((q) => (q.parts?.length >= 2 ? q.parts : [{ start: q.start, end: q.end }])).filter((r) => r.start !== null && r.end > r.start);
}
// v3: a scene with the times already used (by the lines, or by an earlier scene) taken out.
// What's left: its parts outside those times (each at least 1.5 s), or null when too little is
// left (under 2.5 s in all). No moment plays twice.
export function clearOf(seg, ranges) {
  const pieces = (seg.parts?.length >= 2 ? seg.parts : [{ start: seg.start, end: seg.end }]).flatMap((pc) => {
    let out = [pc];
    for (const r of ranges) out = out.flatMap((x) => (r.end <= x.start || r.start >= x.end ? [x] : [{ start: x.start, end: r.start }, { start: r.end, end: x.end }]));
    return out.filter((x) => x.end - x.start >= 1.5);
  });
  const len = pieces.reduce((a, x) => a + x.end - x.start, 0);
  if (len < 2.5) return null;
  const same = pieces.length === (seg.parts?.length >= 2 ? seg.parts.length : 1) && pieces.every((x, k) => {
    const o = seg.parts?.length >= 2 ? seg.parts[k] : seg;
    return Math.abs(x.start - o.start) < 0.01 && Math.abs(x.end - o.end) < 0.01;
  });
  if (same) return seg;
  return pieces.length >= 2 ? { ...seg, parts: pieces, start: pieces[0].start, end: pieces[pieces.length - 1].end, captionText: "" } : { ...seg, parts: [], start: pieces[0].start, end: pieces[0].end, captionText: "" };
}

// a scene or line as the pieces that play: one per part (the later ones marked as continuing)
function playPieces(seg) {
  if (!(seg.parts?.length >= 2)) return [seg];
  return seg.parts.map((x, k) => ({ ...seg, start: x.start, end: x.end, parts: [], captionText: "", cont: k > 0, more: k < seg.parts.length - 1 }));
}

function segment(s = {}, total = Infinity) {
  const parts = tidyParts(s.parts, total);
  const start = parts.length ? parts[0].start : Math.max(0, Math.min(total, Number(s.start) || 0));
  const end = parts.length ? parts[parts.length - 1].end : Math.max(start + 0.5, Math.min(total, Number(s.end) || start + 5));
  return {
    id: s.id || uid(),
    start,
    end,
    parts,
    flag: s.flag || undefined,
    audio: s.audio === "voice" ? "voice" : "clip",
    voiceText: String(s.voiceText || "").slice(0, 2000),
    speaker: String(s.speaker || "").replace(/\s+/g, " ").trim().slice(0, 160),
    note: String(s.note || "").slice(0, 300),
    // captions corrected in the clip editor, one line per transcript line ("" = the transcript)
    captionText: String(s.captionText || "").replace(/\r/g, "").slice(0, 6000),
    // v4: where the speaker is, clicked by hand (0-1 across / down the frame); the camera stays there
    focus: (() => {
  const f = s.focus;
  if (!f || typeof f !== "object" || !Number.isFinite(Number(f.x))) return undefined;
  return { x: Math.max(0, Math.min(1, Number(f.x))), y: Math.max(0, Math.min(1, Number(f.y) || 0.5)) };
})(),
  };
}

export function tidyShort(short = {}, total = Infinity) {
  const look = { ...DEFAULT_LOOK, ...(short.look || {}) };
  look.underVoice = Math.max(0, Math.min(1, Number(look.underVoice)));
  look.voiceSpeed = Math.max(-20, Math.min(60, Number(look.voiceSpeed) || 0));
  look.strapSeconds = Math.max(2, Math.min(10, Number(look.strapSeconds) || 4.5));
  look.resolution = SIZES[look.resolution] ? Number(look.resolution) : 1080;
  if (!ASPECTS[look.aspect]) look.aspect = "9:16";
  // v4: the shapes one click on Make the Short makes (each its own video); empty: just look.aspect
  look.makeAspects = [...new Set((Array.isArray(look.makeAspects) ? look.makeAspects : []).filter((a) => ASPECTS[a]))];
  look.music = look.music !== false;
  look.introCards = look.introCards !== false;
  look.outroCards = look.outroCards !== false;
  if (!["none", "color", "pop", "bounce", "box", "karaoke"].includes(look.wordHighlight)) look.wordHighlight = "none";
  if (!/^#[0-9a-f]{6}$/i.test(look.highlightColor || "")) look.highlightColor = "#FFD400";
  look.captionWords = look.captionWords === true;
  if (!/^#[0-9a-f]{6}$/i.test(look.unsaidColor || "")) look.unsaidColor = "";
  if (!["style", "box", "none"].includes(look.captionBg)) look.captionBg = "style";
  if (!/^#[0-9a-f]{6}$/i.test(look.captionBgColor || "")) look.captionBgColor = "";
  look.captionBgOpacity = look.captionBgOpacity === null || look.captionBgOpacity === undefined || look.captionBgOpacity === "" || !Number.isFinite(Number(look.captionBgOpacity)) ? null : Math.max(0, Math.min(100, Math.round(Number(look.captionBgOpacity))));
  look.captionPos = Math.max(0, Math.min(90, Math.round(Number(look.captionPos) || 0)));
  if (look.captionPos && look.captionPos < 10) look.captionPos = 10;
  look.captionScale = Math.max(50, Math.min(180, Math.round(Number(look.captionScale) || 100)));
  look.captionFont = typeof look.captionFont === "string" ? look.captionFont.replace(/[,\n\r]/g, "").slice(0, 60) : "";
  if (!/^#[0-9a-f]{6}$/i.test(look.captionColor || "")) look.captionColor = "";
  if (!/^#[0-9a-f]{6}$/i.test(look.closerBgColor || "")) look.closerBgColor = "";
  if (!["auto", ...MUSIC_MOODS, "file", "lib"].includes(look.musicMood)) look.musicMood = "auto";
  look.musicFile = assetRef(look.musicFile);
  look.musicVolume = Math.max(0, Math.min(1, Number.isFinite(Number(look.musicVolume)) ? Number(look.musicVolume) : 0.35));
  look.loudness = look.loudness === 0 || look.loudness === "off" ? 0 : num(look.loudness, -14, -24, -9);
  look.voiceLevel = look.voiceLevel !== false;
  look.calmCamera = look.calmCamera !== false;
  look.faceId = look.faceId !== false;
  look.beatSync = look.beatSync !== false;
  look.cutOnBeat = look.cutOnBeat === true;
  look.punchLines = look.punchLines === true;
  look.coldOpen = look.coldOpen === true;
  look.pushIn = look.pushIn === true;
  look.sfx = look.sfx === true;
  if (!["speaker", "full", "crop", "split"].includes(look.framing)) look.framing = "speaker";
  if (!["auto", "minimal", "wire", "red", "business", "corporate", "terminal", "exec", "doc", "kinetic"].includes(look.strapStyle)) look.strapStyle = "auto";
  if (!["every", "change"].includes(look.strapWhen)) look.strapWhen = "every";
  for (const k of ["openerShow", "closerShow"]) if (!["reveal", "montage", "both"].includes(look[k])) look[k] = "reveal";
  if (!["bl", "br", "tl", "tr"].includes(look.strapPos)) look.strapPos = "bl";
  look.strapHeight = Number(look.strapHeight) ? Math.max(5, Math.min(90, Math.round(Number(look.strapHeight)))) : 0;
  look.linesLogo = assetRef(look.linesLogo);
  if (!["s", "m", "l"].includes(look.linesLogoSize)) look.linesLogoSize = "m";
  look.sceneMax = Math.max(4, Math.min(30, Number(look.sceneMax) || 12));
  if (!["insights", "summary"].includes(look.pickMode)) look.pickMode = "insights";
  look.pickSeconds = Math.max(15, Math.min(180, Number(look.pickSeconds) || 45));
  look.quoteMax = Math.max(5, Math.min(120, Math.round((Number(look.quoteMax) || 20) / 5) * 5));
  look.wholeSentences = look.wholeSentences !== false;
  look.wordTimes = look.wordTimes !== false;
  look.tighten = look.tighten !== false;
  look.silenceDb = Number(look.silenceDb) ? Math.max(-70, Math.min(-15, Math.round(Number(look.silenceDb)))) : 0;
  look.silenceMin = Math.max(0.05, Math.min(1.5, Number(look.silenceMin) || 0.15));
  look.silencePad = Math.max(0.01, Math.min(0.2, Number(look.silencePad) || 0.04));
  look.flags = Object.fromEntries(TAGS.map((k) => {
    const f = { ...FLAG_DEFAULT[k], ...((look.flags || {})[k] || {}) };
    return [k, { text: String(f.text || "").slice(0, 24) || FLAG_DEFAULT[k].text, color: /^#[0-9a-f]{6}$/i.test(f.color) ? f.color : FLAG_DEFAULT[k].color, ink: /^#[0-9a-f]{6}$/i.test(f.ink) ? f.ink : "#FFFFFF" }];
  }));
  look.musicLib = path.basename(String(look.musicLib || ""));
  if (!STYLES.some((x) => x.id === look.style)) look.style = "wire";
  if (!/^#[0-9a-f]{6}$/i.test(look.brandColor || "")) look.brandColor = "";
  look.parts = Object.fromEntries(Object.entries(look.parts || {}).filter(([k, v]) => ["opener", "closer", "ticker", "headline", "statPop"].includes(k) ? typeof v === "boolean" : k === "bug" && ["dateline", "live", "logo", "none"].includes(v)));
  for (const k of ["eventLogo", "endLogo"]) look[k] = assetRef(look[k]);
  for (const [k, n] of [["openerTitle", 120], ["dateline", 60], ["event", 80], ["label", 30], ["tickerText", 400], ["endText", 80], ["endSub", 80]]) look[k] = String(look[k] ?? "").slice(0, n);
  if (!["auto", "wipe", "pop", "slide", "rise", "fade"].includes(look.logoAnim)) look.logoAnim = "auto";
  if (!["auto", "cut", "line", "lines", "slide", "flash", "dip"].includes(look.transition)) look.transition = "auto";
  // a transition for one cut, keyed by the piece after it (clip / line id, intro:k, outro:k, speakers, closer)
  look.cutTransitions = Object.fromEntries(
    Object.entries(look.cutTransitions && typeof look.cutTransitions === "object" ? look.cutTransitions : {})
      .filter(([k, v]) => /^[\w:.-]{1,40}$/.test(k) && ["cut", "line", "lines", "slide", "flash", "dip"].includes(v))
      .slice(0, 200),
  );
  if (look.zoom !== "auto") look.zoom = Math.max(1, Math.min(3, Number(look.zoom) || 1));
  return {
    title: String(short.title || "").slice(0, 120),
    intro: (short.intro || []).slice(0, 6).map(card),
    quotes: (short.quotes || []).slice(0, 120).map(quote),
    // the last "Check speakers": per line / scene id, where the speaker sits and their voice
    speakerCheck: tidyCheck(short.speakerCheck),
    speakersCard: tidySpeakersCard(short.speakersCard),
    segments: (short.segments || []).slice(0, MAX_SCENES).map((s) => segment(s, total)),
    outro: (short.outro || []).slice(0, 6).map(card),
    look,
  };
}

// ---------- projects on disk ----------

// v4: your defaults. The last settings you used (Look and sound, logos and motion, opener,
// closer, pauses, captions, name strap) are kept in workspace/signals1-defaults/, with a copy of
// every logo / music file they use, and each new project starts with them (and its own copy).
const NOT_DEFAULT = ["openerTitle", "dateline", "event", "tickerText"]; // this video's own text
const DEFAULT_FILES = ["eventLogo", "endLogo", "linesLogo", "musicFile"];

export function createShortsStore(root) {
  fs.mkdirSync(root, { recursive: true });
  const dirOf = (id) => path.join(root, path.basename(String(id)));
  const fileOf = (id) => path.join(dirOf(id), "project.json");
  const defDir = path.join(path.dirname(root), "signals1-defaults");
  const defFile = path.join(defDir, "defaults.json");
  // Signals v1 starts from your v5 defaults (settings, logos, music), once: the logos are copied over and
  // any you hadn't set in Signals v1 yet are filled in. After that Signals v1 keeps its own defaults.
  (function seedFromV5() {
    try {
      const v5Dir = path.join(path.dirname(root), "shorts5-defaults");
      const v5 = JSON.parse(fs.readFileSync(path.join(v5Dir, "defaults.json"), "utf8"));
      let own = null;
      try { own = JSON.parse(fs.readFileSync(defFile, "utf8")); } catch {}
      if (own?.seededFromV5) return;
      const look = { ...(v5.look || {}), ...Object.fromEntries(Object.entries(own?.look || {}).filter(([k, v]) => !DEFAULT_FILES.includes(k) || v)) };
      fs.mkdirSync(path.join(defDir, "assets"), { recursive: true });
      for (const k of DEFAULT_FILES) {
        if (own?.look?.[k]) continue; // set in Signals v1 already
        const rel = v5.look?.[k];
        const src = rel && path.join(v5Dir, "assets", path.basename(rel));
        if (!src || !fs.existsSync(src)) { look[k] = ""; continue; }
        const dst = path.join(defDir, "assets", path.basename(rel));
        if (!fs.existsSync(dst)) fs.copyFileSync(src, dst);
        look[k] = `assets/${path.basename(rel)}`;
      }
      fs.writeFileSync(defFile, JSON.stringify({ from: "shorts5-defaults", savedAt: new Date().toISOString(), seededFromV5: true, look }, null, 2));
    } catch {
      // no v5 defaults: nothing to bring over
    }
  })();
  function readDefaults() {
    try {
      return JSON.parse(fs.readFileSync(defFile, "utf8"));
    } catch {
      return null;
    }
  }
  // keep this project's settings as the defaults, copying its logos into the defaults folder
  function saveDefaults(id, look) {
    try {
      const keep = Object.fromEntries(Object.entries(look || {}).filter(([k]) => !NOT_DEFAULT.includes(k)));
      fs.mkdirSync(path.join(defDir, "assets"), { recursive: true });
      for (const k of DEFAULT_FILES) {
        const rel = keep[k];
        if (!rel) continue;
        const src = path.join(dirOf(id), rel);
        const dst = path.join(defDir, "assets", path.basename(rel));
        if (!fs.existsSync(src)) {
          if (!fs.existsSync(dst)) keep[k] = "";
          continue;
        }
        if (!fs.existsSync(dst)) fs.copyFileSync(src, dst);
        keep[k] = `assets/${path.basename(rel)}`;
      }
      const tmp = `${defFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ from: id, savedAt: new Date().toISOString(), seededFromV5: true, look: keep }, null, 2));
      fs.renameSync(tmp, defFile);
    } catch (e) {
      console.error("Saving the Signals v1 defaults failed:", e.message);
    }
  }
  // a new project: the default settings, and its own copy of the default logos
  function defaultLook(id) {
    const look = { ...(readDefaults()?.look || {}) };
    for (const k of DEFAULT_FILES) {
      const rel = look[k];
      if (!rel) continue;
      const src = path.join(defDir, "assets", path.basename(rel));
      if (!fs.existsSync(src)) {
        look[k] = "";
        continue;
      }
      fs.mkdirSync(path.join(dirOf(id), "assets"), { recursive: true });
      fs.copyFileSync(src, path.join(dirOf(id), "assets", path.basename(rel)));
      look[k] = `assets/${path.basename(rel)}`;
    }
    return look;
  }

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
      base: `/signals1-files/${p.id}/`,
      videoOk: refExists(videoRef(p)),
      sources: sourcesView(p),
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
          return { id: p.id, title: p.title, duration: p.duration, videos: p.sources?.length || 1, clips: p.short?.segments?.length || 0, renders: p.renders?.length || 0, updatedAt: p.updatedAt };
        })
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    get: (id) => view(load(id)),
    load,
    // several videos: a change made by signals1-sources.js (fn changes the project and returns it)
    replace(id, fn) {
      return view(save(fn(load(id))));
    },
    async create(videoPath, name) {
      videoPath = videoPath && path.resolve(String(videoPath));
      if (!videoPath || !fs.existsSync(videoPath)) throw new Error("Load the video first.");
      const info = await probe(videoPath);
      const id = `${new Date().toISOString().slice(0, 10)}-${crypto.randomBytes(3).toString("hex")}`;
      const title = String(name || path.basename(videoPath)).replace(/^\d{10,}_/, "").replace(/\.[^.]+$/, "").replace(/[._]+/g, " ").trim();
      return view(
        save({
          id, title, videoPath, duration: info.duration, width: info.width, height: info.height,
          srtText: null, subtitlesName: null, short: tidyShort({ look: defaultLook(id) }, info.duration), renders: [], createdAt: new Date().toISOString(),
        })
      );
    },
    setTranscript(id, name, srtText) {
      const p = load(id);
      if (parseSrt(srtText).length < 2) throw new Error("No subtitle lines with times were found.");
      p.srtText = srtText;
      p.subtitlesName = name;
      p.syncCheck = null; // new subtitles: their timing is checked again
      // several videos: each keeps its part of the new transcript, for when videos change
      if (p.sources?.length > 1) {
        const parts = splitSrt(srtText, sourcesOf(p));
        p.sources = p.sources.map((x, i) => ({ ...x, srtText: parts[i], subtitlesName: parts[i] ? name : null }));
        p.syncCheck = { joined: true, applied: 0, at: new Date().toISOString() };
      } else if (p.sources?.length === 1) p.sources = [{ ...p.sources[0], srtText, subtitlesName: name }];
      return view(save(p));
    },
    // the last timing check of the subtitles against the sound (see syncTranscript)
    setSync(id, info) {
      const p = load(id);
      p.syncCheck = info;
      return view(save(p));
    },
    rename(id, title) {
      const p = load(id);
      p.title = String(title || "").trim().slice(0, 120) || p.title;
      return view(save(p));
    },
    setShort(id, short, { asDefault = false } = {}) {
      const p = load(id);
      const { topics, ...rest } = short || {};
      if (Array.isArray(topics)) p.topics = topics;
      p.short = withRosterNames(tidyShort(keepInOwnVideo(rest, sourcesOf(p)), p.duration), p);
      if (asDefault) saveDefaults(id, p.short.look);
      return view(save(p));
    },
    saveDefaults: (id) => saveDefaults(id, load(id).short?.look),
    defaults: () => readDefaults(),
    // v4: the session from the event data (null clears it)
    setAgenda(id, agenda) {
      const p = load(id);
      p.agenda = agenda ? { ...agenda, photos: p.agenda?.session?.id === agenda.session?.id ? p.agenda.photos || {} : {} } : null;
      return view(save(p));
    },
    setApplied(id, short, photos) {
      const p = load(id);
      p.short = tidyShort(short, p.duration);
      if (p.agenda) p.agenda.photos = photos;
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
      const m = /^data:(image\/(png|jpe?g|webp|gif|svg\+xml)|audio\/([\w.-]+));base64,(.+)$/i.exec(String(dataUrl || ""));
      if (!m || (m[3] && !AUDIO[m[3].toLowerCase()])) throw new Error("Pick a PNG, JPG, WEBP, GIF or SVG image, or an MP3, M4A, WAV or OGG music file.");
      if (m[2] && m[2].toLowerCase() === "svg+xml") {
        // v3: an SVG becomes a transparent PNG (ffmpeg can't draw SVG)
        const base = String(name || "image").replace(/\.[^.]+$/, "").replace(/[^a-z0-9_-]+/gi, "-").slice(0, 40) || "image";
        const file = `assets/${base}-${uid()}.png`;
        await fsp.mkdir(path.join(dirOf(id), "assets"), { recursive: true });
        const svg = path.join(dirOf(id), "assets", `.${uid()}.svg`);
        await fsp.writeFile(svg, Buffer.from(m[4], "base64"));
        try {
          await run("rsvg-convert", ["-h", "600", "--keep-aspect-ratio", "-o", path.join(dirOf(id), file), svg]);
        } catch {
          throw new Error("Couldn't read that SVG. Try a PNG instead.");
        } finally {
          await fsp.rm(svg, { force: true });
        }
        return { path: file };
      }
      const ext = m[3] ? AUDIO[m[3].toLowerCase()] : m[2].toLowerCase().replace("jpeg", "jpg");
      m[3] = m[4];
      const base = String(name || "image").replace(/\.[^.]+$/, "").replace(/[^a-z0-9_-]+/gi, "-").slice(0, 40) || "image";
      const file = `assets/${base}-${uid()}.${ext}`;
      await fsp.mkdir(path.join(dirOf(id), "assets"), { recursive: true });
      await fsp.writeFile(path.join(dirOf(id), file), Buffer.from(m[3], "base64"));
      return { path: file };
    },
    // where the project came from in GFTN: forum, session, replay video, Signals (see gftn-import.js)
    setGftn(id, gftn) {
      const p = load(id);
      p.gftn = gftn;
      return view(save(p));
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

// v4: every speaker as the event data names them ("Bank of England" or "Sasha" → "Sasha Mills,
// Executive Director of Financial Market Infrastructure, Bank of England"), when exactly one
// person of the session fits; others stay as they are
export function withRosterNames(short, p) {
  const people = p.agenda?.session?.people || [];
  if (!people.length || !short) return short;
  const fix = (o) => {
    const line = o.speaker && toRoster(o.speaker, people);
    return line && line !== o.speaker ? { ...o, speaker: line } : o;
  };
  return { ...short, quotes: (short.quotes || []).map(fix), segments: (short.segments || []).map(fix) };
}

// ---------- v4: use the event data on a project ----------
// Names in every line and scene as the event data has them, the Speakers card filled with the
// session's people and their headshots, and the event's name and date in the graphics.
export async function applyEvent(p, dir, { photos = true, update = () => {} } = {}) {
  const people = p.agenda?.session?.people || [];
  if (!people.length) throw new Error("Pick the session from the event data first.");
  const short = tidyShort(p.short, p.duration);
  const saved = { ...(p.agenda.photos || {}) };
  if (photos) {
    for (const x of people) {
      update({ step: `Getting ${x.name}'s photo` });
      const f = await saveHeadshot(dir, x);
      if (f) saved[rosterLine(x)] = f;
    }
  }
  let renamed = 0;
  const fix = (o) => {
    const line = o.speaker && toRoster(o.speaker, people);
    if (!line || line === o.speaker) return o;
    renamed += 1;
    return { ...o, speaker: line };
  };
  const quotes = short.quotes.map(fix);
  const segments = short.segments.map(fix);
  // the Speakers card: the session's people (moderator first), each with their headshot; a
  // person already on the card keeps their include / own photo / place in the video
  const old = short.speakersCard?.people || [];
  const items = short.speakerCheck?.items || {};
  const seenAt = (line) => {
    for (const x of [...quotes, ...segments]) if (x.speaker === line && items[x.id]) return items[x.id];
    return null;
  };
  const card = people.slice(0, 12).map((x) => {
    const line = rosterLine(x);
    const before = old.find((o) => toRoster(o.speaker, people) === line);
    const at = seenAt(line) || {};
    return {
      speaker: line,
      include: before ? before.include : true,
      photo: (before?.photo && !before.photo.startsWith("assets/speaker-") ? before.photo : "") || saved[line] || "",
      t: before?.t ?? at.t ?? 0, x: before?.x ?? at.x ?? 0.5, y: before?.y ?? at.y ?? 0.4, fw: before?.fw ?? at.fw ?? 0.06, wide: before?.wide ?? !!at.wide,
    };
  });
  const look = { ...short.look }; // v4: dateline and event are left to the creator
  return {
    short: tidyShort({ ...short, quotes, segments, look, speakersCard: { ...(short.speakersCard || { title: "Speakers", seconds: 4 }), on: true, people: card } }, p.duration),
    photos: saved,
    renamed,
    got: Object.keys(saved).length,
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
        required: ["start", "end", "speaker", "why", "quote"],
        properties: { start: { type: "string" }, end: { type: "string" }, speaker: { type: "string" }, why: { type: "string" }, quote: { type: "string" } },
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
    if (k === "dateline" || k === "event") continue; // v4: the creator fills these by hand
    const v = String(g[k] || "").trim();
    if (v && (replace || !String(look[k] || "").trim() || (k === "endText" && look[k] === DEFAULT_LOOK.endText))) out[k] = v;
  }
  return out;
}

function parseJson(text) {
  return parseLooseJson(text, "The AI's reply had no Short in it. Try again.");
}

export async function askAI({ engine, ollamaModel }, prompt, schema, log) {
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

// v4: the AI reads what each clip says (as heard) and only REPORTS a clip that doesn't start
// or end on a full sentence. It changes nothing: the captions stay as they are.
const sentenceCheckSchema = {
  type: "object",
  properties: { clips: { type: "array", items: { type: "object", properties: { n: { type: "integer" }, startOk: { type: "boolean" }, endOk: { type: "boolean" }, note: { type: "string" } }, required: ["n", "startOk", "endOk", "note"], additionalProperties: false } } },
  required: ["clips"],
  additionalProperties: false,
};
async function checkSentences(clips, ai, update) {
  if (!ai?.engine || !clips.length) return;
  update({ step: "The AI is checking each clip starts and ends on a full sentence…" });
  const prompt = `These are the spoken words of the clips in a short video cut from a talk (the subtitle text may have small spelling or punctuation mistakes; ignore those).
For each clip, say whether it STARTS at the beginning of a sentence or thought (not mid-sentence, not with the leftover end of the sentence before) and whether it ENDS on a finished sentence or thought (not cut off mid-sentence, not running into the start of the next sentence). Judge by meaning, not punctuation. Do NOT rewrite anything.
"note": when something is wrong, a few plain words saying what (for example "starts with the end of the previous sentence: 'energetic payments.'"); otherwise "".

${clips.map((c) => `Clip ${c.n} (${c.label}): ${c.text}`).join("\n")}

Reply with ONLY JSON: {"clips": [{"n": 1, "startOk": true, "endOk": true, "note": ""}]}`;
  try {
    const d = parseJson(await askAI(ai, prompt, sentenceCheckSchema, () => {}));
    const bad = (d.clips || []).filter((x) => !x.startOk || !x.endOk);
    for (const x of bad) {
      const c = clips.find((y) => y.n === x.n);
      if (c) update({ log: `⚠ AI check, ${c.label}: ${!x.startOk && !x.endOk ? "start and end" : !x.startOk ? "start" : "end"} may not be a full sentence${x.note ? ` (${x.note})` : ""}.` });
    }
    update({ log: bad.length ? `AI sentence check: ${bad.length} of ${clips.length} clip(s) to look at (nothing was changed).` : `AI sentence check: all ${clips.length} clips start and end on full sentences.` });
  } catch (e) {
    update({ log: `AI sentence check skipped (${e.message}).` });
  }
}

// v4: the AI sets each scene's start and end by MEANING. It reads the sentences around every
// scene (numbered, with times) and picks the first and last sentence so the clip starts at the
// beginning of a thought (not a reply word, a leftover or the host's hand-over) and ends on a
// finished one (not a set-up without its payoff, not a hand-over to the next speaker). Nothing
// is changed here: the suggestions go back to the clip editor, where each is applied or skipped.
const edgeFixSchema = {
  type: "object",
  properties: { clips: { type: "array", items: { type: "object", properties: { n: { type: "integer" }, first: { type: "integer" }, last: { type: "integer" }, reason: { type: "string" }, fixes: { type: "array", items: { type: "object", properties: { wrong: { type: "string" }, right: { type: "string" } }, required: ["wrong", "right"], additionalProperties: false } } }, required: ["n", "first", "last", "reason", "fixes"], additionalProperties: false } } },
  required: ["clips"],
  additionalProperties: false,
};
export async function proposeEdges(p, { engine, ollamaModel }, update) {
  const all = p.srtText ? parseSrt(p.srtText) : [];
  if (!all.length) throw new Error("Add the transcript first (step 1).");
  const sh = tidyShort(p.short, p.duration);
  const sceneMax = sh.look.sceneMax;
  const hardMax = Math.round(sceneMax * 1.6);
  const words = wordsOf(all);
  // the transcript as sentences (Whisper's full stops: some are in the wrong place, so a
  // sentence here can be a fragment; the AI joins them by meaning)
  const sents = [];
  let cur = [];
  for (const w of words) {
    cur.push(w);
    if (endsSentence(w.text)) {
      sents.push(cur);
      cur = [];
    }
  }
  if (cur.length) sents.push(cur);
  const S = sents.map((ws, k) => ({ k: k + 1, start: ws[0].start, end: ws[ws.length - 1].end, text: ws.map((w) => w.text).join(" ") }));
  const mid = (x) => (x.start + x.end) / 2;
  // the Lines' moments (they play first): a scene may not move into them
  const sil = sh.look.tighten || sh.look.wholeSentences ? cachedSilence(p) : null;
  const lineRanges = usedRanges(placeQuotes(sh.quotes, all, sh.look.quoteMax, sh.look, sil, sourcesOf(p)).quotes.filter((q) => q.use));
  const items = [];
  sh.segments.forEach((sg, i) => {
    if (sg.audio === "voice" || sg.parts?.length >= 2) return;
    const inside = S.filter((s) => mid(s) >= sg.start && mid(s) <= sg.end);
    if (!inside.length) return;
    const ctx = S.filter((s) => s.end > sg.start - 15 && s.start < sg.end + 15);
    items.push({ n: items.length + 1, i, sg, first: inside[0].k, last: inside[inside.length - 1].k, ctx });
  });
  if (!items.length) throw new Error("No scenes to check (voice-over and cut-up scenes are left as they are).");
  const prompt = `You are a short-form video editor. Each clip below is a scene cut from a talk, with the numbered sentences of the transcript around it (Whisper's subtitles: some full stops are in the wrong place, so a "sentence" can be half of one, and words can be misheard; judge by MEANING, not punctuation).

For each clip, choose the FIRST and LAST sentence number so that the clip:
- STARTS at the beginning of a thought: not mid-sentence, not with the leftover end of the sentence before, not with a reply word to a question we don't hear ("Right.", "Yes.", "Exactly."), not with the host's question or hand-over ("Ramana, you're the expert here…") unless the clip needs it to make sense;
- ENDS on a finished thought: not mid-sentence, not on a set-up without its payoff ("I'll repeat what I said."), not with the start of the next point, a question to someone else or a hand-over to the next speaker;
- keeps the point the clip was picked for ("why"), spoken by the same speaker;
- lasts at most ${sceneMax} seconds where possible, never more than ${hardMax} seconds (see the times).
If the clip is already right, give its current first and last numbers. Prefer the smallest change that fixes it.
"reason": a few plain words on what you changed and why (for example "starts at 'I think…', leaving out 'Right.'"), or "" when unchanged.
"fixes": the words the transcription got wrong in the clip's sentences (first to last), shown on screen as captions: misheard or misspelt names, companies, products, acronyms, numbers and terms. Each as the exact wrong text, copied from the sentence, and the right text, for example {"wrong": "SWIFT Mt one O 3", "right": "SWIFT MT103"}, {"wrong": "bips", "right": "bps"}, {"wrong": "stable coins", "right": "stablecoins"}. Only real transcription mistakes you are sure of: never reword, shorten or correct the speaker's grammar. [] when there are none.

${items
  .map(
    (it) => `Clip ${it.n} (now sentences ${it.first}-${it.last}; speaker: ${it.sg.speaker || "unknown"}; why: ${it.sg.note || "-"}):
${it.ctx.map((s) => `  [${s.k}] ${hms(s.start)}-${hms(s.end)} ${s.text}`).join("\n")}`,
  )
  .join("\n\n")}

Reply with ONLY JSON: {"clips": [{"n": 1, "first": 12, "last": 15, "reason": "", "fixes": []}]}`;
  update({ step: `The AI is reading where each of the ${items.length} scenes starts and ends…`, progress: 0.2 });
  const d = parseJson(await askAI({ engine, ollamaModel }, prompt, edgeFixSchema, (m) => update({ log: m })));
  const byK = new Map(S.map((s) => [s.k, s]));
  const proposals = [];
  const skipped = [];
  // v4: the caption text of a scene with the AI's spelling fixes: one line per transcript line
  // (so each keeps its timing); null when nothing changes
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const fixText = (sg, start, end, fixes) => {
    const ok = (fixes || []).filter((f) => f && String(f.wrong || "").trim() && String(f.right || "").trim() && f.wrong.trim() !== f.right.trim());
    if (!ok.length) return null;
    const lines = sg.captionText && start === sg.start && end === sg.end ? sg.captionText.split("\n") : all.filter((c) => mid(c) >= start && mid(c) <= end).map((c) => c.text.replace(/\s+/g, " ").trim());
    let text = lines.join("\n");
    const used = [];
    for (const f of ok) {
      const re = new RegExp(`(^|[^\\p{L}\\p{N}])${esc(f.wrong.trim()).replace(/\s+/g, "\\s+")}(?=$|[^\\p{L}\\p{N}])`, "giu");
      const next = text.replace(re, (m0, pre) => `${pre}${f.right.trim()}`);
      if (next !== text) (text = next), used.push({ wrong: f.wrong.trim(), right: f.right.trim() });
    }
    return used.length ? { text, used } : null;
  };
  // the times can't change (left out below): the caption fixes still count, for the scene as it is
  const captionsOnly = (it, x) => {
    const fx = fixText(it.sg, it.sg.start, it.sg.end, x.fixes);
    if (fx) proposals.push({ id: it.sg.id, scene: it.i + 1, oldStart: it.sg.start, oldEnd: it.sg.end, start: it.sg.start, end: it.sg.end, oldText: "", newText: "", reason: "", captionText: fx.text, fixes: fx.used });
  };
  for (const x of d.clips || []) {
    const it = items.find((y) => y.n === x.n);
    if (!it) continue;
    if (x.first === it.first && x.last === it.last) {
      captionsOnly(it, x);
      continue;
    }
    const a = byK.get(x.first);
    const b = byK.get(x.last);
    const inCtx = (k) => it.ctx.some((s) => s.k === k);
    if (!a || !b || x.last < x.first || !inCtx(x.first) || !inCtx(x.last)) {
      skipped.push(`scene ${it.i + 1}: the AI's sentences weren't near the clip`);
      captionsOnly(it, x);
      continue;
    }
    const start = Math.max(0, a.start - 0.1);
    const end = Math.min(p.duration || Infinity, b.end + 0.15);
    if (end - start > hardMax || end - start < 2.5) {
      skipped.push(`scene ${it.i + 1}: ${(end - start).toFixed(1)} s is ${end - start < 2.5 ? "too short" : `longer than ${hardMax} s`}`);
      captionsOnly(it, x);
      continue;
    }
    // never into another scene or a Line
    const others = [...lineRanges, ...sh.segments.filter((o, j) => j !== it.i && o.audio !== "voice").flatMap((o) => usedRanges([o]))];
    if (others.some((r) => start < r.end - 0.05 && end > r.start + 0.05)) {
      skipped.push(`scene ${it.i + 1}: the new times would overlap another clip`);
      captionsOnly(it, x);
      continue;
    }
    const textOf = (s, e) => S.filter((y) => mid(y) >= s && mid(y) <= e).map((y) => y.text).join(" ");
    const fx = fixText(it.sg, start, end, x.fixes);
    proposals.push({ id: it.sg.id, scene: it.i + 1, oldStart: it.sg.start, oldEnd: it.sg.end, start, end, oldText: textOf(it.sg.start, it.sg.end), newText: textOf(start, end), reason: String(x.reason || "").trim(), ...(fx ? { captionText: fx.text, fixes: fx.used } : {}) });
  }
  for (const s of skipped) update({ log: `Left out a suggestion for ${s}.` });
  update({ log: proposals.length ? `The AI suggests changes for ${proposals.length} of ${items.length} scene(s).` : `The AI finds every scene starts and ends on a full thought, with no caption spellings to fix.` });
  return { proposals, checked: items.length, skipped };
}

// The AI reads the timed transcript and picks the moments that make the strongest Short,
// names who is talking, and writes the intro and outro card text.
export { GFX_FIELDS };
// mode "summary": the key points, in order, as a highlight reel (of the whole video or the
// chosen topics); "insights": the boldest, freshest, most quotable statements (older projects
// may still say "moment": one strong idea, treated as insights).
export async function draftShort(p, { engine, ollamaModel, seconds = 45, focus = "", mode = "insights", topicIds = [], cuts = false }, update) {
  const all = p.srtText ? parseSrt(p.srtText) : [];
  const sceneMax = tidyShort(p.short, p.duration).look.sceneMax;
  if (!all.length) throw new Error("Add the transcript first (step 1).");
  // v3: the lines play first and count toward the length: the scenes fill the rest, and never
  // reuse a moment a line already plays
  const sh0 = tidyShort(p.short, p.duration);
  const sil0 = sh0.look.tighten || sh0.look.wholeSentences ? cachedSilence(p) : null;
  const linesUsed = placeQuotes(sh0.quotes, all, sh0.look.quoteMax, sh0.look, sil0, sourcesOf(p)).quotes.filter((q) => q.use);
  const linesSec = linesUsed.reduce((a, q) => a + q.len, 0);
  const lineRanges = usedRanges(linesUsed);
  const target = Math.max(10, Math.min(300, Math.round((Number(seconds) || 45) - linesSec)));
  if (linesSec) update({ log: `Lines first take ${linesSec.toFixed(1)} s, so the scenes fill about ${target} s of the ${Number(seconds) || 45} s.` });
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
    ? `- Pick ${Math.max(3, Math.min(8, Math.round(target / 12)))} to ${Math.max(4, Math.min(MAX_SCENES, Math.round(target / 6)))} moments (never more than ${MAX_SCENES}) (segments) spread across ${chosen.length ? "the chosen topic(s)" : "the WHOLE video, not just one part"}. Together they must last about ${target} seconds (within 15%). Each segment 4-${sceneMax} seconds (never longer than ${sceneMax}): the single best sentence or two for that point.
- Keep them in the order they appear in the video, so the summary follows the talk. Leave out repeats, filler, slides being read out and Q&A small talk.`
    : `- Pick ${Math.max(2, Math.min(5, Math.round(target / 20)))} to ${Math.max(3, Math.min(MAX_SCENES, Math.round(target / 8)))} statements (segments, never more than ${MAX_SCENES}). Together they must last about ${target} seconds (within 15%). Each segment 4-${sceneMax} seconds (never longer than ${sceneMax}): the whole statement, with just enough lead-in to understand it.
- Only genuinely bold or new insights: no generic advice, no obvious facts, no set-up without a payoff, no repeats of the same point. Put the strongest one first.`;
  // v3: optional jump cuts inside a scene, to keep the point and drop the filler around it
  const cutRule = cuts
    ? `\n- You MAY tighten a segment with cuts: give "parts": [{"start": "HH:MM:SS", "end": "HH:MM:SS"}, ...] (2 or 3 parts, in time order, same speaker, inside the segment's start-end) that leave out filler, digressions or repeats in between. Each part must be whole sentences or clauses that read naturally joined together. Use parts only when it helps; the parts together are the segment's length (still 4-${sceneMax} seconds).`
    : "";
  const onScreen = await screenText(p, update);
  const prompt = `You are a short-form video editor. From the timed transcript of this video, ${task}.

Video: ${p.title}
${videosBrief(p)}${focus ? `The creator wants it to be about: ${focus}\n` : ""}${chosen.length ? `Only use moments from the chosen topic${chosen.length > 1 ? "s" : ""}; the transcript below is cut to ${chosen.length > 1 ? "them" : "it"}.\n` : ""}
Rules:
${pick}${cutRule}${lineRanges.length ? `\n- These moments are ALREADY in the Short (the creator's own lines). Do NOT pick them, any part of them, or anything that says the same thing: ${lineRanges.map((r) => `${hms(r.start)}-${hms(r.end)}`).join(", ")}. Every segment must be a different moment and a different point.` : ""}
- Segments must not overlap each other or repeat the same words or point.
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

- For every segment also give "quote": its first 8-15 words copied exactly from the transcript (they are used to check the times).

Reply with ONLY one JSON object: {"title": "...", "segments": [{"start": "HH:MM:SS", "end": "HH:MM:SS", "speaker": "...", "why": "...", "quote": "..."${cuts ? `, "parts": [optional, see the rules]` : ""}}], "intro": {"title": "...", "text": "..."}, "outro": {"title": "...", "text": "..."}, "graphics": {"openerTitle": "...", "dateline": "...", "event": "...", "label": "...", "tickerText": "...", "endText": "...", "endSub": "..."}${chosen.length ? "" : `, "topics": [{"title": "...", "category": "...", "start": "HH:MM:SS", "end": "HH:MM:SS", "about": "..."}]`}}`;

  update({ step: "The AI is watching for the best moments…", progress: 0.15 });
  const t0 = Date.now();
  const timer = setInterval(() => {
    const s = Math.round((Date.now() - t0) / 1000);
    try {
      update({ step: `The AI is watching for the best moments… ${s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`} (${summary ? "summarising a whole talk reads all of it: often 3–8 min with Grok, Claude or Gemini CLI" : "a long video usually takes 1–5 min"}; it is still working)`, quiet: true });
    } catch {
      clearInterval(timer); // the job was stopped: the AI call is ended by the stop itself
    }
  }, 1000);
  let out;
  try {
    out = await askAI({ engine, ollamaModel }, prompt, draftSchema, (m) => update({ log: m }));
  } finally {
    clearInterval(timer);
  }
  const d = parseJson(out);

  // Snap every segment to whole subtitle lines, so no sentence is cut off.
  // ...and no longer than the longest scene allowed: whole lines from the start while they fit
  // v4: ...and on to the end of the sentence (a subtitle line can end mid-sentence); a scene
  // that would run far past the longest allowed ends at an earlier sentence end instead
  const whole = sh0.look.wholeSentences ? wordsOf(all) : null;
  const unsureNotes = [];
  const snap = (s, e) => {
    const inside = cues.filter((c) => c.end > s + 0.2 && c.start < e - 0.2);
    if (!inside.length) return [s, Math.min(e, s + sceneMax)];
    let k = 0;
    while (k + 1 < inside.length && inside[k + 1].end - inside[0].start <= sceneMax) k += 1;
    const a = inside[0].start;
    const b = Math.min(inside[k].end, a + sceneMax + 0.5);
    if (!whole) return [a, b];
    const fin = sentenceEndAt(whole, b - 0.05);
    if (fin.end - a <= sceneMax + 3) {
      if (fin.unsure) unsureNotes.push(`${hms(a)}: ${fin.unsure}`);
      return [a, fin.end];
    }
    const earlier = lastSentenceEndIn(whole, a, a + sceneMax + 0.5);
    if (earlier) return [a, earlier];
    unsureNotes.push(`${hms(a)}: the sentence is longer than ${sceneMax} s`);
    return [a, fin.end];
  };
  let moved = 0;
  const segments = (d.segments || [])
    .map((x, n) => {
      let s = tsToSeconds(x.start);
      let e = tsToSeconds(x.end);
      if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return null;
      // The AI's times are checked against its own quote of the words: a time that does not
      // hold those words is moved to where they are said (or flagged when they are nowhere).
      const q = checkQuote(x.quote, s, e, all);
      if (q.status === "moved") {
        update({ log: `Scene ${n + 1}: the AI's time ${hms(s)} doesn't hold "${String(x.quote).slice(0, 60)}…": moved to ${hms(q.start)}, where it is said.` });
        [s, e] = [q.start, q.end];
        moved += 1;
        if (Array.isArray(x.parts)) x.parts = null; // its parts were timed on the wrong stretch
      } else if (q.status === "missing") update({ log: `⚠ Scene ${n + 1} (${hms(s)}): the AI's quote is not in the transcript; check this scene.` });
      // v3: cut into parts (when asked): each part on whole subtitle lines, the parts together
      // no longer than the longest scene allowed
      if (cuts && Array.isArray(x.parts) && x.parts.length >= 2) {
        let room = sceneMax + 0.5;
        const parts = [];
        for (const pt of x.parts.slice(0, 3)) {
          const ps = tsToSeconds(pt.start);
          const pe = tsToSeconds(pt.end);
          if (!Number.isFinite(ps) || !Number.isFinite(pe) || pe <= ps) continue;
          const inside = cues.filter((c) => c.end > ps + 0.2 && c.start < pe - 0.2);
          const a = inside.length ? inside[0].start : ps;
          let b = inside.length ? inside[inside.length - 1].end + 0.1 : pe;
          if (whole) b = Math.max(b, sentenceEndAt(whole, b - 0.15).end); // v4: whole sentences
          if (b - a > room + 3) b = a + room;
          if (b - a < 1) continue;
          parts.push({ start: a, end: b });
          room -= b - a;
          if (room < 1) break;
        }
        const tidy = tidyParts(parts, p.duration);
        if (tidy.length >= 2) return segment({ parts: tidy, speaker: x.speaker, note: x.why }, p.duration);
      }
      const [a, b] = snap(s, e);
      return segment({ start: a, end: whole ? b : b + 0.15, speaker: x.speaker, note: x.why }, p.duration);
    })
    .filter(Boolean)
    // no two clips may repeat the same words: a clip that starts inside the one before it
    // (in the video) starts where that one ends, or is dropped if nothing is left of it
    .reduce((list, seg) => {
      const prev = list.find((x) => seg.start < x.end && seg.end > x.start);
      if (!prev) return [...list, seg];
      if (seg.start >= prev.start && seg.end > prev.end + 2) return [...list, { ...seg, start: prev.end }];
      return list;
    }, [])
    .slice(0, MAX_SCENES);
  // v4: sentence ends that couldn't be decided for sure, for checking by hand
  for (const n of unsureNotes) update({ log: `⚠ Check the ending at ${n}.` });
  if (moved) update({ log: `Checked the AI's times against its quotes: ${moved} scene(s) moved to where the words are said.` });
  // v3: whatever still touches a line (or an earlier scene) is cut out
  {
    const taken = [...lineRanges];
    let cut = 0;
    const kept = [];
    for (const sg of segments) {
      const c = clearOf(sg, taken);
      if (!c) {
        cut += 1;
        continue;
      }
      kept.push(c);
      taken.push(...usedRanges([c]));
    }
    if (cut) update({ log: `Dropped ${cut} pick(s) that repeated a line or another scene.` });
    segments.splice(0, segments.length, ...kept);
  }
  if (!segments.length) throw new Error("The AI didn't pick any usable moments. Try again or try another AI.");
  // v3: every scene needs a name. Clips the AI left unnamed get a second, focused pass
  // (hand-overs and thank-yous around each clip, and the names shown on screen).
  if (segments.some((x) => !x.speaker)) {
    update({ log: `${segments.filter((x) => !x.speaker).length} clip(s) without a name: looking for who speaks…` });
    try {
      const named = await findClipSpeakers({ ...p, short: { ...(p.short || {}), segments } }, { engine, ollamaModel }, update);
      named.segments.forEach((x, k) => {
        if (!segments[k].speaker && x.speaker) segments[k].speaker = x.speaker;
      });
    } catch (e) {
      update({ log: `Couldn't name every speaker (${e.message}).` });
    }
  }

  const total = segments.reduce((a, s) => a + partsLength(s), 0);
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
  update({ log: `Filled ${filled.filter((k) => k !== "dateline" && k !== "event").length} fields (the dateline and event are yours to fill).` });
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
  - Never invent a name or role. Correct obvious transcription mistakes in names using the on-screen spelling.
  - ALWAYS the FULL name (first AND last name), exactly as the on-screen name card spells it. The transcript often has only a first name ("Prasanna", "thanks, Jan"): find that person's full name in the on-screen text ("Prasanna Varadharajan") and use it.
  - The designation is the person's official JOB TITLE as on their name card or as introduced ("Managing Director", "Chief Executive Officer", "Global Head of Compliance"), never a description of what they do ("runs the Singapore business" is NOT a title). Then the organisation's name as written ("Pine Labs", "Toss Bank").
  - Write it as "Full name, Designation, Organisation". If the title isn't known, "Full name, Organisation".`;

// The text shown on screen (slides, name captions), read once per video and kept: it gives full
// names and roles that talks rarely say out loud. Empty when the video shows none.
const SCREEN_DIR = path.join(WORKSPACE, "screen-text");
// the text blocks shown on screen in one video, read once and kept (null: reading failed)
async function screenBlocks(videoPath, duration, update) {
  if (!videoPath || !fs.existsSync(videoPath)) return null;
  const st = fs.statSync(videoPath);
  const key = crypto.createHash("sha1").update(`${videoPath}|${st.size}|${st.mtimeMs}`).digest("hex").slice(0, 16);
  const file = path.join(SCREEN_DIR, `${key}.json`);
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")).blocks;
  } catch {}
  update({ step: "Reading names and titles shown on screen… (once per video, about a minute)" });
  const blocks = await new Promise((resolve) => {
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
    pr.stdin.end(JSON.stringify({ video: videoPath, duration: duration || 0 }));
  });
  if (!blocks) return null; // reading failed: carry on with the transcript alone
  fs.mkdirSync(SCREEN_DIR, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ video: videoPath, blocks }));
  return blocks;
}
async function screenText(p, update = () => {}) {
  // several videos: each read on its own (and kept per video), their pieces together
  const v = videoRef(p);
  const blocks = [];
  for (const [i, f] of refFiles(v).entries()) {
    const dur = typeof v === "string" ? p.duration || 0 : v.parts[i].duration;
    const got = await screenBlocks(f, dur, update);
    const off = typeof v === "string" ? 0 : v.parts[i].offset; // its times onto the timeline
    if (got) blocks.push(...got.map((b) => ({ ...b, t: (Number(b.t) || 0) + off })));
  }
  if (!blocks.length) return "";
  // the pieces that look like people (a name with a role/company), the most often seen first
  const useful = blocks
    .filter((b) => b.text.split(",").length >= 2 || /^[A-Z][\w'’.-]+( [A-Z][\w'’.-]+){1,3}$/.test(b.text.trim()) || /\b(CEO|CTO|CFO|COO|founder|president|director|head|manager|officer|advisor|adviser|governor|minister|partner|chair|professor|lead|vice|senior|chief|moderator|host)\b/i.test(b.text))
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
  const people = p.agenda?.session?.people || [];
  // v4: the session's people from the event data: the only names to use, spelled exactly so
  const roster = people.length
    ? `<people on this session, from the event's agenda: use EXACTLY these names, titles and organisations, and only these people>
${people.map((x) => `- ${rosterLine(x)}${x.role === "moderator" ? " (moderator / host)" : ""}`).join("\n")}
</people on this session>

`
    : "";
  const prompt = `Name who is talking in each clip of this talk, panel or interview.

Video: ${p.title}

Clips:
${short.segments.map((s, k) => `Clip ${k + 1} (${hms(s.start)}-${hms(s.end)})${s.speaker ? ` [current guess: ${s.speaker}]` : ""}: ${SAYS(cues, s).slice(0, 500)}`).join("\n")}

Rules:
- One entry per clip, in order (${short.segments.length} in all): "Full name, Designation, Organisation" (for example "Priya Raman, Head of Risk, GXS Bank"), as complete as the transcript and the on-screen text allow.
- A clip may come with a current guess: keep the same person, but complete it (full name, official title, organisation) when you can; correct it only when the transcript clearly shows someone else is speaking.
- Look at what is said just BEFORE and just AFTER each clip in the full transcript: the hand-over before it and the "thank you" after it.
${SPEAKER_RULES}
- "" when it is not clear.

${roster}${onScreen}<transcript>
${compactSrt(cues)}
</transcript>

Reply with ONLY one JSON object: {"speakers": ["...", "..."]}`;
  update({ step: "The AI is finding who speaks in each clip…", progress: 0.2 });
  const d = parseJson(await askAI({ engine, ollamaModel }, prompt, { type: "object", additionalProperties: false, required: ["speakers"], properties: { speakers: { type: "array", items: { type: "string" } } } }, (m) => update({ log: m })));
  let n = 0;
  const segments = short.segments.map((s, k) => {
    let name = String(d.speakers?.[k] || "").replace(/\s+/g, " ").trim().slice(0, 160);
    name = toRoster(name, people) || name; // v4: exactly as the event data has it
    if (!name || name === s.speaker) return s;
    n += 1;
    return { ...s, speaker: name };
  });
  update({ log: `Named the speaker in ${n} clip${n === 1 ? "" : "s"}.` });
  return { ...short, segments };
}

// v3: how complete a speaker name is: the full name (2+ words) counts most, then a title and an
// organisation ("Prasanna Varadharajan, Pine Labs" beats "Prasanna, Singapore Business, Pine Labs")
export function completeness(sp) {
  const [name = "", ...rest] = String(sp || "").split(",").map((x) => x.trim());
  return (name.split(/\s+/).filter(Boolean).length >= 2 ? 3 : name ? 1 : 0) + Math.min(2, rest.filter(Boolean).length);
}
export const incompleteName = (sp) => completeness(sp) < 5;
// "Prasanna, Managing Director, Pine Labs" + on-screen "Prasanna Varadharajan" → the full name;
// only when the on-screen text has exactly one full name starting with that first name
export function fullNameOnScreen(sp, screen) {
  const [name, ...rest] = String(sp || "").split(",").map((x) => x.trim());
  if (!name || name.split(/\s+/).length >= 2 || !screen) return "";
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = new Set([...screen.matchAll(new RegExp(`\\b${esc}((?: [A-Z][\\w'’.-]+){1})`, "g"))].map((m) => `${name}${m[1]}`.replace(/ (Head|Chief|Global|Group|Managing|Senior|Vice|Founder|CEO|CTO|Lead|Director|APAC|Asia)\b.*$/, "")).filter((x) => x.split(" ").length >= 2));
  return found.size === 1 ? [[...found][0], ...rest].filter(Boolean).join(", ") : "";
}

// v3: before rendering, who speaks in each line and scene and where they sit, so the screen can
// show the name and a preview of the framing. Names: kept when set; else the same voice as a
// named line or scene; else the AI from the transcript and on-screen text (then by voice again).
// v4: the clip's main voice when it is heard most of the time (share of the clip)
function mainVoice(turns, len, share) {
  const tot = {};
  for (const [a, b, v] of turns || []) tot[v] = (tot[v] || 0) + (b - a);
  const [v, d] = Object.entries(tot).sort((x, y) => y[1] - x[1])[0] || [];
  return v !== undefined && d >= len * share ? String(v) : null;
}
// v4: the voice overrules a name guessed from the words. A clip whose clear voice is the one
// heard in other clips that all carry one other name takes that name, when the name it has is
// shown to be wrong: that person speaks with a different voice in another clip, or the voice's
// name is on 3+ clips. Returns [index, name] pairs.
export function voiceFix(main, names) {
  const key = (x) => String(x || "").split(",")[0].trim().toLowerCase();
  const out = [];
  main.forEach((v, k) => {
    if (v === null || !names[k]) return;
    const same = main.map((x, j) => (j !== k && x === v && names[j] ? j : -1)).filter((j) => j >= 0);
    const keys = new Set(same.map((j) => key(names[j])));
    if (!same.length || keys.size !== 1 || keys.has(key(names[k]))) return;
    const elsewhere = main.some((x, j) => j !== k && x !== null && x !== v && key(names[j]) === key(names[k]));
    if (same.length >= 3 || elsewhere) out.push([k, names[same[0]]]);
  });
  return out;
}
// v4: a clip still shown whole (a wide panel shot where the faces are too small to tell who
// talks): the half minute either side, where the others talk in the same shot, shows which seat
// is whose voice; the frame then follows the voice heard in the clip. Fills tracks in place.
async function seatsFromAround(p, spans, tracks, update) {
  const miss = tracks.map((x, k) => (x?.wide && spans[k].len > 1 ? k : -1)).filter((k) => k >= 0);
  if (!miss.length) return 0;
  const CTX = 30;
  const all = [];
  for (const k of miss) {
    const s = spans[k];
    const e = s.start + s.len;
    all.push({ start: s.start, len: s.len, speaker: "", k });
    // the context stays inside the span's own video
    const [lo, hi] = boundsAt(videoRef(p), s.start, p.duration || e + CTX);
    if (s.start - lo > 3) all.push({ start: Math.max(lo, s.start - CTX), len: Math.min(CTX, s.start - lo), speaker: "" });
    const room = hi - e;
    if (room > 3) all.push({ start: e, len: Math.min(CTX, room), speaker: "" });
  }
  update({ step: "Finding who sits where in the wide shots" });
  const v = await findVoicesSaved(videoRef(p), all);
  if (!v?.clips) return 0;
  all.forEach((c, j) => (c.turns = v.clips[j] || []));
  const tr = await findFaces4(videoRef(p), all, FACE_OPTS);
  let n = 0;
  all.forEach((c, j) => {
    if (c.k !== undefined && tr[j] && !tr[j].wide) (tracks[c.k] = tr[j]), (n += 1);
  });
  return n;
}

// The pieces whose speaker the Preview follows: the shown lines and the scenes, in source time.
function framingItems(p) {
  const cues = p.srtText ? parseSrt(p.srtText) : [];
  const short = tidyShort(p.short, p.duration);
  const placed = placeQuotes(short.quotes, cues, short.look.quoteMax, short.look, short.look.tighten || short.look.wholeSentences ? cachedSilence(p) : null, sourcesOf(p));
  const items = [
    ...placed.quotes.filter((q) => q.use && q.start !== null).map((q) => ({ id: q.id, start: q.start, end: q.end, speaker: q.speaker })),
    ...short.segments.map((x) => ({ id: x.id, start: x.start, end: x.end, speaker: x.speaker })),
  ].filter((it) => it.end > it.start + 0.3);
  return { items, faceId: short.look.faceId !== false };
}
// what the saved result was found for; a change (a line moved, a clip added) makes it out of date
export function framingKey(p) {
  const { items, faceId } = framingItems(p);
  return JSON.stringify([faceId, ...items.map((it) => [it.id, Math.round(it.start * 10), Math.round(it.end * 10), it.speaker || ""])]);
}
export function readFraming(p, dir) {
  try {
    const f = JSON.parse(fs.readFileSync(path.join(dir, "framing.json"), "utf8"));
    return { ...f, stale: f.key !== framingKey(p) };
  } catch {
    return null;
  }
}
// v4: where the speaker is in every line and scene, found before the Short is made, so the
// Preview can follow them. The same finder (and its saved answers) the render uses.
export async function findFraming(p, dir, update) {
  if (!fs.existsSync(FACE_MODEL4)) throw Object.assign(new Error("The face finder isn't installed yet. Open Settings → Models and download “YuNet face detector”, then try again."), { status: 400, needsModel: true });
  const { items, faceId: useFaceId } = framingItems(p);
  if (!items.length) throw new Error("Add some lines or scenes first.");
  const key = framingKey(p);
  const spans = items.map((it) => ({ start: it.start, len: Math.max(0.5, it.end - it.start), speaker: it.speaker || "" }));
  update({ step: `Listening for who talks in ${items.length} pieces`, progress: 0.1 });
  try {
    const voices = await findVoicesSaved(videoRef(p), spans);
    spans.forEach((s, k) => (s.turns = voices?.clips?.[k] || []));
  } catch (e) {
    update({ log: `Voices not used (${e.message}).` });
  }
  const faceId = useFaceId ? faceIdFor(p, dir, spans) : null;
  if (faceId) update({ log: `Telling the speakers apart by face: ${Object.keys(faceId.photos).length} photo(s).` });
  update({ step: `Finding the speaker in ${items.length} pieces`, progress: 0.3 });
  const tracks = await findFaces4Shots(videoRef(p), spans, { ...FACE_OPTS, ...(faceId ? { faceId } : {}) });
  const shotsOf = (tr, len) => {
    const one = (x, a, b) => ({ a, b, wide: !!x?.wide || !x?.t?.length, t: (x?.t || [0]).map((v) => Math.round(v * 100) / 100), x: (x?.x || [0.5]).map((v) => Math.round(v * 1000) / 1000) });
    return tr?.shots?.length ? tr.shots.map((sh) => one(sh, sh.a, sh.b)) : [one(tr, 0, len)];
  };
  const out = { key, at: new Date().toISOString(), items: {} };
  items.forEach((it, k) => (out.items[it.id] = { start: it.start, end: it.end, shots: shotsOf(tracks[k], it.end - it.start) }));
  const found = items.filter((_, k) => tracks[k] && !tracks[k].wide).length;
  update({ log: found === items.length ? `Found the speaker in all ${found} pieces.` : `Found the speaker in ${found} of ${items.length} pieces; the others show the whole frame.`, progress: 1 });
  const tmp = path.join(dir, "framing.json.tmp");
  fs.writeFileSync(tmp, JSON.stringify(out));
  fs.renameSync(tmp, path.join(dir, "framing.json"));
  return { ...out, stale: false };
}

export async function checkSpeakers(p, { engine, ollamaModel }, update) {
  const cues = p.srtText ? parseSrt(p.srtText) : [];
  const short = tidyShort(p.short, p.duration);
  const placed = placeQuotes(short.quotes, cues, short.look.quoteMax, short.look, short.look.tighten || short.look.wholeSentences ? cachedSilence(p) : null, sourcesOf(p));
  const items = [
    ...placed.quotes.filter((q) => q.start !== null && q.text).map((q) => ({ id: q.id, kind: "line", start: q.start, end: q.end, speaker: q.speaker })),
    ...short.segments.map((s) => ({ id: s.id, kind: "scene", start: s.start, end: s.end, speaker: s.speaker })),
  ];
  if (!items.length) throw new Error("Add some lines or scenes first.");
  const spans = items.map((it) => ({ start: it.start, len: Math.max(0.5, it.end - it.start), speaker: it.speaker || "" }));
  update({ step: `Listening for who speaks in ${items.length} lines and scenes`, progress: 0.1 });
  const voices = await findVoicesSaved(videoRef(p), spans);
  const main = spans.map((s, k) => {
    s.turns = voices?.clips?.[k] || [];
    const tot = {};
    for (const [a, b, v] of s.turns) tot[v] = (tot[v] || 0) + (b - a);
    const [v, d] = Object.entries(tot).sort((x, y) => y[1] - x[1])[0] || [];
    return v !== undefined && d >= s.len * 0.5 ? String(v) : null;
  });
  if (voices) update({ log: `Heard ${voices.voices} voice${voices.voices === 1 ? "" : "s"}.` });
  else update({ log: "Voice models not installed (Models page): names come from the AI only." });
  const byVoice = () => {
    const nameOf = {};
    main.forEach((v, k) => v !== null && items[k].speaker && (nameOf[v] ||= items[k].speaker));
    let n = 0;
    main.forEach((v, k) => {
      if (v !== null && !items[k].speaker && nameOf[v]) (items[k].speaker = nameOf[v]), (n += 1);
    });
    return n;
  };
  let n = byVoice();
  if (n) update({ log: `Named ${n} by voice.` });
  // v3: names that are incomplete (first name only, or no title/organisation) go to the AI too,
  // with the current guess, and are only replaced by a more complete name for the same person
  const left = items.filter((it) => !it.speaker || incompleteName(it.speaker));
  const before = new Map(left.map((it) => [it, it.speaker]));
  for (let k = 0; k < left.length; k += MAX_SCENES) {
    const part = left.slice(k, k + MAX_SCENES);
    update({ step: "The AI is naming who speaks…", progress: 0.35 });
    try {
      const named = await findClipSpeakers({ ...p, short: { ...short, segments: part.map((it) => ({ start: it.start, end: it.end })) } }, { engine, ollamaModel }, update);
      named.segments.forEach((x, j) => {
        const old = before.get(part[j]) || "";
        if (x.speaker && (!old || completeness(x.speaker) > completeness(old))) part[j].speaker = x.speaker;
      });
    } catch (e) {
      update({ log: `The AI couldn't name them (${e.message}).` });
    }
  }
  // a first name only: the full name from the on-screen name cards, when exactly one matches
  const screen = await screenText(p, () => {});
  let fixed = 0;
  for (const it of items) {
    const full = it.speaker && fullNameOnScreen(it.speaker, screen);
    if (full) (it.speaker = full), (fixed += 1);
  }
  if (fixed) update({ log: `Completed ${fixed} name(s) from the on-screen name cards.` });
  // v4: every name as the event data has it (full name, official title, organisation)
  const people = p.agenda?.session?.people || [];
  if (people.length) {
    let r = 0;
    for (const it of items) {
      const line = it.speaker && toRoster(it.speaker, people);
      if (line && line !== it.speaker) (it.speaker = line), (r += 1), (fixed += 1);
    }
    update({ log: r ? `Matched ${r} name(s) to the event's speaker list.` : "All names already match the event's speaker list." });
  }
  // v4: a name the voice clearly contradicts is corrected
  const sceneNo = (it) => (it.kind === "scene" ? `Scene ${short.segments.findIndex((s) => s.id === it.id) + 1}` : `The line at ${hms(it.start)}`);
  const byVoiceFix = new Set();
  for (const [k, name] of voiceFix(spans.map((s) => mainVoice(s.turns, s.len, 0.7)), items.map((it) => it.speaker))) {
    update({ log: `⚠ ${sceneNo(items[k])} was named ${items[k].speaker.split(",")[0]}, but it's the voice of ${name.split(",")[0]} (as in their other clips): renamed. Check it in the clip editor.` });
    items[k].speaker = name;
    byVoiceFix.add(items[k].id);
  }
  const better = items.filter((it) => before.has(it) && before.get(it) && it.speaker !== before.get(it)).length;
  if (better) update({ log: `Completed or corrected ${better} incomplete name(s).` });
  n = byVoice();
  if (n) update({ log: `Named ${n} more by voice.` });
  update({ step: "Finding where each speaker sits", progress: 0.6 });
  let tracks = [];
  try {
    tracks = await findFaces4Shots(videoRef(p), spans, FACE_OPTS);
    const w = await seatsFromAround(p, spans, tracks, update);
    if (w) update({ log: `Found the speaker in ${w} wide shot(s) from the half minute around them.` });
  } catch (e) {
    update({ log: `Couldn't find faces (${e.message}).` });
  }
  const check = { at: new Date().toISOString(), items: {} };
  items.forEach((it, k) => {
    const tr = tracks[k] || { t: [0], x: [0.5], wide: true };
    const mid = Math.max(0, (it.end - it.start) / 2);
    let j = 0;
    while (j + 1 < tr.t.length && tr.t[j + 1] <= mid) j += 1;
    check.items[it.id] = { t: it.start + mid, x: tr.x[j] ?? 0.5, y: Number.isFinite(tr.y) ? tr.y : 0.4, fw: Number.isFinite(tr.fw) ? tr.fw : 0.06, wide: !!tr.wide, voice: main[k], start: it.start, end: it.end };
  });
  const nameOf = Object.fromEntries(items.map((it) => [it.id, it.speaker || ""]));
  const changed = new Set(items.filter((it) => before.has(it) && it.speaker && it.speaker !== before.get(it)).map((it) => it.id));
  for (const id of byVoiceFix) changed.add(id);
  for (const it of items) if (fixed && it.speaker) changed.add(it.id);
  const followed = items.filter((it, k) => !tracks[k]?.wide).length;
  update({ log: `Named ${items.filter((it) => it.speaker).length} of ${items.length}; the camera follows the speaker in ${followed}.` });
  return {
    ...short,
    quotes: short.quotes.map((q) => ((!q.speaker || changed.has(q.id)) && nameOf[q.id] ? { ...q, speaker: nameOf[q.id] } : q)),
    segments: short.segments.map((s) => ((!s.speaker || changed.has(s.id)) && nameOf[s.id] ? { ...s, speaker: nameOf[s.id] } : s)),
    speakerCheck: check,
  };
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
  // v4: up to 3x, for wide stage shots where faces are tiny (still sharp enough from 1080p)
  return Math.max(1, Math.min(3, (Math.min(W, H) / 6) / facePx));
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

// gain: dB for the clip's own sound (its speaker brought to the voice level); voiceGain: dB for
// the voice-over (null: the old fixed 1.5x)
async function renderClipPiece({ video, info, it, W, H, look, track, out, framing, grade = "", gain = 0, voiceGain = null }) {
  const s = it.seg;
  const dur = it.t1 - it.t0;
  const args = ["-y", "-v", "error", ...inputAt(video, s.start, dur)];
  if (it.voiceWav) args.push("-i", it.voiceWav);
  const f = [clipVideo("0:v", "v", framing || look.framing, W, H, track, speakerZoom(look.zoom, track, info, framing === "split" && W > H ? W - even(W * 0.6) : W, framing === "split" && W <= H ? H - Math.round((H * 0.42) / 2) * 2 : H))];
  // v3: no dip to black at a cut inside a scene (between its parts); a quick sound fade only
  const fin = it.seg.cont ? "" : "fade=t=in:st=0:d=0.12,";
  const fout = it.seg.more ? "" : `fade=t=out:st=${Math.max(0, dur - 0.12).toFixed(3)}:d=0.12,`;
  const ain = it.seg.cont ? 0.03 : 0.08;
  // held to land the cut on a beat: the picture runs on, the sound fades where the clip ended
  const hold = it.hold || 0;
  const aout = hold ? Math.min(0.25, hold) : it.seg.more ? 0.03 : 0.15;
  const aoutAt = Math.max(0, hold ? dur - hold : dur - aout);
  const push = look.pushIn ? `${pushInFilter(W, H, { from: it.pushFrom || 0 })},` : "";
  const fadeV = `[v]${push}${grade ? `${grade},` : ""}${fin}${fout}null[vo]`;
  f.push(fadeV);
  const lift = gain ? `,volume=${gain.toFixed(2)}dB` : "";
  const clipA = info.hasAudio ? `[0:a]aresample=48000,aformat=channel_layouts=stereo${lift}` : `anullsrc=r=48000:cl=stereo`;
  if (it.voiceWav) {
    // Duck the clip sound under the voice-over, then let it come back up when the voice ends.
    const v = it.voiceDur + 0.1;
    const lo = look.underVoice;
    f.push(`${clipA},volume='if(lt(t,${v.toFixed(3)}),${lo},min(1,${lo}+(1-${lo})*(t-${v.toFixed(3)})/0.6))':eval=frame,apad[ca]`);
    const vo = voiceGain === null ? "volume=1.5" : `volume=${voiceGain.toFixed(2)}dB`;
    f.push(`[1:a]aresample=48000,aformat=channel_layouts=stereo,${vo},adelay=100|100,apad[va]`);
    f.push(`[ca][va]amix=inputs=2:duration=longest:normalize=0,afade=t=in:st=0:d=${ain},afade=t=out:st=${aoutAt.toFixed(3)}:d=${aout}[ao]`);
  } else {
    f.push(`${clipA},apad,afade=t=in:st=0:d=${ain},afade=t=out:st=${aoutAt.toFixed(3)}:d=${aout}[ao]`);
  }
  args.push("-filter_complex", f.join(";"), "-map", "[vo]", "-map", "[ao]", "-t", dur.toFixed(3), ...PIECE_ENCODE, out);
  await run("ffmpeg", args);
}

// v4: the stretch [a, b] (seconds into the clip) of a clip's speaker track, starting at 0.
// A clip that cuts between cameras has a track per shot: the piece takes the shot it is mostly
// in (whole frame when nobody was clear in that shot)
function sliceTrack(tr, a, b) {
  if (tr?.shots?.length) {
    const over = (x) => Math.min(b, x.b) - Math.max(a, x.a);
    const sh = [...tr.shots].sort((x, y) => over(y) - over(x))[0];
    const { shots, ...rest } = tr;
    // a piece across a cut between two framed shots: each shot's own position, in turn
    const both = tr.shots.filter((x) => over(x) > 0.1);
    if (both.length > 1 && both.every((x) => !x.wide)) {
      const t = [];
      const xs = [];
      for (const x of both) {
        const p = sliceTrack({ ...rest, ...x, t: x.t, x: x.x }, Math.max(a, x.a) - x.a, Math.min(b, x.b) - x.a);
        const off = Math.max(a, x.a) - a;
        (p?.t || [0]).forEach((tt, j) => { const at = Math.round((off + tt) * 1000) / 1000; if (!t.length || at > t[t.length - 1]) (t.push(at), xs.push(p?.x?.[j] ?? x.x[0])); });
        // hold the old position right up to the cut, then jump (no slow pan across it)
        if (x !== both[both.length - 1]) { const end = Math.round((Math.min(b, x.b) - a - 0.04) * 1000) / 1000; if (end > t[t.length - 1]) (t.push(end), xs.push(xs[xs.length - 1])); }
      }
      return { ...rest, ...sh, t, x: xs, a: undefined, b: undefined };
    }
    if (sh.wide) return { t: [0], x: [0.5], wide: true, ...(Number.isFinite(sh.y) ? { y: sh.y } : {}), why: "shot" };
    return sliceTrack({ ...rest, ...sh, t: sh.t, x: sh.x }, a - sh.a, b - sh.a);
  }
  if (!tr || tr.wide || !Array.isArray(tr.t) || !tr.t.length) return tr;
  let j = 0;
  while (j + 1 < tr.t.length && tr.t[j + 1] <= a) j += 1;
  const t = [0];
  const x = [tr.x[j]];
  tr.t.forEach((tt, k) => {
    if (tt > a && tt < b) t.push(Math.round((tt - a) * 1000) / 1000), x.push(tr.x[k]);
  });
  return { ...tr, t, x };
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
  const png = out.replace(/\.(mp4|mkv)$/, "-layers.png");
  await drawLayers({ W, H, out: png, dir, layers: c.layers });
  const args = ["-y", "-v", "error"];
  const f = [];
  const dim = c.bg.dim ?? 0.22;
  if (c.bg.type === "image" && c.bg.image && fs.existsSync(path.join(dir, c.bg.image))) {
    args.push(...(await imageInput(path.join(dir, c.bg.image), dur)));
    f.push(`[0:v]scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase,crop=${W * 2}:${H * 2},zoompan=z='min(1+on/900,1.08)':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${W}x${H}:fps=30,eq=brightness=${(-dim).toFixed(2)},setsar=1[bg]`);
  } else if (c.bg.type === "color") {
    args.push("-f", "lavfi", "-t", dur.toFixed(3), "-i", `color=c=${c.bg.color}:s=${W}x${H}:r=30`);
    f.push(`[0:v]setsar=1[bg]`);
  } else {
    args.push(...inputAt(video, c.bg.at || 0, dur));
    const blur = c.bg.blur ? `,boxblur=${Math.max(4, Math.round((18 * W) / 1080))}:3` : "";
    f.push(`[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}${blur},eq=brightness=${(-dim).toFixed(2)},fps=30,setsar=1[bg]`);
  }
  args.push("-loop", "1", "-t", dur.toFixed(3), "-i", png);
  f.push(`[bg][1:v]overlay=0:0:format=auto,format=yuv420p,fade=t=in:st=0:d=0.25,fade=t=out:st=${Math.max(0, dur - 0.25).toFixed(3)}:d=0.25[vo]`);
  if (it.voiceWav) {
    args.push("-i", it.voiceWav);
    f.push(`[2:a]aresample=48000,aformat=channel_layouts=stereo,volume=1.5,adelay=150|150,apad[ao]`);
  } else f.push(`anullsrc=r=48000:cl=stereo[ao]`);
  args.push("-filter_complex", f.join(";"), "-map", "[vo]", "-map", "[ao]", "-t", dur.toFixed(3), ...PIECE_ENCODE, out);
  await run("ffmpeg", args);
}

// One frame of the video, for the canvas editor's background (cached per time).
export async function frameAt(p, dir, t) {
  const at = Math.max(0, Math.min(p.duration - 0.1, Number(t) || 0));
  const name = `previews/frame-${at.toFixed(1)}.jpg`;
  const file = path.join(dir, name);
  if (!fs.existsSync(file)) {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await run("ffmpeg", ["-y", "-v", "error", ...inputAt(videoRef(p), at), "-frames:v", "1", "-vf", "scale=-2:960", "-q:v", "3", file]);
  }
  return file;
}

// v3: ffmpeg input arguments for a user's picture: a still repeats; an animated GIF or animated
// PNG (APNG, often named .png) plays on a loop. "-loop" only works on stills, so check first.
async function imageInput(file, dur) {
  let fmt = "";
  try {
    fmt = String(await run("ffprobe", ["-v", "error", "-show_entries", "format=format_name", "-of", "csv=p=0", file])).trim();
  } catch {}
  const t = dur ? ["-t", Number(dur).toFixed(3)] : [];
  if (/\b(gif|apng)\b/.test(fmt)) return ["-ignore_loop", "0", ...t, "-i", file];
  return ["-loop", "1", ...t, "-i", file];
}

// v3: the face finder keeps more candidates (small faces in wide stage shots) and learns a
// speaker's seat from a shot where only they were found talking
const FACE_OPTS = { topK: 5000, loneSeat: true };
// v4: the video's own name caption (a lower third with the speaker's name) in a clip's first
// seconds, read by OCR from the bottom of the picture: true when it names this speaker
const TESS = ["/opt/homebrew/bin/tesseract", "/usr/local/bin/tesseract", "/usr/bin/tesseract"].find((x) => fs.existsSync(x));
function ocr(png) {
  return new Promise((resolve) => {
    const pr = spawn(TESS, [png, "-", "--psm", "11"], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    pr.stdout.on("data", (d) => (out += d));
    pr.on("error", () => resolve(""));
    pr.on("close", () => resolve(out));
  });
}
async function ownNameCard(videoPath, t, len, speaker, dir) {
  const names = String(speaker || "").split(",")[0].split(/\s+/).map((x) => x.toLowerCase().replace(/[^\p{L}]/gu, "")).filter((x) => x.length >= 3);
  if (!names.length || !TESS) return false;
  const need = Math.min(2, names.length);
  for (const o of [0.5, 2, 3.5].filter((x) => x < len - 0.3)) {
    const png = path.join(dir, `card-${uid()}.png`);
    try {
      await run("ffmpeg", ["-v", "error", "-y", ...inputAt(videoPath, t + o), "-frames:v", "1", "-vf", "crop=iw:ih*0.45:0:ih*0.55", png]);
      const words = new Set((await ocr(png)).toLowerCase().split(/[^\p{L}]+/u));
      if (names.filter((w) => words.has(w)).length >= need) return true;
    } catch {
    } finally {
      await fsp.rm(png, { force: true });
    }
  }
  return false;
}

// v4: where the picture cuts to another camera inside a clip (seconds into it); saved per video
async function shotCuts(videoPath, start, len) {
  return (await cached("cuts", { video: videoPath, question: [+start.toFixed(3), +len.toFixed(3)] }, () => shotCutsRaw(videoPath, start, len))).value || [];
}
function shotCutsRaw(videoPath, start, len) {
  return new Promise((resolve) => {
    // frames half a second apart: a slide that animates in changes little from frame to frame
    // (0.05) but a lot over half a second (0.34); a talking close-up stays under 0.08
    const pr = spawn("ffmpeg", ["-hide_banner", "-ss", start.toFixed(3), "-t", len.toFixed(3), "-i", videoPath, "-an", "-vf", "fps=2,scale=320:-2,select='gt(scene,0.25)',showinfo", "-f", "null", "-"], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    pr.stderr.on("data", (d) => (err += d));
    pr.on("error", () => resolve(null));
    // null (not saved, read as no cuts) when ffmpeg did not finish, e.g. stopped
    pr.on("close", (code) => resolve(code !== 0 ? null : [...err.matchAll(/pts_time:([\d.]+)/g)].map((m) => +m[1] - 0.25).filter((t) => t > 0.4 && t < len - 0.4)));
  });
}
// who speaks when (scripts/voices.py), saved per video and clips; null (models missing) is not saved
// several videos: each listened to for its own clips; voice numbers are kept apart per video
async function findVoicesSaved(video, clips) {
  let base = 0;
  return perVideo(video, clips, async (file, cs) => {
    const r = await findVoicesOne(file, cs);
    if (!r?.clips) return r;
    const b = base;
    base += r.voices || 0;
    return b ? { ...r, clips: r.clips.map((ts) => (ts || []).map(([x, y, v]) => [x, y, v + b])) } : r;
  }, { items: (r) => r.clips, whole: (list) => ({ clips: list.map((x) => x || []), voices: base }) });
}
async function findVoicesOne(video, clips) {
  const question = clips.map((c) => ({ start: c.start, len: c.len }));
  return (await cached("voices", { video, question, code: path.join(ROOT, "scripts", "voices.py") }, () => findVoices(video, clips))).value;
}

// v4: the speaker per shot: a clip that cuts from a close-up to the wide stage shot (or a slide)
// is looked at shot by shot, so each shot gets its own framing instead of one for the whole clip
// several videos: each looked at for its own clips (in its own times; the tracks are clip-relative)
async function findFaces4Shots(video, spans, opts = {}) {
  return perVideo(video, spans, (file, sp) => findFaces4ShotsOne(file, sp, opts));
}
async function findFaces4ShotsOne(moviePath, spans, opts = {}, extra = null) {
  const parts = [];
  const cutsOf = [];
  for (const [k, s] of spans.entries()) {
    const edges = [0];
    // camera cuts, and (second round) where a PTZ camera zoomed between a close-up and the panel
    const all = [...(await shotCuts(moviePath, s.start, s.len)), ...(extra?.[k] || [])].sort((x, y) => x - y);
    for (const c of all) if (c - edges[edges.length - 1] >= 1) edges.push(c); // flashes and wipes: one cut
    if (edges.length > 1 && s.len - edges[edges.length - 1] < 1) edges.pop();
    edges.push(s.len);
    cutsOf.push(edges);
    for (let i = 0; i + 1 < edges.length; i++) parts.push({ k, a: edges[i], b: edges[i + 1] });
  }
  const sub = parts.map(({ k, a, b }) => {
    const s = spans[k];
    const turns = (s.turns || []).map(([x, y, v]) => [Math.max(0, x - a), Math.min(b - a, y - a), v]).filter(([x, y]) => y - x > 0.05);
    return { ...s, start: s.start + a, len: b - a, turns };
  });
  const tr = await findFaces4One(moviePath, parts.length === spans.length ? spans : sub, opts);
  // a layout change with no hard cut (one camera zooming in and out): looked at again in pieces
  if (!extra) {
    const more = spans.map(() => []);
    let any = false;
    parts.forEach((q, i) => {
      for (const c of tr[i]?.layoutCuts || []) {
        const at = q.a + c;
        if (!cutsOf[q.k].some((e) => Math.abs(e - at) < 1)) (more[q.k].push(at), (any = true));
      }
    });
    if (any) {
      opts.onLayout?.(more.reduce((a, m) => a + m.length, 0));
      return findFaces4ShotsOne(moviePath, spans, opts, more);
    }
  }
  if (parts.length === spans.length) return tr;
  return spans.map((s, k) => {
    const mine = parts.map((q, i) => ({ q, t: tr[i] })).filter((o) => o.q.k === k);
    if (mine.length === 1) return mine[0].t;
    const shots = mine.map(({ q, t }) => ({ ...t, a: q.a, b: q.b }));
    const main = shots.filter((x) => !x.wide).sort((x, y) => y.b - y.a - (x.b - x.a))[0];
    if (!main) return { t: [0], x: [0.5], wide: true, shots, ...(Number.isFinite(shots[0].y) ? { y: shots[0].y } : {}) };
    const t = [];
    const x = [];
    for (const sh of shots) if (!sh.wide) sh.t.forEach((tt, j) => (t.push(Math.round((sh.a + tt) * 1000) / 1000), x.push(sh.x[j])));
    const { a, b, ...m } = main;
    return { ...m, t, x, shots };
  });
}

// v4: the speaker finder on full-size frames (scripts/signals1-faces.py); v2/v3 keep scripts/faces.py.
// Saved per video and question (analysis-cache.js): a second shape or a render again reads it back.
async function findFaces4(video, clips, opts = {}) {
  return perVideo(video, clips, (file, cs) => findFaces4One(file, cs, opts));
}
async function findFaces4One(moviePath, clips, opts = {}) {
  const { onLayout, ...o } = opts;
  const question = { clips: clips.map((c) => ({ start: c.start, len: c.len, speaker: c.speaker || "", turns: c.turns || [] })), opts: o };
  return (await cached("signals1-faces", { video: moviePath, question, code: path.join(ROOT, "scripts", "signals1-faces.py") }, () => findFaces4Raw(moviePath, clips, opts))).value;
}
const FACE_MODEL4 = path.join(os.homedir(), ".cache", "recap-faces", "face_detection_yunet_2023mar.onnx");
const FACE_ID_MODEL = path.join(os.homedir(), ".cache", "recap-faces", "face_recognition_sface_2021dec.onnx");
// The speakers' photos (event agenda) for the clips' speakers, so signals1-faces.py can tell who is who
// by face (SFace, Models page); null without the model or photos.
function faceIdFor(p, dir, spans) {
  if (!fs.existsSync(FACE_ID_MODEL)) return null;
  const photos = {};
  for (const s of spans) {
    const rel = s.speaker && p.agenda?.photos?.[s.speaker];
    const file = rel && (path.isAbsolute(rel) ? rel : path.join(dir, rel));
    if (file && fs.existsSync(file)) photos[s.speaker] = file;
  }
  return Object.keys(photos).length ? { model: FACE_ID_MODEL, photos } : null;
}
function findFaces4Raw(moviePath, clips, opts = {}) {
  return new Promise((resolve, reject) => {
    const pr = spawn(path.join(ROOT, "tts-env", "bin", "python"), [path.join(ROOT, "scripts", "signals1-faces.py")], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    pr.stdout.on("data", (d) => (out += d));
    pr.stderr.on("data", (d) => (err += d));
    pr.on("error", reject);
    pr.on("close", (code) => {
      try {
        const r = JSON.parse(out);
        if (r.error) return reject(new Error(r.error));
        resolve(r);
      } catch {
        reject(new Error(`Finding faces failed (${code}): ${err.split("\n").filter((l) => !/WARN/.test(l)).slice(-3).join(" ")}`));
      }
    });
    const { onLayout, ...o } = opts;
    pr.stdin.end(JSON.stringify({ video: moviePath, model: FACE_MODEL4, clips: clips.map((c) => ({ start: c.start, len: c.len, speaker: c.speaker || "", turns: c.turns || [] })), step: 0.5, ...o }));
  });
}

// v3: who goes in the montage: the Speakers card's included people, else everyone Check
// speakers named (one each, preferring a shot where the face was found)
function montagePeople(short, photos = {}) {
  const card = (short.speakersCard?.people || []).filter((x) => x.include && x.speaker);
  if (card.length) return card.slice(0, 6).map((x) => (x.photo ? x : { ...x, photo: photos[x.speaker] || "" }));
  const items = short.speakerCheck?.items || {};
  const seen = new Map();
  for (const x of [...(short.quotes || []), ...short.segments]) {
    const it = items[x.id];
    if (!x.speaker || !it) continue;
    const prev = seen.get(x.speaker);
    if (!prev || (prev.wide && !it.wide)) seen.set(x.speaker, { ...it, speaker: x.speaker, photo: photos[x.speaker] || "" });
  }
  return [...seen.values()].slice(0, 6);
}

// a square photo of one person: their own picture, or the face cut from the video
async function facePhoto(p, dir, x, S, vw, vh, f) {
  const own = x.photo && fs.existsSync(path.join(dir, x.photo)) ? path.join(dir, x.photo) : "";
  if (own) return run("ffmpeg", ["-y", "-v", "error", "-i", own, "-vf", `scale=${S}:${S}:force_original_aspect_ratio=increase,crop=${S}:${S}`, "-frames:v", "1", f]);
  // several videos: the size of the one the face is in
  const src = p.sources?.length > 1 ? p.sources.find((s) => s.id === partAt(videoRef(p), x.t).id) : null;
  if (src?.width) (vw = src.width), (vh = src.height);
  const side = Math.round(Math.min(vh, Math.max(0.05, x.fw * 2.6) * vw) / 2) * 2;
  const cx = Math.round(Math.max(0, Math.min(vw - side, x.x * vw - side / 2)));
  const cy = Math.round(Math.max(0, Math.min(vh - side, x.y * vh - side / 2)));
  return run("ffmpeg", ["-y", "-v", "error", ...inputAt(videoRef(p), x.t), "-frames:v", "1", "-vf", `crop=${side}:${side}:${cx}:${cy},scale=${S}:${S}`, f]);
}

// v3: the speaker montage: one person after another, their round photo swinging in from the
// side with an accent ring, the name rising beneath it and the role after, then out the other
// way; a blurred frame of the talk behind.
async function renderMontagePiece({ p, dir, W, H, info, look, people, bgAt, len, work, out, tag }) {
  const vw = info.width || 1920;
  const vh = info.height || 1080;
  const sd = path.join(work, `montage-${tag}`);
  await fsp.mkdir(sd, { recursive: true });
  const u = Math.min(W, H) / 1080;
  const S = Math.round(Math.min(W * 0.62, H * 0.42) / 2) * 2;
  const ring = Math.max(4, Math.round(10 * u));
  const per = 1.1;
  const t0 = 0.25;
  const faces = [];
  for (let k = 0; k < people.length; k++) {
    const f = path.join(sd, `face_${k}.png`);
    await facePhoto(p, dir, people[k], S, vw, vh, f);
    faces.push(f);
  }
  const font = look.font && look.font !== "auto" ? look.font : "Helvetica Neue";
  const accentHex = look.accent || "#FFD400";
  const cxp = Math.round((W - S) / 2);
  const cyp = Math.round(H * (W > H ? 0.12 : 0.24));
  const ty = cyp + S + Math.round(60 * u);
  const ass = [
    "[Script Info]", "ScriptType: v4.00+", `PlayResX: ${W}`, `PlayResY: ${H}`, "WrapStyle: 0", "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: N,${font},${Math.round(76 * u)},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,0,${Math.max(1, Math.round(3 * u))},8,0,0,0,1`,
    `Style: R,${font},${Math.round(40 * u)},&H00DDDDDD,&H00DDDDDD,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,0,${Math.max(1, Math.round(2 * u))},8,0,0,0,1`,
    "", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];
  const fit = (txt, size) => Math.max(Math.round(size * 0.55), Math.min(size, Math.floor((W - 100 * u) / Math.max(1, txt.length * 0.55))));
  people.forEach((x, k) => {
    const [name, ...rest] = x.speaker.split(",").map((v) => v.trim());
    const role = rest.join(", ");
    const a = t0 + k * per;
    const b = a + per;
    const ns = fit(name, Math.round(76 * u));
    ass.push(`Dialogue: 2,${assTime(a + 0.15)},${assTime(b - 0.05)},N,,0,0,0,,{\\an8\\fs${ns}\\clip(0,${ty},${W},${ty + Math.round(ns * 1.3)})\\move(${W / 2},${ty + ns},${W / 2},${ty},0,260)\\fad(0,120)}${assText(name.toUpperCase())}`);
    if (role) {
      const rs = fit(role, Math.round(40 * u));
      ass.push(`Dialogue: 2,${assTime(a + 0.3)},${assTime(b - 0.05)},R,,0,0,0,,{\\an8\\pos(${W / 2},${ty + Math.round(ns * 1.3)})\\fs${rs}\\fad(180,120)}${assText(role)}`);
    }
  });
  const assFile = path.join(sd, "montage.ass");
  await fsp.writeFile(assFile, ass.join("\n") + "\n");
  const esc = (f) => f.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
  const args = ["-y", "-v", "error", ...inputAt(videoRef(p), Math.max(0, bgAt), len)];
  for (const f of faces) args.push("-loop", "1", "-t", len.toFixed(3), "-i", f);
  const f = [`[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=28:2,eq=brightness=-0.32:saturation=0.6,setsar=1,fps=30[bg]`];
  const r = S / 2;
  const R = r + ring;
  f.push(`color=c=${accentHex.replace("#", "0x")}:s=${R * 2}x${R * 2}:d=${len.toFixed(3)},format=yuva444p,geq=lum='p(X,Y)':cb='p(X,Y)':cr='p(X,Y)':a='if(lte(hypot(X-${R},Y-${R}),${R - 1}),255,0)',split=${faces.length}${faces.map((_, k) => `[ring${k}]`).join("")}`);
  let last = "bg";
  faces.forEach((_, k) => {
    const a = t0 + k * per;
    const b = a + per;
    // in from the right (eased) over 0.28 s, hold, out to the left over 0.22 s
    const xin = `if(lt(t,${(a + 0.28).toFixed(3)}),${cxp}+${W}*pow(1-(t-${a.toFixed(3)})/0.28,3),if(gt(t,${(b - 0.22).toFixed(3)}),${cxp}-${W}*pow((t-${(b - 0.22).toFixed(3)})/0.22,2),${cxp}))`;
    f.push(`[${k + 1}:v]format=yuva444p,geq=lum='p(X,Y)':cb='p(X,Y)':cr='p(X,Y)':a='if(lte(hypot(X-${r},Y-${r}),${r - 1}),255,0)'[f${k}]`);
    f.push(`[${last}][ring${k}]overlay=x='${xin}-${ring}':y=${cyp - ring}:enable='between(t,${a.toFixed(3)},${b.toFixed(3)})'[o${k}a]`);
    f.push(`[o${k}a][f${k}]overlay=x='${xin}':y=${cyp}:enable='between(t,${a.toFixed(3)},${b.toFixed(3)})'[o${k}]`);
    last = `o${k}`;
  });
  f.push(`[${last}]ass='${esc(assFile)}':fontsdir='${esc(FONTS_DIR)}',format=yuv420p,fade=t=in:st=0:d=0.2,fade=t=out:st=${Math.max(0, len - 0.25).toFixed(3)}:d=0.25[vo]`);
  f.push("anullsrc=r=48000:cl=stereo[ao]");
  args.push("-filter_complex", f.join(";"), "-map", "[vo]", "-map", "[ao]", "-t", len.toFixed(3), ...PIECE_ENCODE, out);
  await run("ffmpeg", args);
}

// v3: the speakers card: a blurred frame of the talk behind round photos (cut from the video
// where Check speakers found each face, or the user's own), each with the name and role.
async function renderSpeakersPiece({ p, dir, W, H, info, look, sc, bgAt, len, work, out }) {
  const people = sc.people.filter((x) => x.include && x.speaker).slice(0, 6);
  const vw = info.width || 1920;
  const vh = info.height || 1080;
  const sd = path.join(work, "speakers");
  await fsp.mkdir(sd, { recursive: true });
  const land = W > H;
  const n = people.length;
  const cols = land ? n : n <= 3 ? 1 : 2;
  const rows = Math.ceil(n / cols);
  const u = Math.min(W, H) / 1080;
  const S = Math.round((land ? Math.min(H * 0.34, (W * 0.8) / n) : cols === 1 ? W * 0.26 : W * 0.3) / 2) * 2;
  // the photos: square, then round
  const faces = [];
  for (let k = 0; k < n; k++) {
    const x = people[k];
    const f = path.join(sd, `face_${k}.png`);
    await facePhoto(p, dir, x, S, vw, vh, f);
    faces.push(f);
  }
  // where each person goes
  const titleH = Math.round(H * (land ? 0.2 : 0.16));
  const cellW = W / cols;
  const textH = Math.round(150 * u);
  const blockH = cols === 1 && !land ? S : S + textH;
  const gap = Math.round((land ? 0 : 60) * u);
  const gridH = rows * blockH + (rows - 1) * gap;
  const top0 = Math.round(titleH + Math.max(0, (H - titleH - gridH) / 2 - 40 * u));
  const spots = people.map((_, k) => {
    const r = Math.floor(k / cols);
    const c = k % cols;
    const left = cols === 1 && !land ? Math.round(W * 0.1) : Math.round(c * cellW + (cellW - S) / 2);
    return { x: left, y: Math.round(top0 + r * (blockH + gap)) };
  });
  // the words, as subtitles over the picture
  const font = look.font && look.font !== "auto" ? look.font : "Helvetica Neue";
  const fs1 = Math.round(52 * u);
  const fs2 = Math.round(34 * u);
  const ass = [
    "[Script Info]", "ScriptType: v4.00+", `PlayResX: ${W}`, `PlayResY: ${H}`, "WrapStyle: 0", "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: T,${font},${Math.round(70 * u)},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,2,0,1,0,${Math.max(1, Math.round(3 * u))},8,0,0,0,1`,
    `Style: N,${font},${fs1},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,0,${Math.max(1, Math.round(2 * u))},7,0,0,0,1`,
    `Style: R,${font},${fs2},&H00DDDDDD,&H00DDDDDD,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,0,${Math.max(1, Math.round(2 * u))},7,0,0,0,1`,
    "", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];
  const end = assTime(len);
  const accent = assColor(look.accent || "#FFD400");
  if (sc.title) ass.push(`Dialogue: 1,${assTime(0.1)},${end},T,,0,0,0,,{\\an8\\pos(${W / 2},${Math.round(titleH * 0.42)})\\fad(300,200)}${assText(sc.title.toUpperCase())}`);
  if (sc.title) ass.push(`Dialogue: 1,${assTime(0.3)},${end},T,,0,0,0,,{\\an8\\p1\\pos(${W / 2 - Math.round(60 * u)},${Math.round(titleH * 0.42 + 95 * u)})\\1c${accent}\\bord0\\shad0\\fad(300,200)}m 0 0 l ${Math.round(120 * u)} 0 l ${Math.round(120 * u)} ${Math.round(6 * u)} l 0 ${Math.round(6 * u)}{\\p0}`);
  const wrapTo = (str, size, maxw) => {
    const words = String(str).split(/\s+/);
    const lines = [];
    let cur = "";
    for (const w of words) {
      const t = cur ? `${cur} ${w}` : w;
      if (cur && t.length * size * 0.52 > maxw) (lines.push(cur), (cur = w));
      else cur = t;
    }
    if (cur) lines.push(cur);
    return lines.slice(0, 3).join("\\N");
  };
  people.forEach((x, k) => {
    const [name, ...rest] = x.speaker.split(",").map((v) => v.trim());
    const role = rest.join(", ");
    const at = assTime(0.35 + k * 0.18);
    const sp = spots[k];
    if (cols === 1 && !land) {
      const tx = sp.x + S + Math.round(40 * u);
      const maxw = W - tx - Math.round(50 * u);
      ass.push(`Dialogue: 2,${at},${end},N,,0,0,0,,{\\an4\\pos(${tx},${sp.y + S / 2 - Math.round((role ? 30 : 0) * u)})\\fad(300,200)}${assText(wrapTo(name, fs1, maxw)).replace(/\\\\N/g, "\\N")}`);
      if (role) ass.push(`Dialogue: 2,${at},${end},R,,0,0,0,,{\\an7\\pos(${tx},${sp.y + S / 2 + Math.round(10 * u)})\\fad(300,200)}${assText(wrapTo(role, fs2, maxw)).replace(/\\\\N/g, "\\N")}`);
    } else {
      const cx = sp.x + S / 2;
      const maxw = cellW - Math.round(40 * u);
      ass.push(`Dialogue: 2,${at},${end},N,,0,0,0,,{\\an8\\pos(${Math.round(cx)},${sp.y + S + Math.round(16 * u)})\\fs${Math.round(fs1 * 0.85)}\\fad(300,200)}${assText(wrapTo(name, fs1 * 0.85, maxw)).replace(/\\\\N/g, "\\N")}`);
      if (role) ass.push(`Dialogue: 2,${at},${end},R,,0,0,0,,{\\an8\\pos(${Math.round(cx)},${sp.y + S + Math.round(16 * u + fs1 * 0.95)})\\fs${Math.round(fs2 * 0.9)}\\fad(300,200)}${assText(wrapTo(role, fs2 * 0.9, maxw)).replace(/\\\\N/g, "\\N")}`);
    }
  });
  const assFile = path.join(sd, "speakers.ass");
  await fsp.writeFile(assFile, ass.join("\n") + "\n");
  const esc = (f) => f.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
  const args = ["-y", "-v", "error", ...inputAt(videoRef(p), Math.max(0, bgAt), len)];
  for (const f of faces) args.push("-loop", "1", "-t", len.toFixed(3), "-i", f);
  const f = [`[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=24:2,eq=brightness=-0.28:saturation=0.7,setsar=1,fps=30[bg]`];
  let last = "bg";
  faces.forEach((_, k) => {
    const r = S / 2;
    const ring = Math.max(3, Math.round(6 * u));
    f.push(`[${k + 1}:v]format=yuva444p,geq=lum='p(X,Y)':cb='p(X,Y)':cr='p(X,Y)':a='if(lte(hypot(X-${r},Y-${r}),${r - 1}),255,0)',fade=t=in:st=${(0.3 + k * 0.18).toFixed(2)}:d=0.35:alpha=1[f${k}]`);
    f.push(`color=c=${(look.accent || "#FFD400").replace("#", "0x")}:s=${S + ring * 2}x${S + ring * 2}:d=${len.toFixed(3)},format=yuva444p,geq=lum='p(X,Y)':cb='p(X,Y)':cr='p(X,Y)':a='if(lte(hypot(X-${r + ring},Y-${r + ring}),${r + ring - 1}),255,0)',fade=t=in:st=${(0.3 + k * 0.18).toFixed(2)}:d=0.35:alpha=1[r${k}]`);
    f.push(`[${last}][r${k}]overlay=${spots[k].x - ring}:${spots[k].y - ring}[o${k}a]`);
    f.push(`[o${k}a][f${k}]overlay=${spots[k].x}:${spots[k].y}[o${k}]`);
    last = `o${k}`;
  });
  f.push(`[${last}]ass='${esc(assFile)}':fontsdir='${esc(FONTS_DIR)}',format=yuv420p,fade=t=in:st=0:d=0.25,fade=t=out:st=${Math.max(0, len - 0.25).toFixed(3)}:d=0.25[vo]`);
  f.push("anullsrc=r=48000:cl=stereo[ao]");
  args.push("-filter_complex", f.join(";"), "-map", "[vo]", "-map", "[ao]", "-t", len.toFixed(3), ...PIECE_ENCODE, out);
  await run("ffmpeg", args);
}

async function renderCardPiece({ video, dir, it, W, H, out, accent, hasAudio = false }) {
  const c = it.card;
  const dur = it.t1 - it.t0;
  const args = ["-y", "-v", "error"];
  const f = [];
  if (CANVAS_CARDS && c.layers?.length) return renderLayeredCard({ video, dir, it, W, H, out });
  if (c.style === "editorial") {
    const png = out.replace(/\.(mp4|mkv)$/, ".jpg");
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
    args.push("-filter_complex", f.join(";"), "-map", "[vo]", "-map", "[ao]", "-t", dur.toFixed(3), ...PIECE_ENCODE, out);
    return run("ffmpeg", args);
  }
  // input 0: background
  if (c.bg.type === "image" && c.bg.image && fs.existsSync(path.join(dir, c.bg.image))) {
    args.push(...(await imageInput(path.join(dir, c.bg.image), dur)));
    // slow push-in so a still doesn't look frozen
    f.push(`[0:v]scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase,crop=${W * 2}:${H * 2},zoompan=z='min(1+on/900,1.08)':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${W}x${H}:fps=30,setsar=1[bg]`);
  } else if (c.bg.type === "color") {
    args.push("-f", "lavfi", "-t", dur.toFixed(3), "-i", `color=c=${c.bg.color}:s=${W}x${H}:r=30`);
    f.push(`[0:v]setsar=1[bg]`);
  } else if (c.bg.type === "video") {
    // a part of the uploaded video plays behind the card, sharp and a little darker
    args.push(...inputAt(video, c.bg.at || 0, dur));
    const dim = c.bg.dim ?? 0.22;
    f.push(clipVideo("0:v", "bv", c.bg.fit === "whole" ? "full" : "crop", W, H, null).replace(/\[bv\]$/, `,eq=brightness=${(-dim).toFixed(2)}[bg]`));
  } else {
    // a blurred, darkened moment of the video itself
    args.push(...inputAt(video, c.bg.at || 0, dur));
    f.push(`[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=${Math.max(4, Math.round((18 * W) / 1080))}:3,eq=brightness=-0.22:saturation=0.8,fps=30,setsar=1[bg]`);
  }
  let last = "bg";
  // input 1: logo (optional)
  if (c.logo?.image && fs.existsSync(path.join(dir, c.logo.image))) {
    args.push(...(await imageInput(path.join(dir, c.logo.image), dur)));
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
  args.push("-filter_complex", f.join(";"), "-map", "[vo]", "-map", "[ao]", "-t", dur.toFixed(3), ...PIECE_ENCODE, out);
  await run("ffmpeg", args);
}

// The music for a Short: your own file (looped), or a generated bed in the style's mood.
export const MUSIC_LIB = path.join(WORKSPACE, "music-library");
export const musicLibrary = () => (fs.existsSync(MUSIC_LIB) ? fs.readdirSync(MUSIC_LIB).filter((f) => /\.(mp3|m4a|wav|ogg)$/i.test(f)).sort() : []);
async function musicTrack({ look, st, dir, work, seconds }) {
  if (look.musicMood === "lib") {
    const f = look.musicLib && path.join(MUSIC_LIB, look.musicLib);
    return f && fs.existsSync(f) ? { file: f, loop: true } : null;
  }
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
    pr.stdin.end(JSON.stringify({ mood, seconds: seconds + 2.5, out })); // room to start up to a beat late
  });
  return { file: out, loop: false };
}

// The app's own music for one mood, for the Preview: 90 seconds made once and kept (the page loops it).
// Kept per version of scripts/music.py, so a changed mood is made again.
const previewMusicJobs = new Map();
export async function previewMusic(root, mood) {
  if (!MUSIC_MOODS.includes(mood)) throw Object.assign(new Error("Unknown music mood."), { status: 400 });
  const dir = path.join(path.dirname(root), "signals1-music-preview");
  const ver = Math.round(fs.statSync(path.join(ROOT, "scripts", "music.py")).mtimeMs / 1000).toString(36);
  const out = path.join(dir, `${mood}-${ver}.wav`);
  if (fs.existsSync(out)) return out;
  if (!previewMusicJobs.has(mood)) {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${out}.part.wav`;
    previewMusicJobs.set(mood, new Promise((resolve, reject) => {
      const pr = spawn(PY, [path.join(ROOT, "scripts", "music.py")], { stdio: ["pipe", "pipe", "pipe"] });
      let err = "";
      pr.stderr.on("data", (d) => (err += d));
      pr.on("error", reject);
      pr.on("close", (code) => (code === 0 && fs.existsSync(tmp) ? (fs.renameSync(tmp, out), resolve(out)) : reject(new Error(`Making the music failed: ${err.trim().split("\n").pop()}`))));
      pr.stdin.end(JSON.stringify({ mood, seconds: 90, out: tmp }));
    }).finally(() => previewMusicJobs.delete(mood)));
  }
  return previewMusicJobs.get(mood);
}

// The beat of a music file (scripts/beats.py), saved per file; null when it has no clear beat.
async function musicBeat(file) {
  const r = await cached("beats", { video: file, question: 120, code: path.join(ROOT, "scripts", "beats.py") }, () =>
    new Promise((resolve) => {
      const pr = spawn(PY, [path.join(ROOT, "scripts", "beats.py")], { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      pr.stdout.on("data", (d) => (out += d));
      pr.on("error", () => resolve(null));
      pr.on("close", () => {
        try {
          const j = JSON.parse(out);
          resolve(j.error ? null : j);
        } catch {
          resolve(null);
        }
      });
      pr.stdin.end(JSON.stringify({ file, seconds: 120 }));
    }),
  ).catch(() => ({ value: null }));
  const b = r.value;
  return b && b.period > 0.25 && b.strength >= 0.3 ? b : null;
}

// The synthesised sound effects (scripts/sfx.py), made once into workspace/sfx; null on failure.
let fxCache = null;
async function soundEffects() {
  if (fxCache) return fxCache;
  fxCache = await new Promise((resolve) => {
    const pr = spawn(PY, [path.join(ROOT, "scripts", "sfx.py")], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    pr.stdout.on("data", (d) => (out += d));
    pr.on("error", () => resolve(null));
    pr.on("close", () => {
      try {
        resolve(JSON.parse(out));
      } catch {
        resolve(null);
      }
    });
    pr.stdin.end(JSON.stringify({ dir: path.join(WORKSPACE, "sfx") }));
  });
  return fxCache;
}

// A clip's words in Short time (as the captions place them): timed by the voice, a scene with its
// pauses out mapped onto its pieces. [] when the clip has no word times.
function shortWords(it) {
  const s = it.tight ? it.tight.seg : it.seg;
  if (!s.sayTimed?.length) return [];
  const group = it.tight ? it.tight.items : [it];
  const map = (t) => {
    for (const g of group) {
      if (t < g.seg.start) return g.t0;
      if (t <= g.seg.end) return g.t0 + Math.min(t - g.seg.start, g.t1 - g.t0);
    }
    return group[group.length - 1].t1;
  };
  const a = group[0].seg.start - 0.05;
  const b = group[group.length - 1].seg.end;
  return s.sayTimed
    .filter((w) => w.start >= a && w.start < b)
    .map((w) => ({ text: w.text, start: map(w.start), end: Math.max(map(w.start) + 0.06, map(w.end)) }))
    .filter((w) => w.start >= it.t0 - 0.01 && w.start < group[group.length - 1].t1 - 0.3);
}

const punchSchema = { type: "object", properties: { clips: { type: "array", items: { type: "object", properties: { n: { type: "integer" }, punch: { type: "string" } }, required: ["n", "punch"], additionalProperties: false } } }, required: ["clips"], additionalProperties: false };

// Each clip's punch line (seg.punch: its words in the video's own time): 2-5 words the AI picks
// from what is said (saved per video and words), else by rule (a number and what it counts, else
// the strongest word). Clips under 3 s, or without word times, get none.
async function pickPunches(p, segs, ai, update) {
  const clips = segs.filter((sg) => sg.audio !== "voice" && sg.sayTimed?.length >= 4 && sg.sayTimed[sg.sayTimed.length - 1].end - sg.sayTimed[0].start >= 3);
  if (!clips.length) return;
  let picks = {};
  if (ai?.engine) {
    const texts = clips.map((sg) => sg.sayTimed.map((w) => w.text).join(" "));
    const prompt = `These are the spoken words of the clips in a short video cut from a talk. For each clip, copy EXACTLY 2 to 5 consecutive words from it that hit hardest (a number with what it counts, a striking claim, a memorable phrase): they will be shown in big type as they are said. Copy the words as written, in order, without changing or adding any.

${texts.map((t, k) => `Clip ${k + 1}: ${t}`).join("\n")}

Reply with ONLY JSON: {"clips": [{"n": 1, "punch": "..."}]}`;
    try {
      const r = await cached("punch", { video: refFiles(videoRef(p)).join("+"), question: texts }, async () => {
        update({ step: "The AI is picking the punch lines" });
        return parseJson(await askAI(ai, prompt, punchSchema, () => {}));
      });
      for (const x of r.value?.clips || []) picks[x.n - 1] = x.punch;
    } catch (e) {
      update({ log: `AI punch lines skipped (${e.message}); picked by rule.` });
      picks = {};
    }
  }
  clips.forEach((sg, k) => {
    const r = findPunch(sg.sayTimed, picks[k]) || rulePunch(sg.sayTimed);
    if (r) sg.punch = sg.sayTimed.slice(r[0], r[1] + 1);
  });
}

// The punch lines in Short time: a clip's punch words mapped onto where they play (a scene with its
// pauses out: onto its pieces), at most one every 4 s.
function punchWindows(plan) {
  const out = [];
  let last = -10;
  for (const it of plan) {
    if (it.kind !== "clip" || it.tightOf || it.flash) continue;
    const s = it.tight ? it.tight.seg : it.seg;
    if (!s.punch?.length) continue;
    const group = it.tight ? it.tight.items : [it];
    const map = (t) => {
      for (const g of group) {
        if (t < g.seg.start) return g.t0;
        if (t <= g.seg.end) return g.t0 + Math.min(t - g.seg.start, g.t1 - g.t0);
      }
      return group[group.length - 1].t1;
    };
    const words = s.punch.map((w) => ({ text: w.text, start: map(w.start), end: Math.max(map(w.start) + 0.06, map(w.end)) })).filter((w) => w.start >= it.t0 - 0.01 && w.start < group[group.length - 1].t1 - 0.3);
    if (!words.length || words[0].start - last < 4) continue;
    last = words[words.length - 1].end;
    out.push({ words, until: group[group.length - 1].t1 - 0.05 });
  }
  return out;
}

// The cold open's flashes: up to three clips with a punch line, different speakers first, each
// 0.9 s of footage around its key word (the word said 0.45 s in).
export function coldOpenFlashes(segs, total = Infinity) {
  const withPunch = segs.filter((sg) => sg.punch?.length);
  const pick = [];
  const seen = new Set();
  for (const sg of withPunch) if (pick.length < 3 && !seen.has(sg.speaker || sg.id)) (pick.push(sg), seen.add(sg.speaker || sg.id));
  for (const sg of withPunch) if (pick.length < 3 && !pick.includes(sg)) pick.push(sg);
  if (pick.length < 2) return [];
  return pick.map((sg) => {
    const k = keyWord(sg.punch);
    const t = sg.punch[k].start;
    const start = Math.max(0, Math.min(total - 0.9, t - 0.45));
    return { kind: "clip", flash: sg.punch[k].text.replace(/[.,;:!?"]+$/, "").toUpperCase(), text: "", seg: { ...sg, start, end: start + 0.9, parts: [], captionText: "", sayTimed: undefined, punch: undefined, speaker: "", flag: undefined, cont: false, more: false } };
  });
}

// Moves every cut later to the next beat (period seconds apart, the first at 0) by holding the
// part before it; parts of one scene (pauses taken out) play as one. Lengths stay whole frames.
export function holdToBeats(plan, period, fps = 30) {
  let shift = 0;
  let cuts = 0;
  for (let k = 0; k < plan.length; k++) {
    const it = plan[k];
    it.t0 += shift;
    it.t1 += shift;
    const next = plan[k + 1];
    if (!next || (next.tightOf || next) === (it.tightOf || it)) continue;
    const d = Math.round((Math.ceil(it.t1 / period - 1e-6) * period - it.t1) * fps) / fps;
    if (d > 0) {
      it.t1 += d;
      it.hold = (it.hold || 0) + d;
      shift += d;
    }
    cuts += 1;
  }
  return { cuts, added: shift };
}

// Where the picture cuts in the finished Short: the starts of its parts, except a scene's own
// pieces (pauses taken out) which play as one.
export function cutTimes(plan) {
  const out = [];
  plan.forEach((it, k) => {
    if (k === 0) return;
    const head = it.tightOf || it;
    const prev = plan[k - 1].tightOf || plan[k - 1];
    if (head !== prev) out.push(it.t0);
  });
  return out;
}

// Where in the music to start so its beats (phase + k·period) fall on the most cuts: the offset
// in [0, period) with the smallest total distance from each cut to its nearest beat.
export function beatOffset(cuts, { period, phase }) {
  const dist = (c, off) => {
    const d = (((c + off - phase) % period) + period) % period;
    return Math.min(d, period - d);
  };
  let best = { offset: 0, cost: Infinity };
  for (let off = 0; off < period; off += 0.005) {
    const cost = cuts.reduce((a, c) => a + dist(c, off), 0);
    if (cost < best.cost - 1e-9) best = { offset: off, cost };
  }
  const near = cuts.filter((c) => dist(c, best.offset) <= 0.05).length;
  return { offset: Math.round(best.offset * 1000) / 1000, near };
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
    args.push(...inputAt(video, Math.max(0, at), dur));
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
  args.push("-filter_complex", f.join(";"), "-map", "[vo]", "-map", "[ao]", "-t", dur.toFixed(3), ...PIECE_ENCODE, out);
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
  const short = withRosterNames(tidyShort(p.short, p.duration), p);
  if (!short.segments.length && !short.quotes.some((q) => q.text)) throw new Error("Add at least one line or clip (or let the AI pick them).");
  // several videos: each clip is cut from its own video (videoRef / partAt), never from a join
  const V = videoRef(p);
  if (!refExists(V)) throw new Error("A video file of this project is missing.");
  const [W, H] = frameSize(short.look);
  const infos = new Map();
  for (const f of refFiles(V)) infos.set(f, await probe(f));
  const info = { ...infos.get(refFiles(V)[0]), hasAudio: [...infos.values()].some((x) => x.hasAudio) };
  const partOf = (t) => {
    const x = partAt(V, t);
    return { ...x, info: infos.get(x.path) || info };
  };
  const cues = p.srtText ? parseSrt(p.srtText) : [];
  const rid = new Date().toISOString().replace(/[:.]/g, "-");
  const out = opts.outDir || path.join(dir, "renders", rid);
  const work = path.join(out, "work");
  await fsp.mkdir(work, { recursive: true });
  // stopped: the half-made render is removed
  onStop(() => fsp.rm(out, { recursive: true, force: true }));
  const look = short.look;
  const rate = ownPaceVoice(look.voice) ? 0 : look.voiceSpeed;
  const st = resolveStyle(look);
  const framing = st.framing === "split" ? "split" : look.framing;
  const meta = metaFor(short, p);
  // v3: the user's Bold / Fresh / Insightful lines first (found in the subtitles, up to
  // quoteMax seconds, by priority), each with its flag; then the key-point scenes, minus any
  // that repeat those lines.
  // v4: the pauses in the video (found once, kept), to take out of every clip
  let sound = null; // v4: the measured sound, for the pauses and the clip edges
  if ((look.tighten || look.wholeSentences) && info.hasAudio) {
    try {
      sound = await silenceMap(p, look, update);
      if (look.tighten) update({ log: `Removing pauses over ${Math.round(look.silenceMin * 1000)} ms.` });
    } catch (e) {
      update({ log: `Couldn't measure the sound (${e.message}).` });
    }
  }
  const silences = look.tighten ? sound : null;
  const placed = placeQuotes(short.quotes, cues, look.quoteMax, look, sound, sourcesOf(p));
  for (const q of placed.quotes.filter((x) => x.use && x.finish)) {
    const what = `${q.kind[0].toUpperCase()}${q.kind.slice(1)} line`;
    if (q.finish.added >= 0.3) update({ log: `${what}: extended ${q.finish.added} s to finish the sentence.` });
    if (q.finish.before >= 0.3) update({ log: `${what}: starts ${q.finish.before} s earlier, at the start of the sentence.` });
    if (q.finish.unsure) update({ log: `⚠ Check the ending of the ${what}: ${q.finish.unsure}.` });
  }
  let quoteClips = placed.quotes.filter((q) => q.use).sort((x, y) => TAGS.indexOf(x.kind) - TAGS.indexOf(y.kind)).map((q) => ({ ...segment({ id: q.id, start: q.start, end: q.end, parts: q.parts, speaker: q.speaker, focus: q.focus, captionText: q.parts?.length >= 2 ? "" : q.captionText }, p.duration), flag: q.kind }));
  const missed = placed.quotes.filter((q) => q.start === null);
  if (short.quotes.some((q) => q.text)) update({ log: `Lines: ${quoteClips.length} of ${short.quotes.filter((q) => q.text).length} play (${placed.seconds} s)${missed.length ? `; ${missed.length} not found in the subtitles` : ""}.` });
  // v4: each line's first and last words found where they are really said (Whisper, by ear)
  const subWords = look.wholeSentences ? wordsOf(cues) : null;
  let fixedEdges = 0;
  let heardNone = 0;
  const unsureEdges = [];
  const alignAll = async (list, what) => {
    const out = [];
    for (const [k, sg] of list.entries()) {
      if (!subWords || sg.audio === "voice") {
        out.push(sg);
        continue;
      }
      update({ step: `Finding where ${what} ${k + 1} starts and ends` });
      const r = await alignClip(p, sg, subWords, sound, look);
      if (r.moved >= 0.3) fixedEdges += 1;
      if (!r.heard) heardNone += 1;
      else if (r.unsure?.length) unsureEdges.push(`the ${r.unsure.join(" and ")} of ${what} ${k + 1}`);
      if (r.dropped) update({ log: `${what === "line" ? "Line" : "Scene"} ${k + 1} now starts after “${r.dropped}”.` });
      out.push(r.sg);
    }
    return out;
  };
  quoteClips = await alignAll(quoteClips, "line");
  // v3: no moment plays twice: the times the lines use, and each earlier scene's, are cut out of
  // the scenes (a scene with too little left is left out)
  const taken = usedRanges(quoteClips);
  // v4: every scene ends after the last word of a complete sentence
  const allWords = look.wholeSentences ? wordsOf(cues) : null;
  let finished = 0;
  let started = 0;
  const segs0 = short.segments.map((sg, i) => {
    if (!allWords || sg.audio === "voice") return sg;
    const multi = sg.parts?.length >= 2;
    const first = multi ? sg.parts[0] : sg;
    const last = multi ? sg.parts[sg.parts.length - 1] : sg;
    const e = sentenceEndAt(allWords, last.end - 0.2);
    const s0 = sentenceStartAt(allWords, first.start + 0.05);
    if (e.unsure) update({ log: `⚠ Check the ending of scene ${i + 1}: ${e.unsure}.` });
    let start = s0.start;
    if (s0.unsure && s0.unsure.startsWith("it starts mid-sentence")) {
      // the sentence began too long ago to take in: start at the next one instead, leaving out the
      // leftover words of the one before (when it is close and enough of the scene is left)
      const mid = (w) => (w.start + w.end) / 2;
      const i0 = allWords.findIndex((w) => mid(w) >= first.start);
      let k = i0;
      while (k >= 0 && k < allWords.length && allWords[k].start < first.start + 5 && !(k > i0 && endsSentence(allWords[k - 1].text))) k++;
      const nk = allWords[k];
      if (i0 >= 0 && nk && k > i0 && endsSentence(allWords[k - 1].text) && nk.start < first.start + 5 && last.end - nk.start >= 3) {
        start = Math.max(nk.start - 0.15, allWords[k - 1].end);
        update({ log: `Scene ${i + 1} starts at the next sentence (“${nk.text} …”), leaving out the end of the one before.` });
      } else update({ log: `⚠ Check the start of scene ${i + 1}: ${s0.unsure}.` });
    } else if (s0.unsure) update({ log: `⚠ Check the start of scene ${i + 1}: ${s0.unsure}.` });
    let end = Math.min(p.duration || e.end, Math.max(last.end, e.end));
    if (e.end > last.end + 0.1) finished += 1;
    if (s0.added >= 0.3) started += 1;
    // then to where the voice really starts and stops
    const v = voiceEdges(sound, start, end, look);
    start = v.start;
    end = Math.min(p.duration || v.end, v.end);
    if (multi) return { ...sg, start, end, parts: sg.parts.map((x, k) => ({ ...x, ...(k === 0 ? { start } : {}), ...(k === sg.parts.length - 1 ? { end } : {}) })) };
    return { ...sg, start, end };
  });
  if (finished) update({ log: `Extended ${finished} scene(s) to finish the sentence.` });
  if (started) update({ log: `Started ${started} scene(s) earlier, at the start of the sentence.` });
  let segsHeard = await alignAll(segs0, "scene");
  // captions timed by the voice also when the clip edges are left as they are (Full sentences off)
  if (!subWords && look.wordTimes && cues.length) {
    const ws = wordsOf(cues);
    let n = 0;
    const timeOne = async (sg) => {
      if (sg.audio === "voice" || sg.captionText || sg.sayTimed) return sg;
      const parts = sg.parts?.length >= 2 ? sg.parts : [{ start: sg.start, end: sg.end }];
      const t = await timePartsByEar(videoRef(p), parts, ws);
      if (t) n += 1;
      return t ? { ...sg, sayTimed: t } : sg;
    };
    update({ step: "Timing the captions by the voice" });
    for (let k = 0; k < quoteClips.length; k++) quoteClips[k] = await timeOne(quoteClips[k]);
    for (let k = 0; k < segsHeard.length; k++) segsHeard[k] = await timeOne(segsHeard[k]);
    if (n) update({ log: `Captions timed by the voice in ${n} clip(s).` });
  }
  if (fixedEdges) update({ log: `Listened to the clip edges: moved ${fixedEdges} clip(s) to where the words are really said.` });
  if (heardNone) update({ log: `⚠ ${heardNone} clip(s) couldn't be checked by ear; the subtitle times are used.` });
  // v4: an edge still not found by ear may cut a word or run into the next sentence
  for (const u of unsureEdges) update({ log: `⚠ Check ${u}: couldn't hear where the sentence starts or ends there; the subtitle time is used.` });
  if (opts.ai?.engine && look.cleanSpeech !== false) {
    // the second clean-up: whole sentences at the edges, words checked against Whisper, junk out
    const r = await cleanClips(
      { p, lines: quoteClips, scenes: segsHeard, words: subWords, video: videoRef(p), sound, look, ai: opts.ai, review: !!opts.review, update },
      cleanKit,
    );
    quoteClips = r.lines;
    segsHeard = r.scenes;
  } else {
    // v4: what each clip says (as heard, else its subtitle words), for the AI's sentence check
    const ws = allWords || wordsOf(cues);
    const sayOf = (sg) => (sg.sayTimed?.length ? sg.sayTimed.map((w) => w.text) : ws.filter((w) => (w.start + w.end) / 2 >= sg.start && (w.start + w.end) / 2 <= sg.end).map((w) => w.text)).join(" ");
    const clips = [
      ...quoteClips.map((q, k) => ({ label: `line ${k + 1}`, text: sayOf(q) })),
      ...segsHeard.map((sg, k) => ({ label: `scene ${k + 1}`, text: sayOf(sg) })),
    ].filter((c) => c.text).map((c, k) => ({ ...c, n: k + 1 }));
    await checkSentences(clips, opts.ai, update);
  }
  const scenes = [];
  let trimmed = 0;
  for (const s of segsHeard) {
    const c = clearOf(s, taken);
    if (!c) continue;
    if (c !== s) trimmed += 1;
    scenes.push(c);
    taken.push(...usedRanges([c]));
  }
  if (scenes.length < segs0.length) update({ log: `Left out ${short.segments.length - scenes.length} scene(s) that repeat a line or another scene.` });
  if (trimmed) update({ log: `Cut the repeated part out of ${trimmed} scene(s).` });
  if (!quoteClips.length && !scenes.length) throw new Error("Nothing to show: add lines or scenes.");
  // flair: each clip's punch line (2-5 words, in the video's own time), picked once
  if (look.punchLines || look.coldOpen) {
    try {
      await pickPunches(p, [...quoteClips, ...scenes], opts.ai, update);
    } catch (e) {
      update({ log: `Punch lines skipped (${e.message}).` });
    }
  }

  // 1. Timeline: the style's opener, cards and clips in order, the closer; voice-overs are
  //    voiced first (they set lengths).
  // v3: the speaker montage (photos flying in one after another) for the opener and/or closer
  const montage = montagePeople(short, p.agenda?.photos || {});
  const reveal = (k) => look[k] !== "montage";
  const withMontage = (k) => look[k] !== "reveal" && montage.length > 0 && st[k === "openerShow" ? "opener" : "closer"] !== "none";
  const montageLen = 0.5 + montage.length * 1.1;
  if ((look.openerShow !== "reveal" || look.closerShow !== "reveal") && !montage.length) update({ log: "No speakers for the montage yet: run Check speakers (or fill the Speakers card)." });
  let plan = [
    ...(reveal("openerShow") && st.opener !== "none" && (look.eventLogo || meta.title) ? [{ kind: "opener", len: st.openerSeconds }] : []),
    ...(withMontage("openerShow") ? [{ kind: "montage", len: montageLen }] : []),
    ...(look.introCards ? short.intro : []).map((c, k) => ({ kind: "card", card: c, text: c.voiceText, key: `intro:${k}` })),
    ...(short.speakersCard?.on && short.speakersCard.people.some((x) => x.include && x.speaker) ? [{ kind: "speakers", len: short.speakersCard.seconds }] : []),
    // v3: a scene or line in several parts plays them back to back
    ...quoteClips.flatMap(playPieces).map((s) => ({ kind: "clip", seg: s, text: "" })),
    ...scenes.flatMap((s) => playPieces(s).map((x) => ({ kind: "clip", seg: x, text: s.audio === "voice" && !x.cont ? s.voiceText : "" }))),
    ...(look.outroCards ? short.outro : []).map((c, k) => ({ kind: "card", card: c, text: c.voiceText, key: `outro:${k}` })),
    ...(withMontage("closerShow") ? [{ kind: "montage", len: montageLen }] : []),
    ...(reveal("closerShow") && st.closer !== "none" && (look.endLogo || meta.endText) ? [{ kind: "closer", len: st.closerSeconds }] : []),
  ];
  // flair: a cold open: up to three flashes, each a different speaker just before their punch line's
  // key word (shown huge), before the opener
  if (look.coldOpen) {
    const flashes = coldOpenFlashes([...quoteClips, ...scenes], p.duration);
    if (flashes.length) {
      plan = [...flashes, ...plan];
      update({ log: `Cold open: ${flashes.map((f) => `“${f.flash}”`).join(", ")}.` });
    }
  }
  // v4: the pauses out: each clip (or part) becomes its spoken pieces, played back to back with
  // hard cuts. Every piece is cut from the video with its own sound and trimmed to whole frames,
  // so picture and sound stay together however many cuts there are.
  if (silences) {
    const before = plan.filter((it) => it.kind === "clip").reduce((a, it) => a + it.seg.end - it.seg.start, 0);
    let cuts = 0;
    plan = plan.flatMap((it) => {
      if (it.kind !== "clip" || it.flash || it.text?.trim() || it.seg.audio === "voice") return [it];
      const keep = keepPieces(it.seg.start, it.seg.end, silences, look);
      if (keep.length === 1 && keep[0].start === it.seg.start && keep[0].end === it.seg.end) return [it];
      cuts += keep.length - 1;
      const group = keep.map((r, k) => ({ kind: "clip", text: "", piece: true, seg: { ...it.seg, start: r.start, end: r.end, parts: [], captionText: "", cont: !!it.seg.cont || k > 0, more: !!it.seg.more || k < keep.length - 1 } }));
      group[0].tight = { seg: it.seg, items: group };
      for (const g of group.slice(1)) g.tightOf = group[0];
      return group;
    });
    const after = plan.filter((it) => it.kind === "clip").reduce((a, it) => a + it.seg.end - it.seg.start, 0);
    update({ log: `Removed pauses: ${(before - after).toFixed(1)} s shorter.` });
  }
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
    // (v4: a piece between pauses can be short: at least 2 frames)
    const len = it.piece ? Math.max(2, Math.round(base * 30)) / 30 : Math.max(1, Math.round(Math.max(base, it.voiceWav ? it.voiceDur + (it.kind === "card" ? 0.6 : 0.4) : 0) * 30)) / 30;
    it.t0 = t;
    it.t1 = t + len;
    t += len;
    if (it.kind === "clip") it.cues = it.flash ? [] : cues.filter((c) => c.end > it.seg.start && c.start < it.seg.start + len);
  }
  // Every cut on a beat of the music: the music starts on a beat, and the part before each cut
  // runs up to one beat longer (a clip's picture runs on while its sound fades where it ended)
  let earlyMusic = null;
  let beatGrid = null;
  if (look.music && look.musicVolume > 0 && look.cutOnBeat) {
    const est = plan.reduce((a, it) => a + (it.t1 - it.t0), 0);
    earlyMusic = await musicTrack({ look, st, dir, work, seconds: est + plan.length * 1.2 + 3 });
    beatGrid = earlyMusic && (await musicBeat(earlyMusic.file));
    if (beatGrid) {
      const r = holdToBeats(plan, beatGrid.period);
      update({ log: `Every cut on a beat (${Math.round(60 / beatGrid.period)} BPM): ${r.cuts} cut(s), ${r.added.toFixed(1)} s longer in all.` });
    } else update({ log: "The music has no clear beat: cuts stay where they are." });
  }

  // 2. Where the speaker is in each clip.
  const clipsInPlan = plan.filter((it) => it.kind === "clip");
  // v4: the speaker is found per whole clip (a piece between pauses is too short to tell);
  // each piece then takes its stretch of the clip's track
  const units = clipsInPlan.filter((it) => !it.tightOf);
  const unitSeg = (it) => (it.tight ? it.tight.seg : it.seg);
  const unitLen = (it) => (it.tight ? it.tight.seg.end - it.tight.seg.start : it.t1 - it.t0);
  let tracks = [];
  const follow = framing === "speaker" || framing === "split";
  const unnamed = clipsInPlan.some((it) => !it.seg.speaker);
  let spans = [];
  if (follow || (unnamed && look.strap)) {
    spans = units.map((it) => ({ start: unitSeg(it).start, len: unitLen(it), speaker: it.seg.speaker || "" }));
    // listen first: who is heard when (the clips only), so the frame follows the voice
    update({ step: "Listening for who speaks in each clip", progress: 0.3 });
    const t0 = Date.now();
    const voices = await findVoicesSaved(videoRef(p), spans);
    if (voices?.clips) {
      spans.forEach((s, k) => (s.turns = voices.clips[k] || []));
      update({ log: `Heard ${voices.voices} voice${voices.voices === 1 ? "" : "s"} in the clips (${Math.round((Date.now() - t0) / 1000)} s).` });
      // v3: a clip with no name takes the name of another clip where the same voice speaks
      const main = spans.map((s) => {
        const tot = {};
        for (const [a, b, v] of s.turns) tot[v] = (tot[v] || 0) + (b - a);
        const [v, d] = Object.entries(tot).sort((x, y) => y[1] - x[1])[0] || [];
        return v !== undefined && d >= s.len * 0.5 ? v : null;
      });
      const nameOf = {};
      main.forEach((v, k) => v !== null && spans[k].speaker && (nameOf[v] ||= spans[k].speaker));
      let n = 0;
      main.forEach((v, k) => {
        if (v !== null && !spans[k].speaker && nameOf[v]) {
          for (const g of units[k].tight ? units[k].tight.items : [units[k]]) g.seg = { ...g.seg, speaker: nameOf[v] };
          spans[k].speaker = nameOf[v];
          n += 1;
        }
      });
      if (n) update({ log: `Named ${n} more clip${n === 1 ? "" : "s"} by voice.` });
      // v4: a name the voice clearly contradicts is corrected (the AI guessed it from the words)
      const label = (k) => {
        const i = short.segments.findIndex((s) => s.id === units[k].seg.id);
        return i >= 0 ? `Scene ${i + 1}` : `The line at ${hms(spans[k].start)}`;
      };
      for (const [k, name] of voiceFix(spans.map((s) => mainVoice(s.turns, s.len, 0.7)), spans.map((s) => s.speaker))) {
        update({ log: `⚠ ${label(k)} was named ${spans[k].speaker.split(",")[0]}, but it's the voice of ${name.split(",")[0]} (as in their other clips): shown as ${name.split(",")[0]}. Fix the name in the clip editor (or run Find speakers) to keep it.` });
        for (const g of units[k].tight ? units[k].tight.items : [units[k]]) g.seg = { ...g.seg, speaker: name };
        spans[k].speaker = name;
      }
    } else update({ log: "Voice models not installed (Models page): following faces only." });
  }
  if (follow) {
    update({ step: "Finding the speaker in each clip", progress: 0.34 });
    try {
      const faceId = look.faceId ? faceIdFor(p, dir, spans) : null;
      if (faceId) update({ log: `Telling the speakers apart by face: ${Object.keys(faceId.photos).length} photo(s) from the event data.` });
      const fopts = { ...FACE_OPTS, ...(faceId ? { faceId } : {}), onLayout: (n) => update({ log: `The camera zooms between a close-up and the panel with no cut: ${n} change(s) looked at as separate shots.` }) };
      tracks = await findFaces4Shots(videoRef(p), spans, fopts);
      const byFace = tracks.filter((x) => x?.why === "face" || x?.shots?.some((sh) => sh.why === "face")).length;
      if (byFace) update({ log: `Found ${byFace} speaker(s) by their photo.` });
      // v4: a clip with no face found (a very wide shot: tiny faces are caught in some frames
      // only): look again over a little more on each side, a few windows at once (the frames
      // checked differ), and keep the first track found, cut to the clip
      const miss = tracks.map((x, k) => (x?.wide ? k : -1)).filter((k) => k >= 0);
      if (miss.length) {
        const PADS = [2, 2.25, 1, 1.25, 3, 0.25];
        const wider = miss.flatMap((k) =>
          PADS.map((pad) => {
            const a = Math.max(boundsAt(V, spans[k].start)[0], spans[k].start - pad); // inside its own video
            const off = spans[k].start - a;
            return { ...spans[k], start: a, len: spans[k].len + off + pad, turns: (spans[k].turns || []).map(([x, y, v]) => [x + off, y + off, v]), off, k };
          }),
        );
        try {
          const again = await findFaces4(videoRef(p), wider, { ...fopts, onLayout: undefined });
          // per clip, the place most windows agree on (a tie: seat / voice / still evidence
          // before lip movement, which another person's gestures can fake)
          const mean = (tr) => tr.x.reduce((t, y) => t + y, 0) / tr.x.length;
          const pick = new Map();
          for (const k of miss) {
            const c = again.map((tr, i) => ({ tr, i })).filter(({ tr, i }) => wider[i].k === k && tr && !tr.wide && Array.isArray(tr.t) && tr.x?.length);
            let best = null;
            for (const o of c) {
              const score = c.filter((q) => Math.abs(mean(q.tr) - mean(o.tr)) <= 0.06).length + (o.tr.why === "talk" ? 0 : 0.5);
              if (!best || score > best.score) best = { ...o, score };
            }
            if (best) pick.set(best.i, k);
          }
          const done = new Set();
          again.forEach((tr, i) => {
            const k = wider[i].k;
            if (!pick.has(i) || done.has(k)) return;
            const off = wider[i].off;
            const len = spans[k].len;
            const t = [];
            const x = [];
            tr.t.forEach((tt, j) => {
              const u = tt - off;
              if (u >= -0.5 && u <= len + 0.5) {
                t.push(Math.max(0, Math.min(len, Math.round(u * 1000) / 1000)));
                x.push(tr.x[j]);
              }
            });
            if (t.length >= 2) {
              tracks[k] = { ...tr, t, x };
              done.add(k);
            }
          });
        } catch {}
      }
      // v4: still whole-frame (a wide panel shot): learn the seats from the half minute around it
      try {
        const w = await seatsFromAround(p, spans, tracks, update);
        if (w) update({ log: `Found the speaker in ${w} wide shot(s) from the half minute around them.` });
      } catch (e) {
        update({ log: `Couldn't place the speaker in the wide shots (${e.message}).` });
      }
      // v4: a clip whose speaker was clicked by hand: the camera stays there (the face size from
      // the finder when it found one, for the zoom)
      let byHand = 0;
      units.forEach((it, k) => {
        const f = unitSeg(it).focus || it.seg.focus;
        if (!f) return;
        const found = tracks[k] && !tracks[k].wide && Number.isFinite(tracks[k].fw) ? tracks[k].fw : 0.03;
        tracks[k] = { t: [0], x: [f.x], y: f.y, fw: found, wide: false, why: "hand" };
        byHand += 1;
      });
      if (byHand) update({ log: `${byHand} clip(s) framed where you clicked the speaker.` });
      const n = tracks.filter((x) => !x.wide).length;
      update({ log: `Following the speaker in ${n} of ${tracks.length} clips${n < tracks.length ? "; the others show the whole frame" : ""}.` });
    } catch (e) {
      update({ log: `Couldn't find faces (${e.message}); showing the whole frame instead.` });
    }
  }

  // 2a. A calm camera: the 9:16 crop holds still through small head moves and eases (or cuts,
  //     for another seat) to where the speaker has settled, instead of following every twitch
  if (look.calmCamera) tracks = tracks.map((tr) => calmTrack(tr));

  // 2b. Every speaker at the same level (and the voice-over too): each scene's speech is
  //     measured once, as a whole, so the pieces of one scene get the same gain.
  const levels = new Map();
  const levelOf = async (key, fn) => {
    if (!levels.has(key)) levels.set(key, await fn().then((m) => gainTo(m.I, LOUD.voice), () => 0));
    return levels.get(key);
  };
  if (look.voiceLevel) update({ step: "Matching the speakers' levels", progress: 0.34 });

  // 3. One piece per card / clip, all with the same format so they join without re-encoding.
  const pieces = [];
  let reused = 0;
  const usedPieces = new Set();
  for (let k = 0; k < plan.length; k++) {
    const it = plan[k];
    update({ step: `Making part ${k + 1}/${plan.length}`, progress: 0.35 + 0.45 * (k / plan.length) });
    let file = path.join(work, `piece_${String(k).padStart(2, "0")}.mkv`);
    if (it.kind === "opener" || it.kind === "closer") {
      const at = it.kind === "opener" ? clipsInPlan[0].seg.start : Math.max(0, clipsInPlan[clipsInPlan.length - 1].seg.end - it.len);
      await renderBrandPiece({ video: V, dir, it, W, H, st, look, logo: it.kind === "opener" ? look.eventLogo : look.endLogo || look.eventLogo, work, out: file, at });
    } else if (it.kind === "montage") await renderMontagePiece({ p, dir, W, H, info, look, people: montage, bgAt: clipsInPlan[0]?.seg.start || 0, len: it.t1 - it.t0, work, out: file, tag: it.t0 < 1 ? "open" : "close" });
    else if (it.kind === "speakers") await renderSpeakersPiece({ p, dir, W, H, info, look, sc: short.speakersCard, bgAt: clipsInPlan[0]?.seg.start || 0, len: it.t1 - it.t0, work, out: file });
    else if (it.kind === "card") await renderCardPiece({ video: V, dir, it, W, H, out: file, accent: look.cardAccent, hasAudio: info.hasAudio });
    else {
      const head = it.tightOf || it;
      // the push-in carries on through a scene's pieces (pauses taken out)
      it.pushFrom = head.tight ? it.seg.start - head.tight.seg.start : 0;
      const tr = tracks[units.indexOf(head)];
      const track = head.tight ? sliceTrack(tr, it.seg.start - head.tight.seg.start, it.seg.end - head.tight.seg.start) : tr?.shots ? sliceTrack(tr, 0, it.t1 - it.t0) : tr;
      let gain = 0;
      let voiceGain = null;
      if (look.voiceLevel) {
        const whole = head.tight ? head.tight.seg : head.seg;
        const wp = partOf(whole.start);
        if (wp.info.hasAudio && !it.voiceWav) gain = await levelOf(`clip|${whole.start}|${whole.end}`, () => measureLoudness(wp.path, { start: whole.start - wp.offset, dur: whole.end - whole.start }));
        if (it.voiceWav) voiceGain = await levelOf(`voice|${it.voiceWav}`, () => measureLoudness(it.voiceWav));
      }
      // the same clip, framed and mixed the same way, is read back from the piece cache
      const grade = gradeFilter(st);
      const part = partOf(it.seg.start); // the clip's own video, and the time in it
      const key = {
        code: codeStamp(path.join(ROOT, "server", "signals1.js"), path.join(ROOT, "server", "signals1-graphics.js")),
        video: fileStamp(part.path), start: +(it.seg.start - part.offset).toFixed(6), dur: +(it.t1 - it.t0).toFixed(6), hold: it.hold || 0, cont: !!it.seg.cont, more: !!it.seg.more,
        voice: it.voiceWav ? await fileHash(it.voiceWav) : null, voiceDur: it.voiceDur || 0,
        W, H, framing, zoom: look.zoom, underVoice: look.underVoice, track: track || null, grade, gain, voiceGain, audio: part.info.hasAudio, push: look.pushIn ? it.pushFrom || 0 : null,
      };
      const r = await cachedPiece("clip", key, (o) => renderClipPiece({ video: V, info: part.info, it, W, H, look, track, out: o, framing, grade, gain, voiceGain }));
      file = r.file;
      if (r.hit) reused += 1;
      usedPieces.add(file);
    }
    pieces.push(file);
  }
  if (reused) update({ log: `Reused ${reused} clip(s) cut in an earlier render.` });
  prunePieces(undefined, usedPieces).catch(() => {});
  // The parts are joined in the final pass below, each trimmed to its exact length. (Joining
  // the encoded files as they are let each part's AAC padding push the sound later and later:
  // over 100 ms behind the lips by the third clip.)

  // 4. The style's graphics on top, in one pass: captions, straps, ticker, wipes, opener and
  //    closer text, and the event logo in the corner if the style has one.
  // v4: where the video shows its own name caption for the speaker, our name strap is left out
  // (it would sit on top of it)
  if (look.strap) {
    const own = [];
    for (const it of plan) {
      if (it.kind !== "clip" || it.tightOf || !it.seg.speaker || it.seg.cont || it.seg.audio === "voice") continue;
      const whole = it.tight ? it.tight.seg : it.seg; // a scene with its pauses out: all of it
      if (await ownNameCard(V, whole.start, whole.end - whole.start, it.seg.speaker, work)) {
        it.seg = { ...it.seg, ownCard: true };
        own.push(it.seg.speaker.split(",")[0]);
      }
    }
    if (own.length) update({ log: `The video already shows the name of ${own.join(", ")}: no name strap over it there.` });
  }
  update({ step: `Adding the ${st.name} graphics`, progress: 0.85 });
  const { ass, srt } = buildOverlay({ W, H, items: plan, look, st, meta, cardText: cardText(W, H, look) });
  // flair: the hardest-hitting words of a clip in big type as they are said (captions quiet then)
  let punchFile = "";
  let shown = [];
  const flashes = plan.filter((it) => it.flash);
  if (look.punchLines || flashes.length) {
    try {
      const wins = punchWindows(plan);
      if (wins.length || flashes.length) {
        const r = punchAss({ W, H, windows: look.punchLines ? wins : [], flashes: flashes.map((it) => ({ word: it.flash, t0: it.t0, t1: it.t1 })), accent: /^#[0-9a-f]{6}$/i.test(look.accent || "") ? look.accent : st.colors.primary || "#E9A80C" });
        shown = r.shown;
        punchFile = path.join(work, "punch.ass");
        await fsp.writeFile(punchFile, r.ass);
        if (look.punchLines && wins.length) update({ log: `Punch lines in big type: ${wins.length} (${wins.map((w) => `“${w.words.map((x) => x.text).join(" ")}”`).join(", ")}).` });
      }
    } catch (e) {
      update({ log: `Punch lines skipped (${e.message}).` });
    }
  }
  const assFile = path.join(work, "overlay.ass");
  await fsp.writeFile(assFile, quietCaptions(ass, shown));
  const final = path.join(out, "short.mp4");
  const esc = (f) => f.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
  const assF = `ass='${esc(assFile)}':fontsdir='${esc(FONTS_DIR)}'`;
  const lineItems = plan.filter((it) => it.kind === "clip" && it.seg.flag);
  const linesSpan = lineItems.length ? [lineItems[0].t0 + 0.1, lineItems[lineItems.length - 1].t1 - 0.05] : null;
  const linesLogo = look.linesLogo && fs.existsSync(path.join(dir, look.linesLogo)) ? path.join(dir, look.linesLogo) : "";
  const bugLogo = st.bug === "logo" && look.eventLogo && fs.existsSync(path.join(dir, look.eventLogo)) ? path.join(dir, look.eventLogo) : "";
  const clipSpan = clipsInPlan.length ? [clipsInPlan[0].t0 + 0.3, clipsInPlan[clipsInPlan.length - 1].t1] : null;
  const total = plan.reduce((a, it) => a + (it.t1 - it.t0), 0);
  const args = ["-y", "-v", "error"];
  const f = [];
  for (const file of pieces) args.push("-i", file);
  plan.forEach((it, k) => {
    const d = (it.t1 - it.t0).toFixed(6);
    f.push(`[${k}:v]trim=duration=${d},setpts=PTS-STARTPTS,setsar=1[pv${k}]`);
    f.push(`[${k}:a]aresample=48000,apad,atrim=duration=${d},asetpts=PTS-STARTPTS[pa${k}]`);
  });
  f.push(`${plan.map((_, k) => `[pv${k}][pa${k}]`).join("")}concat=n=${plan.length}:v=1:a=1[jv][ja]`);
  let v = "jv";
  if (bugLogo && clipSpan) {
    const bi = args.filter((x) => x === "-i").length;
    args.push(...(await imageInput(bugLogo)));
    const bw = Math.round(Math.min(W, H) * 0.2);
    f.push(`[${bi}:v]scale='min(${bw},iw*${Math.round(Math.min(W, H) * 0.09)}/ih)':-1,format=rgba,colorchannelmixer=aa=0.9[bug]`);
    // v3: kept out of the Lines-first part when that has its own logo in the same corner
    const notLines = linesSpan && linesLogo ? `*not(between(t,${linesSpan[0].toFixed(2)},${linesSpan[1].toFixed(2)}))` : "";
    f.push(`[jv][bug]overlay=W-w-${Math.round(Math.min(W, H) * 0.05)}:${Math.round(H * 0.04)}:shortest=1:enable='between(t,${clipSpan[0].toFixed(2)},${clipSpan[1].toFixed(2)})${notLines}'[b]`);
    v = "b";
  }
  // v3: the Lines-first logo (picture, GIF or SVG) in the top-right corner while the lines play,
  // level with the Bold / Fresh / Insightful flag on the left
  if (linesLogo && linesSpan) {
    const li = args.filter((x) => x === "-i").length;
    args.push(...(await imageInput(linesLogo)));
    const u = Math.min(W, H) / 1080;
    const lh = Math.round(u * { s: 80, m: 120, l: 170 }[look.linesLogoSize || "m"]);
    const land = W > H;
    const cy = Math.round(u * (land ? 50 + 30 : 96 + 38));
    const [a0, a1] = linesSpan;
    f.push(`[${li}:v]scale=-2:${lh},format=rgba,fade=t=in:st=${a0.toFixed(2)}:d=0.3:alpha=1,fade=t=out:st=${Math.max(a0, a1 - 0.3).toFixed(2)}:d=0.3:alpha=1[llg]`);
    f.push(`[${v}][llg]overlay=W-w-${Math.round(u * 40)}:max(${Math.round(u * 20)}\\,${cy}-h/2):shortest=1:enable='between(t,${a0.toFixed(2)},${a1.toFixed(2)})'[ll]`);
    v = "ll";
  }
  f.push(punchFile ? `[${v}]${assF},ass='${esc(punchFile)}':fontsdir='${esc(FONTS_DIR)}'[v]` : `[${v}]${assF}[v]`);
  // background music, ducked under speech and voice-overs
  let a = "[ja]";
  const music = look.music && look.musicVolume > 0 ? earlyMusic || (await musicTrack({ look, st, dir, work, seconds: total })) : "";
  if (music) {
    update({ step: "Mixing the music", progress: 0.95 });
    const mi = args.filter((x) => x === "-i").length;
    if (music.loop) args.push("-stream_loop", "-1");
    args.push("-i", music.file);
    // The bed sits 10 LU under the voices at the default volume (0.35), whatever the track's own
    // mastering; the slider moves it from about -17 dB to +7 dB around that.
    let vol = (0.15 + 0.85 * look.musicVolume) * (music.loop ? 0.35 : 1); // own tracks are usually mastered loud
    if (look.voiceLevel) {
      const m = await measureLoudness(music.file, { dur: 120 }).catch(() => null);
      if (m && Number.isFinite(m.I) && m.I > -60) {
        const want = LOUD.voice - 10 + 20 * Math.log10((0.15 + 0.85 * look.musicVolume) / (0.15 + 0.85 * 0.35));
        vol = 10 ** (gainTo(m.I, want, 30) / 20);
      }
    }
    f.push(`[ja]asplit[sp][sc]`);
    // start the music where its beats land on the cuts
    let from = 0;
    if (beatGrid) from = beatGrid.phase; // the cuts were moved onto the beats: the first beat at 0
    else if (look.beatSync) {
      const beat = await musicBeat(music.file);
      if (beat) {
        const cuts = cutTimes(plan);
        const fit = beatOffset(cuts, beat);
        from = fit.offset;
        update({ log: `Music lined up with the cuts: ${fit.near} of ${cuts.length} cut(s) within 50 ms of a beat (${Math.round(60 / beat.period)} BPM).` });
      }
    }
    f.push(`[${mi}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=${from.toFixed(3)}:${(from + total).toFixed(3)},asetpts=PTS-STARTPTS,volume=${vol.toFixed(3)},afade=t=in:st=0:d=0.8,afade=t=out:st=${Math.max(0, total - 2).toFixed(3)}:d=2[mu]`);
    f.push(`[mu][sc]sidechaincompress=threshold=0.015:ratio=8:attack=40:release=700[md]`);
    f.push(`[sp][md]amix=inputs=2:duration=first:normalize=0[a]`);
    a = "[a]";
  }
  // sound effects: whooshes into cards, a swish under each punch line, a boom to open and close
  if (look.sfx) {
    const fx = await soundEffects();
    const list = fx ? sfxCues(plan, shown, fx) : [];
    if (list.length) {
      const first = args.filter((x) => x === "-i").length;
      list.forEach((c) => args.push("-i", c.file));
      list.forEach((c, k) => f.push(`[${first + k}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${c.gainDb}dB,adelay=${Math.round(c.t * 1000)}|${Math.round(c.t * 1000)}[fx${k}]`));
      f.push(`${a}${list.map((_, k) => `[fx${k}]`).join("")}amix=inputs=${list.length + 1}:duration=first:normalize=0,alimiter=limit=0.7:attack=2:release=60:level=false[afx]`);
      a = "[afx]";
      update({ log: `Sound effects: ${list.length}.` });
    }
  }
  args.push("-filter_complex", f.join(";"), "-map", "[v]", "-map", a, ...ENCODE, "-movflags", "+faststart", final);
  await run("ffmpeg", args);
  if (look.loudness) {
    update({ step: `Bringing the sound to ${look.loudness} LUFS`, progress: 0.97 });
    const r = await normalizeFile(final, { target: look.loudness });
    if (r) update({ log: `Loudness: ${r.before.toFixed(1)} → ${look.loudness} LUFS.` });
  }
  await fsp.writeFile(path.join(out, "short.srt"), srtFile(srt));
  await fsp.writeFile(path.join(out, "edit.json"), JSON.stringify(short, null, 2));
  if (!process.env.KEEP_WORK) await fsp.rm(work, { recursive: true, force: true });

  // v5: when each card and clip plays in the Short, and who speaks (the Graphic video uses it)
  const timeline = plan.map((it) => ({ kind: it.kind, t0: +Number(it.t0).toFixed(3), t1: +Number(it.t1).toFixed(3), ...(it.seg ? { speaker: it.seg.speaker || "", src: [+it.seg.start, +it.seg.end] } : {}) }));
  return { id: rid, file: `renders/${rid}/short.mp4`, captions: `renders/${rid}/short.srt`, duration: await duration(final), title: short.title || p.title, aspect: look.aspect, createdAt: new Date().toISOString(), timeline };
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
    const clip = path.join(work, "card.mkv");
    await renderCardPiece({ video: videoRef(p), dir, it, W, H, out: clip, accent: look.cardAccent });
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

// v3: a still of the name strap as it will look: a frame of this video (where Check speakers
// found someone, cropped to the Short's shape around them) with the chosen strap drawn on it.
export async function previewStrap(p, dir, rawLook) {
  const short = tidyShort({ ...p.short, look: { ...(p.short?.look || {}), ...rawLook } }, p.duration);
  const look = { ...short.look, strap: true, strapWhen: "every", strapSeconds: 8 };
  const [W, H] = frameSize(look, 720);
  const items = short.speakerCheck?.items || {};
  const named = [...short.quotes, ...short.segments].filter((x) => x.speaker && items[x.id]);
  const pick = named.find((x) => !items[x.id].wide) || named[0];
  const at = pick ? items[pick.id] : { t: short.segments[0]?.start + 1 || Math.min(60, (p.duration || 10) / 2), x: 0.5 };
  const speaker = pick?.speaker || short.segments.find((x) => x.speaker)?.speaker || "Speaker Name, Role, Company";
  const work = await fsp.mkdtemp(path.join(dir, ".preview-"));
  try {
    // the subtitles of that moment too, so the preview shows how the strap sits with them
    const cues = (p.srtText ? parseSrt(p.srtText) : []).filter((c) => c.end > at.t - 0.5 && c.start < at.t + 2.5);
    const it = { kind: "clip", t0: 0, t1: 3, voiceDur: 0, cues, seg: { start: at.t - 0.5, end: at.t + 2.5, speaker, audio: "clip", voiceText: "" } };
    const { ass } = buildOverlay({ W, H, items: [it], look, st: resolveStyle(look), cardText: cardText(W, H, look) });
    const assFile = path.join(work, "strap.ass");
    await fsp.writeFile(assFile, ass);
    await fsp.mkdir(path.join(dir, "previews"), { recursive: true });
    const name = "previews/strap.jpg";
    const esc = (f) => f.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
    const x = Math.max(0, Math.min(1, at.x ?? 0.5));
    await run("ffmpeg", [
      "-y", "-v", "error", ...inputAt(videoRef(p), Math.max(0, at.t - 0.5), 3),
      "-vf", `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}:'max(0,min(iw-ow,${x.toFixed(3)}*iw-ow/2))':(ih-oh)/2,setsar=1,ass='${esc(assFile)}':fontsdir='${esc(FONTS_DIR)}'`,
      "-ss", "1.7", "-frames:v", "1", "-q:v", "3", path.join(dir, name),
    ]);
    return { path: name, at: Date.now(), speaker };
  } finally {
    await fsp.rm(work, { recursive: true, force: true });
  }
}

// A quick look at a graphics style on this project: a short 720p render of the opener, the
// first few seconds of the first clip and the closer, then three stills side by side.
export async function previewStyle(p, dir, look) {
  const short = tidyShort({ ...p.short, look: { ...(p.short?.look || {}), ...look, resolution: 720 } }, p.duration);
  // the first clip; with lines only, the first line that plays
  const line = short.segments.length ? null : placeQuotes(short.quotes, p.srtText ? parseSrt(p.srtText) : [], short.look.quoteMax, short.look, cachedSilence(p), sourcesOf(p)).quotes.find((q) => q.use);
  const seg = short.segments[0] || (line && segment({ id: line.id, start: line.start, end: line.end, parts: line.parts, speaker: line.speaker, focus: line.focus }, p.duration));
  if (!seg) throw new Error("Add a clip, or show a line that is found in the subtitles, first: the preview uses the first one.");
  const st = resolveStyle(short.look);
  const clip = { ...seg, end: Math.min(seg.parts?.[0]?.end || seg.end, seg.start + 5), parts: [], audio: "clip", voiceText: "" };
  const outDir = path.join(dir, "previews", `style-${Date.now()}`);
  try {
    await renderShort({ ...p, short: { ...short, intro: [], outro: [], quotes: [], segments: [clip], speakersCard: null, look: { ...short.look, openerShow: "reveal", closerShow: "reveal" } } }, dir, () => {}, { outDir });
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

// what the second clean-up (clip-clean.js) uses from here
export const cleanKit = { askAI, parseJson, heardTimed, timeByEar, norm, sameWord, pausesNear, endsSentence };
