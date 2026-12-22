// ---------- Signals v1 · Graphic video ----------
// A talk turned into animated scenes: the AI reads the transcript and plans scenes from a fixed
// set of templates (hero, cards, merge, orbit, checklist, counter, speed, features), each timed
// to when the words are said; scripts/signals1-graphic.py draws them; ffmpeg lays them out with the
// speaker: graphics only (the speaker's voice), a corner inset, or a split screen.
// Everything is kept in the project's own folder, in graphic/ (graphic.json + the renders).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { probe, run } from "./ffmpeg.js";
import { track, onStop } from "./jobctx.js";
import { parseSrt } from "./srt.js";
import { askAI } from "./signals1.js";
import { sourcesOf, videoRef, inputAt, partAt, refExists } from "./signals1-sources.js";
import { rosterLine, dateline, toRoster, saveHeadshot } from "./signals1-events.js";
import { concatSession, concatBin } from "./signals1-concat.js";
import { parseJsonText, num as numIn } from "./safe.js";
import { normalizeFile } from "./loudness.js";
import { renderHfSlides, hyperframesInstalled } from "./signals1-hyperframes.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PY = path.join(ROOT, "tts-env", "bin", "python");
// the templates the AI picks from; "session" (the event intro: the session's title, date, stage and
// people with their headshots) is added from the event data, not by the AI
const AI_TYPES = ["hero", "cards", "merge", "orbit", "checklist", "counter", "speed", "features"];
export const SCENE_TYPES = ["session", "slide", "live", ...AI_TYPES];
// "slide" scenes: a presentation, one slide per point, in the layout that fits it; its items build
// in one by one, each at the second its words are said.
export const SLIDE_LAYOUTS = ["hero", "bullets", "steps", "options", "bar", "donut", "stats", "compare", "analysis", "icons", "quote"];
// "live" scenes: no fixed template. The graphics are built from what is said, line by line: each
// beat (a key word, a number, a list item, a quote, a comparison, an icon) comes in on the word
// it is said on, and the layout re-flows around it.
export const BEAT_KINDS = ["word", "stat", "list", "quote", "vs", "icon"];
export const BEAT_ICONS = ["bulb", "gear", "chart", "box", "star", "shield", "lock", "wallet", "card", "cart", "coin", "globe", "bolt", "person", "people", "chat", "clock", "heart", "check", "warn", "rocket", "target"];
export const LAYOUTS = { graphics: "Graphics only", inset: "Corner inset", split: "Split screen", custom: "Your own", cutout: "Speaker cut-out" };
// layouts and options only Concat can make (its AI cuts the speaker out / cleans the voice)
const needsConcat = (g) => g.layout === "cutout" || !!g.fx?.voice;

// The video's shape: 9:16 (a phone, 1080x1920) or 16:9 (landscape, 1920x1080), and for each
// layout where the graphics and the speaker go. Split screen is top / bottom in 9:16 and left /
// right in 16:9. "panel" graphics are drawn at the panel's real shape (scripts/signals1-graphic.py).
export const ASPECTS = ["9:16", "16:9"];
export function frameOf(g, layout = g.layout) {
  const land = g.aspect === "16:9";
  const W = land ? 1920 : 1080, H = land ? 1080 : 1920;
  if (layout === "split") {
    return land
      ? { W, H, land, job: { mode: "panel", width: 960, height: 1080, logo: false }, speaker: { x: 0, y: 0, w: 960, h: 1080 }, gfxAt: { x: 960, y: 0 } }
      : { W, H, land, job: { mode: "panel", width: 1080, height: 960, logo: false }, speaker: { x: 0, y: 0, w: 1080, h: 960 }, gfxAt: { x: 0, y: 960 } };
  }
  if (layout === "inset") {
    return land
      ? { W, H, land, job: { mode: "panel", width: W, height: H, logo: true }, speaker: { x: W - 300 - 40, y: 30, w: 300, h: 300 }, gfxAt: { x: 0, y: 0 } }
      : { W, H, land, job: { mode: "inset" }, speaker: { x: W - 256 - 32, y: 24, w: 256, h: 256 }, gfxAt: { x: 0, y: 0 } };
  }
  return { W, H, land, job: land ? { mode: "panel", width: W, height: H, logo: true } : { mode: "full" }, speaker: null, gfxAt: { x: 0, y: 0 } };
}
// "Your own" / the cut-out: the picture's size is a share of the short side, its place within the frame
function pipBox(pip, fr) {
  const S = Math.min(fr.W, fr.H);
  const pw = even(S * pip.size), ph = even(pw / PIP_SHAPES[pip.shape]);
  return { x: Math.round((fr.W - pw) * pip.x), y: Math.round((fr.H - ph) * pip.y), w: pw, h: Math.min(ph, fr.H) };
}

// "Speaker cut-out": the speaker without their background, standing in front of the scenes.
// Same placement knobs as "Your own" (no shape: the person's outline is the shape).
export const CUT_DEFAULT = { x: 1, y: 1, size: 0.62, shape: "tall", zoom: 1.15, focusX: 0.5, focusY: 0.1, border: false, follow: true };
const tidyCut = (raw) => ({ ...tidyPip({ ...CUT_DEFAULT, ...(raw || {}) }), shape: "tall", border: false });

// "Your own" layout: the speaker's video placed inside the graphics where you want it.
// x, y: where in the free space (0 = left/top, 1 = right/bottom); size: share of the width;
// shape: rounded | circle | square | wide (16:9) | tall (3:4); zoom 1-3 into the video, aimed at
// focusX / focusY (0-1); border: a white edge.
export const PIP_SHAPES = { rounded: 1, circle: 1, square: 1, wide: 16 / 9, tall: 3 / 4 };
// follow: the crop follows the speaker's face (focusX / focusY are used only when it is off)
export const PIP_DEFAULT = { x: 0.92, y: 0.04, size: 0.32, shape: "rounded", zoom: 1, focusX: 0.5, focusY: 0.15, border: true, follow: true };
export function tidyPip(raw = {}) {
  const c = (v, a, b, d) => (Number.isFinite(Number(v)) ? Math.max(a, Math.min(b, Number(v))) : d);
  const d = PIP_DEFAULT;
  return {
    x: c(raw.x, 0, 1, d.x), y: c(raw.y, 0, 1, d.y), size: c(raw.size, 0.15, 1, d.size),
    shape: PIP_SHAPES[raw.shape] ? raw.shape : d.shape,
    zoom: c(raw.zoom, 1, 3, d.zoom), focusX: c(raw.focusX, 0, 1, d.focusX), focusY: c(raw.focusY, 0, 1, d.focusY),
    border: raw.border !== undefined ? !!raw.border : d.border,
    follow: raw.follow !== undefined ? !!raw.follow : true,
  };
}

// ---------- saved state (graphic/graphic.json) ----------
const gdir = (dir) => path.join(dir, "graphic");
const gfile = (dir) => path.join(gdir(dir), "graphic.json");
export function loadGraphic(dir) {
  try {
    return JSON.parse(fs.readFileSync(gfile(dir), "utf8"));
  } catch {
    return { scenes: [], layout: "split", renders: [] };
  }
}
function saveGraphic(dir, g) {
  fs.mkdirSync(gdir(dir), { recursive: true });
  // the scenes are kept for each video they were planned for (each made Short, the clips, the
  // whole talk), so going back to one brings its scenes back
  if (g.plannedFor && Array.isArray(g.scenes)) g.plans = { ...(g.plans || {}), [g.plannedFor]: g.scenes };
  g.updatedAt = new Date().toISOString();
  fs.writeFileSync(gfile(dir), JSON.stringify(g, null, 2));
  return g;
}
// Which video the Graphic video is made from. "clips" (the default when the Short has clips): the
// Short's lines and clips, cut clean from the talk (no cards, captions or straps of the Short) and
// played back to back, with the transcript moved to match. "whole": the whole talk.
function shortClips(p) {
  const sh = p.short || {};
  return [...(sh.quotes || []), ...(sh.segments || [])].filter((x) => x.id && Number.isFinite(Number(x.start)) && Number(x.end) > Number(x.start));
}
// the clips picked for the Graphic video (all of them unless some were left out)
function clipRanges(p, g = {}) {
  const off = new Set(Array.isArray(g.clipsOff) ? g.clipsOff : []);
  return shortClips(p).filter((x) => !off.has(x.id))
    .flatMap((x) => (x.parts?.length >= 2 ? x.parts : [{ start: x.start, end: x.end }]))
    .map((r) => ({ start: Number(r.start), end: Number(r.end) }))
    .filter((r) => Number.isFinite(r.start) && Number.isFinite(r.end) && r.end > r.start + 0.2);
}
// the Shorts made in this project (Make step), newest first
function madeShorts(p, dir) {
  return (p.renders || []).filter((r) => r.file && fs.existsSync(path.join(dir, r.file)));
}
function pickedShort(p, dir, g) {
  const all = madeShorts(p, dir);
  return all.find((r) => r.id === g.shortId) || all[0] || null;
}
export function sourceInfo(p, g, dir) {
  if (g.source === "short" && dir) {
    const r = pickedShort(p, dir, g);
    if (r) return { kind: "short", key: `short-${r.id}`, duration: g.shortLens?.[r.id] || Number(r.duration) || p.duration, clips: shortClips(p).length, short: r };
  }
  const ranges = clipRanges(p, g);
  const kind = g.source !== "whole" && g.source !== "short" && ranges.length ? "clips" : "whole";
  if (kind === "whole") {
    // several videos: the whole talk is every video, one after another (cut from each, like clips)
    const list = sourcesOf(p);
    if (list.length < 2) return { kind, key: "whole", duration: p.duration, clips: shortClips(p).length };
    const whole = list.map((x) => ({ start: x.offset, end: x.offset + x.duration }));
    const wkey = `whole-${crypto.createHash("sha1").update(JSON.stringify(list.map((x) => [x.id, x.offset]))).digest("hex").slice(0, 10)}`;
    return { kind, key: wkey, ranges: whole, duration: p.duration, clips: shortClips(p).length };
  }
  const key = `clips-${crypto.createHash("sha1").update(JSON.stringify(ranges)).digest("hex").slice(0, 10)}`;
  return { kind, key, ranges, duration: +ranges.reduce((a, r) => a + r.end - r.start, 0).toFixed(3), clips: shortClips(p).length };
}
const srtTime = (t) => {
  const ms = Math.max(0, Math.round(t * 1000));
  const z = (n, l = 2) => String(n).padStart(l, "0");
  return `${z(Math.floor(ms / 3600000))}:${z(Math.floor(ms / 60000) % 60)}:${z(Math.floor(ms / 1000) % 60)},${z(ms % 1000, 3)}`;
};
// The project as seen from the chosen source: videoPath, srtText and duration of the clips video.
// video: false when only the transcript is needed (planning): nothing is cut then.
export async function withSource(p, dir, update = () => {}, { video = true } = {}) {
  const src = sourceInfo(p, loadGraphic(dir), dir);
  if (src.kind === "whole" && (!src.ranges || !video)) return { ...p, graphicSource: src };
  if (src.kind === "short") {
    // the finished Short from its first clip to its last: its own intro / outro cards are left out
    // (the Graphic video has its own intro, opener and closer); its captions and straps stay
    const r = src.short;
    const file = path.join(dir, r.file);
    const srt = r.captions && fs.existsSync(path.join(dir, r.captions)) ? fs.readFileSync(path.join(dir, r.captions), "utf8") : "";
    const info = await probe(file);
    const tl = shortTimeline(p, dir, r, parseSrt(srt), info.duration || src.duration);
    const out = path.join(gdir(dir), `source-short-${r.id}.mp4`);
    if (!fs.existsSync(out)) {
      update({ step: "Taking the clips out of the Short", log: `The Short's own intro and outro cards are left out (${tl.start.toFixed(1)} s to ${tl.end.toFixed(1)} s of the Short is used).` });
      fs.mkdirSync(gdir(dir), { recursive: true });
      const tmp = `${out}.part.mp4`;
      await run("ffmpeg", ["-y", "-v", "error", "-ss", tl.start.toFixed(3), "-t", (tl.end - tl.start).toFixed(3), "-i", file, "-c:v", "libx264", "-crf", "16", "-preset", "veryfast", ...(info.hasAudio ? ["-c:a", "aac", "-b:a", "192k"] : []), "-movflags", "+faststart", tmp]);
      fs.renameSync(tmp, out);
    }
    const cues = parseSrt(srt).map((c) => ({ ...c, start: c.start - tl.start, end: c.end - tl.start })).filter((c) => c.end > 0.1 && c.start < tl.end - tl.start - 0.1)
      .map((c) => ({ ...c, start: Math.max(0, c.start), end: Math.min(tl.end - tl.start, c.end) }));
    const srtText = cues.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}\n`).join("\n");
    const duration = +(tl.end - tl.start).toFixed(3);
    const g = loadGraphic(dir);
    if (g.shortLens?.[r.id] !== duration) saveGraphic(dir, { ...g, shortLens: { ...(g.shortLens || {}), [r.id]: duration } }); // its length without the cards
    return { ...p, videoPath: out, srtText, duration, graphicSource: { ...src, duration, speakers: tl.speakers, cards: { file, start: tl.start, end: tl.end, total: info.duration || tl.end } } };
  }
  // each range is cut from its own video (several videos: the one it is in), then put together
  const V = videoRef(p);
  if (!refExists(V)) throw new Error("A video file of this project is missing.");
  const out = path.join(gdir(dir), `source-${src.key}.mp4`);
  if (!fs.existsSync(out)) {
    if (src.kind === "whole") update({ step: "Putting the project's videos one after another", log: `Graphic video uses the whole talk: ${sourcesOf(p).length} videos (${src.duration.toFixed(1)} s).` });
    else update({ step: `Cutting the Short's ${src.clips} clips from the talk`, log: `Graphic video uses the Short's ${src.clips} clips (${src.duration.toFixed(1)} s), not the whole talk.` });
    fs.mkdirSync(gdir(dir), { recursive: true });
    for (const f of fs.readdirSync(gdir(dir))) if (/^source-(clips|whole)-.*\.mp4$/.test(f)) fs.rmSync(path.join(gdir(dir), f), { force: true });
    const infos = new Map();
    for (const r of src.ranges) {
      const f = partAt(V, r.start).path;
      if (!infos.has(f)) infos.set(f, await probe(f));
    }
    const first = infos.values().next().value;
    const [FW, FH] = [Math.round((first.width || 1920) / 2) * 2, Math.round((first.height || 1080) / 2) * 2];
    const hasAudio = [...infos.values()].some((x) => x.hasAudio !== false);
    const ins = src.ranges.flatMap((r) => inputAt(V, r.start, r.end - r.start));
    const n = src.ranges.length;
    // videos of other sizes are fitted to the first one's frame; one without sound gets silence
    const norm = src.ranges.map((r, i) => {
      const own = infos.get(partAt(V, r.start).path);
      const fit = own.width === first.width && own.height === first.height ? "" : `scale=${FW}:${FH}:force_original_aspect_ratio=decrease,pad=${FW}:${FH}:(ow-iw)/2:(oh-ih)/2,setsar=1,`;
      const a = !hasAudio ? "" : own.hasAudio !== false ? `[${i}:a]aresample=48000,asetpts=PTS-STARTPTS[a${i}];` : `anullsrc=r=48000:cl=stereo,atrim=duration=${(r.end - r.start).toFixed(3)}[a${i}];`;
      return `[${i}:v]setpts=PTS-STARTPTS,${fit}fps=30,format=yuv420p[v${i}];` + a;
    }).join("");
    const cat = src.ranges.map((_, i) => `[v${i}]` + (hasAudio ? `[a${i}]` : "")).join("") + `concat=n=${n}:v=1:a=${hasAudio ? 1 : 0}[v]` + (hasAudio ? "[a]" : "");
    const tmp = `${out}.part.mp4`;
    await run("ffmpeg", ["-y", "-v", "error", ...ins, "-filter_complex", norm + cat, "-map", "[v]", ...(hasAudio ? ["-map", "[a]", "-c:a", "aac", "-b:a", "192k"] : []), "-c:v", "libx264", "-crf", "16", "-preset", "veryfast", "-movflags", "+faststart", tmp]);
    fs.renameSync(tmp, out);
  }
  // the transcript, moved onto the clips' timeline
  const cues = parseSrt(p.srtText || "");
  const moved = [];
  let at = 0;
  for (const r of src.ranges) {
    for (const c of cues) {
      const a = Math.max(c.start, r.start), b = Math.min(c.end, r.end);
      if (b - a > 0.15) moved.push({ start: at + a - r.start, end: at + b - r.start, text: c.text });
    }
    at += r.end - r.start;
  }
  const srtText = moved.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}\n`).join("\n");
  // who speaks when, on the clips' timeline
  const off = new Set(loadGraphic(dir).clipsOff || []);
  const speakers = [];
  let t = 0;
  for (const x of src.kind === "whole" ? [] : shortClips(p).filter((x) => !off.has(x.id))) {
    const len = (x.parts?.length >= 2 ? x.parts : [{ start: x.start, end: x.end }]).reduce((a, q) => a + Number(q.end) - Number(q.start), 0);
    if (len > 0.2) speakers.push({ t0: +t.toFixed(3), t1: +(t + len).toFixed(3), speaker: x.speaker || "" });
    t += Math.max(0, len);
  }
  return { ...p, videoPath: out, srtText, duration: src.duration, graphicSource: { ...src, speakers } };
}
// The opener and closer from the Short's Style (its headline, dateline, event, end text, logos),
// drawn in the graphic look and put before / after the video.
export function tidyBookends(b = {}) {
  return { opener: b.opener !== false, closer: b.closer !== false };
}
function bookendJobs(p, dir, g) {
  const look = p.short?.look || {};
  const abs = (rel) => (rel && fs.existsSync(path.join(dir, rel)) ? path.join(dir, rel) : "");
  const b = tidyBookends(g.bookends);
  return {
    opener: b.opener ? { kind: "opener", duration: 3.5, title: look.openerTitle || p.short?.title || p.title, kicker: look.dateline || "", sub: look.event || "", logo: abs(look.eventLogo) } : null,
    closer: b.closer ? { kind: "closer", duration: 3, title: look.endText || "Follow for more", kicker: "", sub: look.endSub || "", logo: abs(look.endLogo) || abs(look.eventLogo) } : null,
  };
}
export function bookendView(p, dir, g) {
  const j = bookendJobs(p, dir, { bookends: { opener: true, closer: true } });
  return { opener: { title: j.opener.title, kicker: j.opener.kicker, sub: j.opener.sub, logo: !!j.opener.logo }, closer: { title: j.closer.title, sub: j.closer.sub, logo: !!j.closer.logo } };
}
async function addBookends(out, p, dir, g, preview, update) {
  const jobs = bookendJobs(p, dir, g);
  if (!jobs.opener && !jobs.closer) return;
  update({ step: "Adding the opener and closer…" });
  const info = await probe(out);
  const fps = preview ? 15 : 30;
  const parts = [];
  const cards = p.graphicSource?.kind === "short" ? p.graphicSource.cards : null;
  if (cards) {
    // a made Short already has its intro and outro cards: those are used, as they are
    const cut = [["opener", 0, cards.start], ["closer", cards.end, cards.total]];
    for (const [k, a, b] of cut) {
      if (!jobs[k] || b - a < 0.3) continue;
      const f = out.replace(/\.mp4$/, `-${k}.mp4`);
      const ci = await probe(cards.file);
      await run("ffmpeg", ["-y", "-v", "error", "-ss", a.toFixed(3), "-t", (b - a).toFixed(3), "-i", cards.file, ...(ci.hasAudio ? [] : ["-f", "lavfi", "-t", (b - a).toFixed(3), "-i", "anullsrc=r=48000:cl=stereo"]),
        "-vf", `scale=${info.width}:${info.height}:force_original_aspect_ratio=decrease,pad=${info.width}:${info.height}:(ow-iw)/2:(oh-ih)/2,fps=${fps}`, "-map", "0:v", "-map", ci.hasAudio ? "0:a" : "1:a",
        "-c:v", "libx264", "-crf", preview ? "28" : "18", "-preset", preview ? "ultrafast" : "medium", "-c:a", "aac", "-shortest", f]);
      parts.push([k, f]);
    }
    jobs.opener = jobs.closer = null;
  }
  for (const k of ["opener", "closer"]) {
    if (!jobs[k]) continue;
    const f = out.replace(/\.mp4$/, `-${k}.mp4`);
    await runPython({ ...jobs[k], mode: "bookend", out: f, fps, width: info.width, height: info.height, crf: preview ? 28 : 18, preset: preview ? "ultrafast" : "medium" }, update, 0.95, 0.97);
    parts.push([k, f]);
  }
  const list = [...parts.filter(([k]) => k === "opener").map(([, f]) => f), out, ...parts.filter(([k]) => k === "closer").map(([, f]) => f)];
  const a = info.hasAudio;
  const filter = list.map((_, i) => `[${i}:v]fps=${fps},scale=${info.width}:${info.height},setsar=1,format=yuv420p[v${i}];` + (a ? `[${i}:a]aresample=48000,aformat=channel_layouts=stereo[a${i}];` : "")).join("") +
    list.map((_, i) => `[v${i}]` + (a ? `[a${i}]` : "")).join("") + `concat=n=${list.length}:v=1:a=${a ? 1 : 0}[v]` + (a ? "[a]" : "");
  const tmp = out.replace(/\.mp4$/, "-all.mp4");
  await run("ffmpeg", ["-y", "-v", "error", ...list.flatMap((f) => ["-i", f]), "-filter_complex", filter, "-map", "[v]", ...(a ? ["-map", "[a]", "-c:a", "aac", "-b:a", "192k"] : []), "-c:v", "libx264", "-crf", preview ? "28" : "18", "-preset", preview ? "ultrafast" : "medium", "-movflags", "+faststart", tmp]);
  parts.forEach(([, f]) => fs.rmSync(f, { force: true }));
  fs.renameSync(tmp, out);
}

// Where a made Short's clips are (after its intro cards, before its outro) and who speaks in each.
// Shorts made from now on carry their timeline; for older ones it is worked out from the captions
// (they only run over the clips) and the clips' lengths in edit.json.
function shortTimeline(p, dir, r, cues, dur) {
  const clips = (r.timeline || []).filter((x) => x.kind === "clip");
  if (clips.length) {
    const start = clips[0].t0, end = clips[clips.length - 1].t1;
    return { start, end, speakers: clips.map((x) => ({ t0: +(x.t0 - start).toFixed(3), t1: +(x.t1 - start).toFixed(3), speaker: x.speaker || "" })) };
  }
  let edit = null;
  try { edit = JSON.parse(fs.readFileSync(path.join(dir, path.dirname(r.file), "edit.json"), "utf8")); } catch {}
  const introLen = (edit?.intro || []).reduce((a, c) => a + (Number(c.seconds) || 0), 0) + (edit?.speakersCard?.on ? Number(edit.speakersCard.seconds) || 0 : 0);
  const outroLen = (edit?.outro || []).reduce((a, c) => a + (Number(c.seconds) || 0), 0);
  let start = cues.length ? Math.max(0, cues[0].start - 0.35) : 0;
  let end = cues.length ? Math.min(dur, cues[cues.length - 1].end + 0.5) : dur;
  if (introLen && Math.abs(introLen - start) < 1.5) start = Math.min(start, introLen); // the cards' own length when it agrees
  if (outroLen && dur - outroLen > end - 0.2) end = Math.max(end, Math.min(dur, dur - outroLen));
  // who says each caption line: the clip whose words in the talk's transcript match it best
  // (in order: a line belongs to the same clip as the one before, or a later one)
  const picked = [...(edit?.quotes || []), ...(edit?.segments || [])];
  const words = (t) => String(t || "").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((w) => w.length > 2);
  const talk = parseSrt(p.srtText || "");
  const bag = picked.map((x) => new Set(words(talk.filter((c) => (x.parts?.length >= 2 ? x.parts : [{ start: x.start, end: x.end }]).some((q) => c.end > Number(q.start) - 1 && c.start < Number(q.end) + 1)).map((c) => c.text).join(" "))));
  const speakers = [];
  let at = 0;
  for (const c of cues) {
    if (c.end < start || c.start > end) continue;
    const w = words(c.text);
    let best = at, score = -1;
    for (let k = at; k < Math.min(picked.length, at + 4); k++) {
      const hit = w.length ? w.filter((x) => bag[k].has(x)).length / w.length : 0;
      if (hit > score + 0.15 || (k === at && hit >= score)) { best = k; score = hit; }
    }
    at = best;
    const t0 = Math.max(0, c.start - start), t1 = c.end - start;
    const last = speakers[speakers.length - 1];
    const who = picked[best]?.speaker || "";
    if (last && last.speaker === who) last.t1 = +t1.toFixed(3);
    else {
      if (last) last.t1 = +t0.toFixed(3);
      speakers.push({ t0: +(speakers.length ? t0 : 0).toFixed(3), t1: +t1.toFixed(3), speaker: who });
    }
  }
  if (speakers.length) speakers[speakers.length - 1].t1 = +(end - start).toFixed(3);
  return { start, end: Math.max(start + 1, end), speakers };
}
const sourceLabel = (p) => (p.graphicSource?.kind === "short" ? p.graphicSource.short.title || "Made Short" : p.graphicSource?.kind === "clips" ? "The Short's clips" : "The whole talk");
const speakerAt = (spk, t) => (spk || []).find((x) => t >= x.t0 - 0.05 && t < x.t1)?.speaker || "";

// The scenes as drawn. The event intro scene is left out when the opener already shows the event
// (and the speakers card is off): the first scene then starts at 0, with the voice.
function drawnScenes(g) {
  const show = tidyShow(g.show), b = tidyBookends(g.bookends);
  const list = (g.scenes || []).filter((x) => !(x.type === "session" && ((b.opener && !show.speakers) || g.source === "short")));
  if (list.length && list.length < (g.scenes || []).length) list[0] = { ...list[0], start: 0 };
  return list;
}
const wantsIntro = (g) => g.source !== "short" && !(tidyBookends(g.bookends).opener && !tidyShow(g.show).speakers);

// When a word is said: the caption line with the most of its words, and how far into that line the
// first of them comes (by letters, the closest a caption file gets to word timing).
function wordTime(cues, text, near, within = 6) {
  const words = (t) => String(t || "").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((w) => w.length > 2);
  const want = words(text);
  if (!want.length) return null;
  let best = null;
  for (const c of cues) {
    if (Math.abs(c.start - near) > within) continue;
    const lw = String(c.text).toLowerCase();
    const hits = want.filter((w) => lw.includes(w.slice(0, Math.max(4, w.length - 2))));
    if (!hits.length) continue;
    const score = hits.length / want.length - Math.abs(c.start - near) / 60;
    if (!best || score > best.score) {
      const pos = Math.min(...hits.map((w) => lw.indexOf(w.slice(0, Math.max(4, w.length - 2)))));
      best = { score, t: c.start + (c.end - c.start) * (pos / Math.max(1, lw.length)) };
    }
  }
  return best ? +best.t.toFixed(2) : null;
}

// scenes planned for another source (the whole talk, or older clips) don't fit this one
const staleScenes = (g, src) => !!g.scenes?.length && (g.plannedFor || "whole") !== src.key;

export function graphicView(p, dir) {
  const g = loadGraphic(dir);
  const src = sourceInfo(p, g, dir);
  const srcFile = `source-${src.key}.mp4`;
  const ag = p.agenda;
  const event = ag?.session
    ? { title: ag.event?.title || "", session: ag.session.title, dateline: dateline(ag), stage: [ag.session.stage, ag.session.hall].filter(Boolean).join(", "), people: (ag.session.people || []).map(rosterLine) }
    : null;
  return { ...g, pip: tidyPip(g.pip), cut: tidyCut(g.cut), fx: { voice: !!g.fx?.voice }, needsConcat: needsConcat(g), concatModels: concatModels(), event, concatInstalled: !!concatBin(), concat: (g.concat || []).filter((c) => fs.existsSync(c.folder)), renders: (g.renders || []).filter((r) => fs.existsSync(path.join(gdir(dir), r.file))), base: `/signals1-files/${p.id}/graphic/`,
    source: { kind: src.kind, choice: ["whole", "short"].includes(g.source) ? g.source : "clips", clips: src.clips, duration: src.duration,
      items: shortClips(p).map((x, i) => ({ id: x.id, n: i + 1, start: Number(x.start), end: Number(x.end), length: +(x.parts?.length >= 2 ? x.parts.reduce((a, q) => a + q.end - q.start, 0) : x.end - x.start).toFixed(1), speaker: String(x.speaker || "").split(",")[0], note: x.note || x.text || "", on: !(g.clipsOff || []).includes(x.id) })),
      shorts: madeShorts(p, dir).map((r) => ({ id: r.id, title: r.title || "Short", duration: r.duration, aspect: r.aspect, createdAt: r.createdAt })), shortId: pickedShort(p, dir, g)?.id || "",
      url: src.kind === "short" ? `/signals1-files/${p.id}/${src.short.file}` : src.kind === "clips" && fs.existsSync(path.join(gdir(dir), srcFile)) ? `/signals1-files/${p.id}/graphic/${srcFile}` : "" },
    show: tidyShow(g.show), hyperframes: hyperframesInstalled(), bookends: tidyBookends(g.bookends), bookendText: bookendView(p, dir, g), stale: staleScenes(g, src), aspect: g.aspect === "16:9" ? "16:9" : "9:16" };
}
export function setGraphic(p, dir, { scenes, layout, pip, cut, fx, source, shortId, bookends, clipsOff, show, aspect }) {
  const g = loadGraphic(dir);
  if (ASPECTS.includes(aspect)) g.aspect = aspect;
  if (["whole", "clips", "short"].includes(source)) g.source = source;
  if (typeof shortId === "string") g.shortId = shortId;
  if (show && typeof show === "object") g.show = tidyShow({ ...tidyShow(g.show), ...show });
  if (Array.isArray(clipsOff)) {
    const ids = new Set(shortClips(p).map((x) => x.id));
    const off = clipsOff.filter((id) => ids.has(id));
    if (off.length < ids.size) g.clipsOff = off; // at least one clip stays in
  }
  if (bookends && typeof bookends === "object") g.bookends = tidyBookends({ ...g.bookends, ...bookends });
  if (pip && typeof pip === "object") g.pip = tidyPip(pip);
  if (cut && typeof cut === "object") g.cut = tidyCut(cut);
  if (fx && typeof fx === "object") g.fx = { voice: !!fx.voice };
  if (source !== undefined || shortId !== undefined || clipsOff !== undefined) {
    const key = sourceInfo(p, g, dir).key;
    if (key !== g.plannedFor && g.plans?.[key]?.length) {
      g.scenes = g.plans[key];
      g.plannedFor = key;
    }
  }
  if (Array.isArray(scenes)) g.scenes = tidyScenes(scenes, sourceInfo(p, g, dir).duration);
  if (layout && LAYOUTS[layout]) g.layout = layout;
  saveGraphic(dir, g);
  return graphicView(p, dir);
}
export function removeGraphicRender(p, dir, rid) {
  const g = loadGraphic(dir);
  const r = (g.renders || []).find((x) => x.id === rid);
  if (r) fs.rmSync(path.join(gdir(dir), r.file), { force: true });
  g.renders = (g.renders || []).filter((x) => x.id !== rid);
  saveGraphic(dir, g);
  return graphicView(p, dir);
}

// ---------- scenes: one shape for the AI, the editor and the renderer ----------
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const str = (v, max = 80) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

// Sorted, inside the video, back to back (each scene runs until the next one starts), at least
// 2.5 s long, with the fields each template uses.
export function tidyScenes(raw, total) {
  const T = num(total, 60);
  let list = (raw || [])
    .map((s) => (s ? { ...s, type: String(s.type || s.template || "").toLowerCase().trim() } : s))
    .filter((s) => s && SCENE_TYPES.includes(s.type))
    .map((s) => ({
      type: s.type,
      start: Math.max(0, Math.min(T, num(s.start))),
      kicker: str(s.kicker, 40),
      title: str(s.title, s.type === "session" ? 110 : 70),
      sub: str(s.sub, 70),
      items: (Array.isArray(s.items) ? s.items : []).slice(0, s.type === "slide" ? 8 : 6).map((it) => (typeof it === "string" ? { text: str(it, 40) } : { text: str(it.text, 90), sub: str(it.sub, 50), ok: it.ok !== false, at: it.at == null || it.at === "" ? null : num(it.at), ...(it.photo ? { photo: str(it.photo, 120) } : {}), ...(s.type === "slide" ? { value: num(it.value), icon: BEAT_ICONS.includes(it.icon) ? it.icon : "", on: !!it.on } : {}) })).filter((it) => it.text || (s.type === "slide" && it.value)),
      speaker: str(s.speaker, 160),
      count: Math.round(Math.max(2, Math.min(7, num(s.count, 5)))),
      result: str(s.result, 50),
      center: str(s.center, 14),
      value: num(s.value),
      prefix: str(s.prefix, 4),
      suffix: str(s.suffix, 6),
      label: str(s.label, 30),
      highlight: str(s.highlight, 40),
      footer: str(s.footer, 40),
      at: s.at == null || s.at === "" ? null : num(s.at),
      ...(s.type === "live" ? { beats: tidyBeats(s.beats) } : {}),
      ...(s.type === "slide" ? { layout: SLIDE_LAYOUTS.includes(s.layout) ? s.layout : "bullets", left: str(s.left, 30), right: str(s.right, 30), icon: BEAT_ICONS.includes(s.icon) ? s.icon : "" } : {}),
    }))
    .sort((a, b) => a.start - b.start);
  list = list.filter((s, i) => i === 0 || s.start - list[i - 1].start >= 2.5);
  if (list.length) list[0].start = 0;
  list.forEach((s, i) => (s.end = i < list.length - 1 ? list[i + 1].start : T));
  return list;
}

function tidyBeats(raw) {
  return (Array.isArray(raw) ? raw : []).slice(0, 8).map((b) => ({
    at: num(b?.at), kind: BEAT_KINDS.includes(b?.kind) ? b.kind : "word", text: str(b?.text, 60), sub: str(b?.sub, 60),
    value: num(b?.value), prefix: str(b?.prefix, 4), suffix: str(b?.suffix, 8), icon: BEAT_ICONS.includes(b?.icon) ? b.icon : "",
  })).filter((b) => b.text || b.kind === "stat").sort((a, b) => a.at - b.at);
}

// What the renderer gets: only the fields a template uses, times inside the scene.
// What is shown: the speakers card (the intro's photos and names; off unless switched on) and
// the name straps (on unless switched off).
export function tidyShow(v = {}) {
  // hyperframes: quote slides rendered by HyperFrames (a trial; server/signals1-hyperframes.js)
  return { speakers: v.speakers === true, straps: v.straps !== false, hyperframes: v.hyperframes === true };
}
function forRenderer(s, dir, photos, show = tidyShow()) {
  const inside = (t) => (t == null ? undefined : Math.max(s.start + 0.3, Math.min(s.end - 0.8, t)));
  const items = s.items.map((it) => ({ text: it.text, title: it.text, sub: it.sub, note: it.sub, done: it.sub ? undefined : "Done", ok: it.ok, at: inside(it.at) }));
  const o = { type: s.type, start: s.start, end: s.end, kicker: s.kicker, title: s.title, sub: s.sub, items, count: s.count, result: s.result, center: s.center, value: s.value, prefix: s.prefix, suffix: s.suffix, label: s.label, highlight: s.highlight, footer: s.footer };
  if (s.type === "features") o.items = s.items.map((it) => ({ title: it.text, sub: it.sub, done: "Done", at: inside(it.at) }));
  if (s.type === "slide") {
    Object.assign(o, { layout: s.layout, left: s.left, right: s.right, icon: s.icon });
    o.items = s.items.map((it) => ({ text: it.text, sub: it.sub, ok: it.ok, value: it.value, icon: it.icon, on: it.on, at: inside(it.at) }));
  }
  if (s.type === "live") o.beats = (s.beats || []).map((b) => ({ ...b, at: Math.max(s.start + 0.15, Math.min(s.end - 0.4, b.at)) }));
  if (s.type === "orbit") o.items = s.items.map((it) => it.text);
  if (s.type === "session") o.items = !show.speakers ? [] : s.items.map((it) => ({ text: it.text, sub: it.sub, photo: it.photo && fs.existsSync(path.join(dir, it.photo)) ? path.join(dir, it.photo) : "", at: inside(it.at) }));
  if (s.speaker && show.straps) {
    const [name, ...rest] = s.speaker.split(",").map((x) => x.trim());
    o.speaker = { name, org: rest.length ? rest[rest.length - 1] : "", photo: photos[s.speaker] || "" };
  }
  if (inside(s.at) != null) o.at = inside(s.at);
  if (s.type === "features" && s.at != null) o.footerAt = inside(s.at);
  return o;
}

// The transcript as short caption chunks (about 4 words), timed through each line by length.
export function captionChunks(srtText) {
  const out = [];
  for (const c of parseSrt(srtText || "")) {
    const words = String(c.text).replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
    if (!words.length) continue;
    const chunks = [];
    for (let i = 0; i < words.length; i += 4) chunks.push(words.slice(i, i + 4).join(" "));
    const total = chunks.reduce((a, ch) => a + ch.length + 1, 0);
    let t = c.start;
    for (const ch of chunks) {
      const d = ((c.end - c.start) * (ch.length + 1)) / total;
      out.push([Math.round(t * 100) / 100, Math.round((t + d) * 100) / 100, ch]);
      t += d;
    }
  }
  return out;
}

// ---------- the AI's plan ----------
const itemSchema = {
  type: "object",
  properties: { text: { type: "string" }, sub: { type: "string" }, ok: { type: "boolean" }, at: { type: "number" } },
  required: ["text", "sub", "ok", "at"],
  additionalProperties: false,
};
const sceneSchema = {
  type: "object",
  properties: {
    type: { type: "string", enum: AI_TYPES },
    start: { type: "number" },
    kicker: { type: "string" },
    title: { type: "string" },
    sub: { type: "string" },
    items: { type: "array", items: itemSchema },
    count: { type: "integer" },
    result: { type: "string" },
    center: { type: "string" },
    value: { type: "number" },
    prefix: { type: "string" },
    suffix: { type: "string" },
    label: { type: "string" },
    highlight: { type: "string" },
    footer: { type: "string" },
    at: { type: "number" },
    speaker: { type: "string" },
  },
  required: ["type", "start", "kicker", "title", "sub", "items", "count", "result", "center", "value", "prefix", "suffix", "label", "highlight", "footer", "at", "speaker"],
  additionalProperties: false,
};
const beatSchema = {
  type: "object",
  properties: { line: { type: "integer" }, word: { type: "string" }, kind: { type: "string", enum: BEAT_KINDS }, text: { type: "string" }, sub: { type: "string" }, value: { type: "number" }, prefix: { type: "string" }, suffix: { type: "string" }, icon: { type: "string", enum: BEAT_ICONS } },
  required: ["line", "word", "kind", "text", "sub", "value", "prefix", "suffix", "icon"],
  additionalProperties: false,
};
const slideItemSchema = {
  type: "object",
  properties: { line: { type: "integer" }, word: { type: "string" }, text: { type: "string" }, sub: { type: "string" }, value: { type: "number" }, icon: { type: "string", enum: BEAT_ICONS }, ok: { type: "boolean" }, on: { type: "boolean" } },
  required: ["line", "word", "text", "sub", "value", "icon", "ok", "on"],
  additionalProperties: false,
};
const slideSchema = {
  type: "object",
  properties: { scenes: { type: "array", items: { type: "object", properties: {
    line: { type: "integer" }, layout: { type: "string", enum: SLIDE_LAYOUTS }, kicker: { type: "string" }, title: { type: "string" }, sub: { type: "string" }, icon: { type: "string", enum: BEAT_ICONS },
    left: { type: "string" }, right: { type: "string" }, prefix: { type: "string" }, suffix: { type: "string" }, answer_line: { type: "integer" }, answer_word: { type: "string" }, speaker: { type: "string" }, items: { type: "array", items: slideItemSchema },
  }, required: ["line", "layout", "kicker", "title", "sub", "icon", "left", "right", "prefix", "suffix", "answer_line", "answer_word", "speaker", "items"], additionalProperties: false } } },
  required: ["scenes"],
  additionalProperties: false,
};
const liveSchema = {
  type: "object",
  properties: { scenes: { type: "array", items: { type: "object", properties: { line: { type: "integer" }, kicker: { type: "string" }, title: { type: "string" }, speaker: { type: "string" }, beats: { type: "array", items: beatSchema } }, required: ["line", "kicker", "title", "speaker", "beats"], additionalProperties: false } } },
  required: ["scenes"],
  additionalProperties: false,
};
const planSchema = { type: "object", properties: { scenes: { type: "array", items: sceneSchema } }, required: ["scenes"], additionalProperties: false };

function parseJson(text) {
  if (text && typeof text === "object") return text;
  const body = String(text || "").replace(/```(?:json)?/g, "");
  const a = body.indexOf("{");
  const b = body.lastIndexOf("}");
  if (a === -1 || b <= a) throw new Error("The AI's reply had no scenes in it. Try again.");
  return parseJsonText(body.slice(a, b + 1));
}

// What the AI is told about the event, when the project has its session picked from the event data.
function eventBrief(p) {
  const ag = p.agenda;
  const people = ag?.session?.people || [];
  if (!people.length) return "";
  return `This talk is from an event. Use it for names and context:
- Event: ${ag.event?.title || ""}${dateline(ag) ? ` (${dateline(ag)})` : ""}
- Session: ${ag.session.title}
- Topics: ${(ag.session.topics || []).join(", ")}
- People on this session (name, title, organisation):
${people.map((x) => `  - ${rosterLine(x)} [${x.role}]`).join("\n")}
"speaker": who is talking in that scene, written EXACTLY as one line above (name, title, organisation), only when the words make it clear (they name their own company, or say who they are); else "". Spell names and companies as above. Don't make a scene for the event itself: an intro is added for it.

`;
}

// The event intro: the session's title, date and place, and its people with their headshots.
export async function sessionScene(p, dir) {
  const ag = p.agenda;
  const people = (ag?.session?.people || []).slice(0, 6);
  const items = [];
  for (const x of people) {
    const photo = await saveHeadshot(dir, x).catch(() => "");
    items.push({ text: x.name, sub: x.org || x.title, photo });
  }
  return { type: "session", start: 0, kicker: dateline(ag), title: ag.session.title, sub: [ag.session.stage, ag.event?.title].filter(Boolean).join(" · "), items };
}

// The AI's scenes, its first one moved to 4.5 s so the intro has the opening seconds.
function withIntroRoom(scenes) {
  const list = scenes.filter((s) => s.type !== "session");
  if (list.length) list[0] = { ...list[0], start: Math.max(list[0].start, list.length > 1 ? Math.min(4.5, list[1].start - 2.5) : 4.5) };
  return list;
}

// The project's logos (Look and sound in the Shorts steps): the event logo and the end logo.
function logosOf(p, dir) {
  const look = p.short?.look || {};
  const abs = (rel) => (rel && fs.existsSync(path.join(dir, rel)) ? path.join(dir, rel) : "");
  return { event: abs(look.eventLogo), end: abs(look.endLogo) };
}

// rosterLine → headshot file, for the name straps (fetched once into the project's assets/)
async function speakerPhotos(p, dir, scenes) {
  const people = p.agenda?.session?.people || [];
  const want = new Set(scenes.map((s) => s.speaker).filter(Boolean));
  const out = {};
  for (const x of people) {
    const line = rosterLine(x);
    if (!want.has(line)) continue;
    const f = await saveHeadshot(dir, x).catch(() => "");
    if (f) out[line] = path.join(dir, f);
  }
  return out;
}

// The name straps from who is really speaking when (the source's speaker timeline), so the strap
// changes with the voice, not with the scenes. Empty when that is not known (the whole talk).
async function strapsFor(p, dir, g) {
  if (!tidyShow(g.show).straps) return [];
  const people = p.agenda?.session?.people || [];
  const spk = (p.graphicSource?.speakers || []).filter((x) => x.speaker).map((x) => ({ ...x, speaker: toRoster(x.speaker, people) || x.speaker }));
  if (!spk.length) return [];
  const photos = await speakerPhotos(p, dir, spk);
  return spk.map((x) => {
    const [name, ...rest] = x.speaker.split(",").map((v) => v.trim());
    return { t0: x.t0, t1: x.t1, name, org: rest.length ? rest[rest.length - 1] : "", photo: photos[x.speaker] || "" };
  });
}

// Where the speaker's picture sits over the graphics ("Your own" and the cut-out), so the slides
// keep their titles clear of it.
function avoidBox(g, layout) {
  const fr = frameOf(g, layout);
  const pip = layout === "custom" ? tidyPip(g.pip) : layout === "cutout" ? tidyCut(g.cut) : null;
  const box = pip ? pipBox(pip, fr) : fr.land && layout === "inset" ? fr.speaker : null;
  if (!box) return null;
  if (fr.job.mode !== "panel") return box;
  // in design units of the panel (the renderer draws it at least 1350 tall)
  const k = Math.min(1, fr.job.width / 1080, fr.job.height / 1350);
  return { x: box.x / k, y: box.y / k, w: box.w / k, h: box.h / k };
}

// Puts the event intro first (or refreshes it) from the event data, keeping the other scenes.
export async function addSessionScene(p, dir) {
  p = { ...p, duration: sourceInfo(p, loadGraphic(dir), dir).duration };
  if (!p.agenda?.session?.people?.length) throw new Error("Pick this video's session from the event data first (Source tab).");
  const g = loadGraphic(dir);
  g.scenes = tidyScenes([await sessionScene(p, dir), ...withIntroRoom(g.scenes || [])], p.duration);
  saveGraphic(dir, g);
  return graphicView(p, dir);
}

export async function planScenes(p, dir, ai, update) {
  p = await withSource(p, dir, update, { video: false });
  const cues = parseSrt(p.srtText || "");
  if (cues.length < 2) throw new Error("This project has no transcript yet. Add or make one in Source first.");
  const spk = p.graphicSource?.speakers || [];
  const who = (c) => speakerAt(spk, (c.start + c.end) / 2).split(",")[0];
  const total = num(p.duration, cues[cues.length - 1].end);
  const want = Math.max(3, Math.min(14, Math.round(total / 7)));
  const numbered = cues.map((c, i) => `${i} [${c.start.toFixed(1)}-${c.end.toFixed(1)}]${who(c) ? ` ${who(c)}:` : ""} ${c.text.replace(/\s+/g, " ")}`).join("\n");
  const prompt = `You turn a spoken talk (${total.toFixed(1)} seconds) into an animated presentation that plays with the speaker's voice: one slide per point, like a well-designed keynote deck, each slide building up while the point is said. Below are the caption lines, numbered, with times in seconds${spk.some((x) => x.speaker) ? " and who is speaking" : ""} (speech-to-text: fix obvious mishearings in what you show).

Make about ${want} slides, in order, covering the whole talk. A slide is one point (4-14 seconds).${spk.some((x) => x.speaker) ? " A slide never runs across a change of speaker: when the speaker changes, a new slide starts on that line." : ""}
- "line": the number of the line the slide starts on (the first slide starts on line 0).
- "layout": pick the one that shows the point best, and vary them across the deck:
    hero     = an opening idea or big statement. title (3-7 words), sub (one short line), icon. No items.
    bullets  = a list of points or things. items: text (2-5 words), sub (2-6 words or ""), icon.
    steps    = a sequence or process, in order. items: text (2-6 words).
    options  = a question with possible answers, one of which is the answer given. title = the question; items: text (the options); "on": true for the answer the speaker lands on.
    bar      = 2-5 numbers said and compared. items: text (label), value (the number); prefix / suffix for all of them.
    donut    = a share or percentage said (one item: value and what it is the share of), or parts of a whole (2-5 items with values).
    stats    = 1-4 key numbers said. items: value, text (2-4 word label), icon; prefix / suffix.
    compare  = this vs that. left / right: the two sides (1-4 words); items: text, ok true = left side, false = right side.
    analysis = for and against, pros and cons, what works and what doesn't. left / right: the column names ("" for Pros / Cons); items: text, ok true = for, false = against.
    icons    = 2-6 named things, concepts or players. items: text (1-3 words), icon.
    quote    = a striking line worth showing in the speaker's words (with their photo). One item: text (at most 14 words, their exact words).
  Use bar, donut and stats ONLY with numbers really said in the talk; never invent numbers.
- "kicker": the topic in 1-3 words; "title": the slide's headline, 2-7 words; "sub": "" or a short line under it.
- Each item is tied to the word it is said on: "line" = the number of the line the word is in (inside this slide), "word" = that word copied exactly from the line. The item appears at that moment. For options, the slide's "answer_line"/"answer_word" is where the answer is given.
- "icon" (slide and items): one of ${BEAT_ICONS.join(", ")}.
- Short on-screen words, never whole sentences (except a quote). Write in the language the speaker uses.

${eventBrief(p)}${ai?.brief ? `THE USER'S DIRECTION for these slides (follow it: what to show, how many slides, which layouts, the tone and wording; but only facts, words and numbers from the talk, never invented ones):
${String(ai.brief).slice(0, 1500)}

` : ""}Caption lines:
${numbered}

Answer with JSON only: {"scenes": [{"line": 0, "layout": "bullets", "kicker": "", "title": "...", "sub": "", "icon": "bulb", "left": "", "right": "", "prefix": "", "suffix": "", "answer_line": 0, "answer_word": "", "speaker": "", "items": [{"line": 0, "word": "...", "text": "...", "sub": "", "value": 0, "icon": "star", "ok": true, "on": false}]}]}`;
  update({ step: "The AI is designing the slides from what is said…", progress: 0.1 });
  const reply = await askAI(ai, prompt, slideSchema, (log) => update({ log }));
  const people = p.agenda?.session?.people || [];
  const lineAt = (n) => cues[Math.max(0, Math.min(cues.length - 1, Math.round(Number(n) || 0)))];
  // when a word is said: where it falls in its caption line, by letters
  const wordAt = (c, word) => {
    const lw = c.text.toLowerCase().replace(/\s+/g, " ");
    const w = String(word || "").toLowerCase().trim();
    let k = w ? lw.indexOf(w) : -1;
    if (k < 0 && w.length > 4) k = lw.indexOf(w.slice(0, 4));
    return +(c.start + (c.end - c.start) * (k < 0 ? 0.15 : k / Math.max(1, lw.length))).toFixed(2);
  };
  let planned = (parseJson(reply).scenes || []).map((x) => {
    const start = Math.round(Number(x?.line) || 0) <= 0 ? 0 : +lineAt(x.line).start.toFixed(2);
    const items = (Array.isArray(x?.items) ? x.items : []).map((it) => ({ ...it, at: Math.max(start + 0.3, wordAt(lineAt(it.line), it.word)) }));
    return { type: "slide", start, layout: x?.layout, kicker: x?.kicker || "", title: x?.title || "", sub: x?.sub || "", icon: x?.icon || "", left: x?.left || "", right: x?.right || "",
      prefix: x?.prefix || "", suffix: x?.suffix || "", at: x?.layout === "options" && x?.answer_word ? Math.max(start + 0.5, wordAt(lineAt(x.answer_line), x.answer_word)) : null, beats: items, speaker: x?.speaker || "" }; // "beats" until the end (split / merge below)
  }).sort((a, b) => a.start - b.start);
  // a scene that runs across a change of speaker is split there (each part keeps its beats)
  const changes = cues.map((c, i) => (i && who(c) && who(cues[i - 1]) && who(c) !== who(cues[i - 1]) ? c.start : null)).filter((t) => t != null);
  for (const t of changes) {
    const k = planned.findIndex((x, i) => x.start < t - 0.1 && (i === planned.length - 1 || planned[i + 1].start > t + 0.1));
    if (k < 0 || t - planned[k].start < 2.5 || (planned[k + 1]?.start ?? total) - t < 2.5) continue;
    const a = planned[k];
    planned.splice(k, 1, { ...a, beats: a.beats.filter((b) => b.at < t) }, { ...a, start: +t.toFixed(2), kicker: "", beats: a.beats.filter((b) => b.at >= t) });
  }
  // scenes too close together are merged (their beats kept)
  planned = planned.reduce((out, x) => {
    const last = out[out.length - 1];
    if (last && x.start - last.start < 2.5) last.beats.push(...x.beats);
    else out.push(x);
    return out;
  }, []);
  planned = planned.map(({ beats, ...x }) => ({ ...x, items: beats })).map((x) => {
    const said = speakerAt(spk, x.start + 0.3);
    const name = said || x.speaker || "";
    return { ...x, speaker: name ? toRoster(name, people) || name : "" };
  });
  let scenes = tidyScenes(planned, total);
  if (!scenes.length) throw new Error("The AI didn't plan any scenes. Try again, or another AI.");
  if (people.length && wantsIntro(loadGraphic(dir))) {
    update({ step: "Getting the speakers' photos…", progress: 0.85 });
    scenes = tidyScenes([await sessionScene(p, dir), ...withIntroRoom(scenes)], total);
  }
  const g = loadGraphic(dir);
  g.scenes = scenes;
  g.plannedFor = p.graphicSource.key;
  if (p.graphicSource.kind === "short") g.shortId = p.graphicSource.short.id; // keep this Short even when newer ones are made
  saveGraphic(dir, g);
  update({ step: `${scenes.length} scenes planned`, progress: 1 });
  return graphicView(p, dir);
}

// ---------- render ----------
function runPython(job, update, from, to) {
  return new Promise((resolve, reject) => {
    const pr = track(spawn(PY, [path.join(ROOT, "scripts", "signals1-graphic.py")], { stdio: ["pipe", "pipe", "pipe"] }));
    let err = "";
    pr.stderr.on("data", (d) => {
      const s = d.toString();
      const m = [...s.matchAll(/progress ([\d.]+)/g)].pop();
      if (m) update({ progress: from + (to - from) * Number(m[1]), quiet: true });
      else err = (err + s).slice(-2000);
    });
    pr.on("error", reject);
    pr.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`Drawing the scenes failed: ${err.trim().split("\n").slice(-4).join(" ")}`))));
    pr.stdin.end(JSON.stringify(job));
  });
}

const even = (n) => Math.max(2, Math.floor(n / 2) * 2);
const evenOff = (n) => Math.max(0, Math.floor(n / 2) * 2); // an offset: may be 0

// The speaker's picture for the top half of a split screen (1080x960) or the corner inset (square).
function speakerCrop(w, h, aspect, topShare) {
  if (w / h > aspect) {
    const cw = even(h * aspect);
    return { w: cw, h: even(h), x: evenOff((w - cw) / 2), y: 0 };
  }
  const ch = even(w / aspect);
  return { w: even(w), h: ch, x: 0, y: evenOff(Math.min(h * topShare, h - ch)) };
}

// Where the speaker's face is, over time (scripts/signals1-facefocus.py), so the split screen and the
// corner inset keep the whole head in the picture: one answer per speaker's stretch (or every
// 8 s when who speaks when isn't known). Saved next to the video, worked out once.
const FACE_MODEL = path.join(os.homedir(), ".cache", "recap-faces", "face_detection_yunet_2023mar.onnx");
async function faceTrack(p, dir, video, total, update) {
  if (!fs.existsSync(FACE_MODEL)) return [];
  const spk = p.graphicSource?.speakers || [];
  const windows = spk.length ? spk.map((x) => [x.t0, x.t1]) : Array.from({ length: Math.ceil(total / 8) }, (_, i) => [i * 8, Math.min(total, i * 8 + 8)]);
  const st = fs.statSync(video);
  const cache = path.join(gdir(dir), `faces-${path.basename(video, ".mp4")}.json`);
  const key = `${st.size}-${Math.round(st.mtimeMs)}-${JSON.stringify(windows)}`;
  try { const c = JSON.parse(fs.readFileSync(cache, "utf8")); if (c.key === key) return c.track; } catch {}
  update({ step: "Finding the speaker's face…" });
  const found = await new Promise((resolve) => {
    const pr = track(spawn(PY, [path.join(ROOT, "scripts", "signals1-facefocus.py")], { stdio: ["pipe", "pipe", "pipe"] }));
    let out = "";
    pr.stdout.on("data", (d) => (out += d));
    pr.on("error", () => resolve([]));
    pr.on("close", () => { try { resolve(JSON.parse(out)); } catch { resolve([]); } });
    pr.stdin.end(JSON.stringify({ video, model: FACE_MODEL, windows, step: windows.length > 60 ? 2 : 0.5 }));
  });
  const trackList = windows.map(([t0, t1], i) => ({ t0, t1, face: found[i] || null }));
  // a stretch with no face found takes its neighbour's
  for (let i = 0; i < trackList.length; i++) if (!trackList[i].face) trackList[i].face = trackList.slice(0, i).reverse().find((x) => x.face)?.face || trackList.slice(i + 1).find((x) => x.face)?.face || null;
  fs.writeFileSync(cache, JSON.stringify({ key, track: trackList }));
  return trackList;
}

// The crop (of size c.w x c.h in a w x h video) placed on a face: the face a little above the
// middle, with room above the head, and inside the picture.
function onFace(c, w, h, face, at = 0.42) {
  if (!face) return { x: c.x, y: c.y };
  const fh = face.h * h, cy = face.y * h, cx = face.x * w;
  const top = cy - fh / 2 - fh * 0.45; // the top of the head, plus a little room
  let y = Math.min(cy - c.h * at, top);
  y = Math.max(0, Math.min(h - c.h, y));
  const x = Math.max(0, Math.min(w - c.w, cx - c.w / 2));
  return { x: evenOff(x), y: evenOff(y) };
}

// An ffmpeg crop position that follows the face: x / y change at each speaker's stretch.
function followFace(c, w, h, faces, place = 0.42) {
  const at = faces.map((f) => ({ t: f.t0, ...onFace(c, w, h, f.face, place) }));
  if (!at.length) return { x: String(c.x), y: String(c.y) };
  // a small move (the same person shifting in their seat) eases over 0.6 s like a camera
  // operator would; a big one (another person) is a cut
  const big = { x: w * 0.15, y: h * 0.15 };
  const step = (k, a, prev) => {
    const d = a[k] - prev[k];
    if (!d) return null;
    const t0 = a.t.toFixed(3);
    return Math.abs(d) > big[k] ? `${d}*gte(t\\,${t0})` : `${d}*clip((t-${t0})/0.6\\,0\\,1)`;
  };
  const expr = (k) => [String(at[0][k]), ...at.slice(1).map((a, i) => step(k, a, at[i])).filter(Boolean)].join("+");
  return { x: `'${expr("x")}'`, y: `'${expr("y")}'` };
}

// The speaker crop for "Your own": the biggest box of that shape, zoomed in, aimed at the focus.
function pipCrop(w, h, aspect, zoom, fx, fy) {
  let bw = w, bh = w / aspect;
  if (bh > h) { bh = h; bw = h * aspect; }
  const cw = even(bw / zoom), ch = even(bh / zoom);
  return { w: cw, h: ch, x: evenOff((w - cw) * fx), y: evenOff((h - ch) * fy) };
}

// The shape's mask (white = shown) and its border, drawn as PNGs with the app's Python.
function pipMasks(shape, pw, ph, b, maskFile, edgeFile) {
  const code = `
import sys
from PIL import Image, ImageDraw
shape, pw, ph, b, mf, ef = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4]), sys.argv[5], sys.argv[6]
def draw(w, h, fill, mode):
    k = 4; im = Image.new(mode, (w * k, h * k), 0); d = ImageDraw.Draw(im)
    if shape == "circle": d.ellipse([0, 0, w * k - 1, h * k - 1], fill=fill)
    elif shape == "square": d.rectangle([0, 0, w * k - 1, h * k - 1], fill=fill)
    else: d.rounded_rectangle([0, 0, w * k - 1, h * k - 1], radius=int(min(w, h) * 0.12 * k), fill=fill)
    return im.resize((w, h), Image.LANCZOS)
draw(pw, ph, 255, "L").save(mf)
draw(pw + 2 * b, ph + 2 * b, (255, 255, 255, 255), "RGBA").save(ef)
`;
  return run(PY, ["-c", code, shape, String(pw), String(ph), String(b), maskFile, edgeFile]);
}

export async function renderGraphic(p, dir, { layout = "split", preview = false } = {}, update) {
  if (!LAYOUTS[layout]) throw new Error("Pick a layout.");
  const g = loadGraphic(dir);
  if (!g.scenes?.length) throw new Error("Plan the scenes first.");
  checkFresh(p, g, dir);
  p = await withSource(p, dir, update);
  if (!fs.existsSync(p.videoPath)) throw new Error("The project's video file is missing.");
  g.layout = layout;
  if (needsConcat(g)) return renderWithConcat(p, dir, g, { preview }, update);
  const info = await probe(p.videoPath);
  const total = info.duration || p.duration;
  const fps = preview ? 15 : 30;
  const id = `${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}-${crypto.randomBytes(2).toString("hex")}`;
  const fr = frameOf(g, layout);
  const out = path.join(gdir(dir), `${preview ? "preview" : "graphic"}-${layout}${fr.land ? "-169" : ""}-${id}.mp4`);
  const tmp = path.join(gdir(dir), `tmp-${id}.mp4`);
  fs.mkdirSync(gdir(dir), { recursive: true });
  onStop(() => [out, tmp].forEach((f) => fs.rmSync(f, { force: true })));

  const photos = await speakerPhotos(p, dir, g.scenes);
  const job = {
    out: tmp, duration: total, fps, ...fr.job,
    captions: p.graphicSource?.kind === "short" ? [] : captionChunks(p.srtText), logos: logosOf(p, dir), scenes: drawnScenes(g).map((s) => forRenderer(s, dir, photos, tidyShow(g.show))), straps: await strapsFor(p, dir, g), avoid: avoidBox(g, layout),
    crf: preview ? 28 : 18, preset: preview ? "ultrafast" : "medium",
  };
  let drawFrom = 0.02;
  if (tidyShow(g.show).hyperframes) {
    const hf = await renderHfSlides(job, path.join(gdir(dir), "hf-cache"), update, { from: 0.02, to: 0.3 });
    if (hf.rendered + hf.cached + hf.failed) update({ log: `HyperFrames: ${hf.rendered} quote slide(s) rendered in ${hf.seconds} s, ${hf.cached} from cache, ${hf.failed} failed` });
    drawFrom = 0.3;
  }
  update({ step: `Drawing ${g.scenes.length} scenes${preview ? " (quick preview)" : ""}…`, progress: drawFrom });
  const drawStart = Date.now();
  await runPython(job, update, drawFrom, 0.85);
  update({ log: `Scenes drawn in ${((Date.now() - drawStart) / 1000).toFixed(1)} s` });

  update({ step: `Putting it together: ${LAYOUTS[layout].toLowerCase()}…`, progress: 0.87 });
  const audio = info.hasAudio ? ["-map", "1:a:0", "-c:a", "aac", "-b:a", "192k"] : [];
  const enc = ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", preview ? "28" : "18", "-preset", preview ? "ultrafast" : "medium", "-r", String(fps)];
  const scale = preview ? (fr.land ? ",scale=960:-2" : ",scale=540:-2") : "";
  let filter;
  const extra = [], cleanup = [];
  if (layout === "graphics") {
    filter = `[0:v]null${scale}[v]`;
  } else if (layout === "inset") {
    const c = speakerCrop(info.width, info.height, 1, 0.05), b = fr.speaker;
    const f = followFace(c, info.width, info.height, await faceTrack(p, dir, p.videoPath, total, update));
    filter = `[1:v]crop=${c.w}:${c.h}:${f.x}:${f.y},scale=${b.w - 8}:${b.h - 8},pad=${b.w}:${b.h}:4:4:white[s];[0:v][s]overlay=${b.x}:${b.y}:shortest=1${scale}[v]`;
  } else if (layout === "custom") {
    const pip = tidyPip(g.pip);
    const { w: pw, h: ph, x: X, y: Y } = pipBox(pip, fr);
    const c = pipCrop(info.width, info.height, pw / ph, pip.zoom, pip.focusX, pip.focusY);
    const f = pip.follow ? followFace(c, info.width, info.height, await faceTrack(p, dir, p.videoPath, total, update)) : { x: c.x, y: c.y };
    const b = pip.border ? 6 : 0;
    const mask = path.join(gdir(dir), `tmp-${id}-mask.png`), edge = path.join(gdir(dir), `tmp-${id}-edge.png`);
    onStop(() => [mask, edge].forEach((f) => fs.rmSync(f, { force: true })));
    await pipMasks(pip.shape, pw, ph, b, mask, edge);
    extra.push("-loop", "1", "-i", mask, "-loop", "1", "-i", edge);
    cleanup.push(mask, edge);
    filter =
      `[1:v]crop=${c.w}:${c.h}:${f.x}:${f.y},scale=${pw}:${ph},setsar=1,format=rgba[sp];[2:v]format=gray[m];[sp][m]alphamerge[s];` +
      (b ? `[0:v][3:v]overlay=${X - b}:${Y - b}:shortest=1[b0];[b0][s]` : `[0:v][s]`) +
      `overlay=${X}:${Y}:shortest=1,format=yuv420p${scale}[v]`;
  } else {
    const b = fr.speaker, c = speakerCrop(info.width, info.height, b.w / b.h, 0.12);
    const f = followFace(c, info.width, info.height, await faceTrack(p, dir, p.videoPath, total, update));
    filter = `[1:v]crop=${c.w}:${c.h}:${f.x}:${f.y},scale=${b.w}:${b.h},setsar=1[s];[s][0:v]${fr.land ? "hstack" : "vstack"}=inputs=2:shortest=1${scale}[v]`;
  }
  await run("ffmpeg", ["-y", "-v", "error", "-i", tmp, "-i", p.videoPath, ...extra, "-filter_complex", filter, "-map", "[v]", ...audio, ...enc, "-shortest", "-movflags", "+faststart", out]);
  [tmp, ...cleanup].forEach((f) => fs.rmSync(f, { force: true }));
  await addBookends(out, p, dir, g, preview, update);
  // the finished video at the Short's loudness (YouTube plays at about -14 LUFS)
  if (!preview && p.short?.look?.loudness !== 0) await normalizeFile(out, { target: numIn(p.short?.look?.loudness, -14, -24, -9) }).catch((e) => update({ log: `Loudness not changed: ${e.message}` }));

  const fresh = loadGraphic(dir);
  const aspect = fr.land ? "16:9" : "9:16";
  const r = { id, layout, aspect, preview, file: path.basename(out), createdAt: new Date().toISOString(), from: sourceLabel(p) };
  // one preview per layout and shape is kept (the newest); final renders are all kept
  const same = (x) => x.preview && x.layout === layout && (x.aspect || "9:16") === aspect;
  if (preview) for (const old of (fresh.renders || []).filter(same)) fs.rmSync(path.join(gdir(dir), old.file), { force: true });
  fresh.renders = [r, ...(fresh.renders || []).filter((x) => !(preview && same(x)))];
  fresh.layout = layout;
  saveGraphic(dir, fresh);
  update({ step: preview ? "Preview ready" : "Video ready", progress: 1 });
  return { ...graphicView(p, dir), render: r };
}

// ---------- Open in Concat ----------
// The Graphic video as an editable Concat project, in <project>/concat/<name>: the scenes as one
// clip (drawn without captions), the speaker's video on the lane above it, placed as the layout
// puts it (and carrying the sound), and the captions as Concat captions you can edit or restyle.

// clip_transform/crop values that put source rect c (of a w x h video) into box (x, y, bw, bh)
function placeIn(c, w, h, box, FW, FH) {
  const crop = { left: c.x / w, top: c.y / h, right: (w - c.x - c.w) / w, bottom: (h - c.y - c.h) / h };
  const aspect = c.w / c.h;
  const fitW = aspect > FW / FH ? FW : FH * aspect;
  return { crop, scale: box.w / fitW, offsetX: (box.x + box.w / 2 - FW / 2) / FW, offsetY: (box.y + box.h / 2 - FH / 2) / FH };
}

// Which of Concat's AI models are downloaded (it gets them from its Settings, once).
export function concatModels() {
  const base = path.join(process.env.HOME || "", "Library", "Application Support", "app.concat.editor");
  const has = (sub, re) => {
    try { return fs.readdirSync(path.join(base, sub)).some((f) => re.test(f)); } catch { return false; }
  };
  // the voice filters need no model; the AI isolation (used in the Concat window) uses spleeter
  return { cutout: has("cutout-models", /^rvm-.*\.onnx$/), voice: true, isolation: has("cutout-models", /^spleeter-2stems-vocals/) };
}

// Builds the Graphic video as a Concat project (closed and saved) and returns its folder.
// The speaker clip gets the layout's placement; voice cleanup and the cut-out ride on it.
async function buildConcatProject(p, dir, g, update, { tag = "", from = 0.03, to = 0.8 } = {}) {
  if (!g.scenes?.length) throw new Error("Plan the scenes first.");
  if (!fs.existsSync(p.videoPath)) throw new Error("The project's video file is missing.");
  const layout = LAYOUTS[g.layout] ? g.layout : "split";
  const info = await probe(p.videoPath);
  const total = info.duration || p.duration;
  const id = `${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}-${crypto.randomBytes(2).toString("hex")}`;
  const root = path.join(dir, "concat");
  const name = `${tag || "Graphic video"} ${layout} ${id.slice(0, 19).replace("T", " ")}`.replace(/:/g, "-");
  const folder = path.join(root, name);
  const gfx = path.join(root, `graphics-${layout}-${id}.mp4`);
  fs.mkdirSync(root, { recursive: true });
  onStop(() => fs.rmSync(gfx, { force: true }));

  // 1. the scenes, without captions (Concat gets the captions as its own titles)
  const half = layout === "split";
  const photos = await speakerPhotos(p, dir, g.scenes);
  update({ step: `Drawing ${g.scenes.length} scenes for Concat…`, progress: from });
  const fr = frameOf(g, layout), FW = fr.W, FH = fr.H;
  await runPython({ out: gfx, duration: total, fps: 30, ...fr.job, captions: [], logos: logosOf(p, dir), scenes: drawnScenes(g).map((s) => forRenderer(s, dir, photos, tidyShow(g.show))), straps: await strapsFor(p, dir, g), avoid: avoidBox(g, layout), crf: 16, preset: "medium" }, update, from, from + (to - from) * 0.85);

  // 2. the Concat project
  update({ step: "Building the Concat project…", progress: to - (to - from) * 0.1 });
  const cc = await concatSession();
  try {
    await cc.call("project_create", { location: root, name, video: { width: FW, height: FH, rateNum: 30, rateDen: 1 } });
    const tl = await cc.call("timeline_read", { path: folder });
    const lanes = tl.timeline.tracks; // top to bottom
    const bottom = lanes[lanes.length - 1].id, above = lanes[lanes.length - 2]?.id || (await cc.call("track_add", { path: folder })).createdId;
    const mg = (await cc.call("media_import", { path: folder, file: gfx })).createdId;
    const mv = (await cc.call("media_import", { path: folder, file: p.videoPath })).createdId;
    const cg = (await cc.call("clip_add", { path: folder, mediaId: mg, trackId: bottom, start: 0 })).createdId;
    if (half) await cc.call("clip_transform", { path: folder, clipId: cg, scale: 1, ...(fr.land ? { offsetX: 0.25 } : { offsetY: 0.25 }) });
    const cv = (await cc.call("clip_add", { path: folder, mediaId: mv, trackId: above, start: 0 })).createdId;

    // the speaker, as the layout places them
    let place = null, mask = null;
    // Concat keeps one crop for the whole clip: aimed at the face of the longest stretch
    const faceCrop = async (c, at = 0.42) => {
      const tr = (await faceTrack(p, dir, p.videoPath, total, update)).filter((x) => x.face).sort((a, b) => b.t1 - b.t0 - (a.t1 - a.t0));
      return tr.length ? { ...c, ...onFace(c, info.width, info.height, tr[0].face, at) } : c;
    };
    const boxOf = (pip) => pipBox(pip, fr);
    if (layout === "graphics") {
      await cc.call("clip_update", { path: folder, clipId: cv, patch: { opacity: 0 } }); // heard, not seen
    } else if (layout === "inset") {
      place = placeIn(await faceCrop(speakerCrop(info.width, info.height, 1, 0.05)), info.width, info.height, fr.speaker, FW, FH);
    } else if (layout === "split") {
      place = placeIn(await faceCrop(speakerCrop(info.width, info.height, fr.speaker.w / fr.speaker.h, 0.12)), info.width, info.height, fr.speaker, FW, FH);
    } else if (layout === "cutout") {
      const cut = tidyCut(g.cut), box = boxOf(cut);
      const c0 = pipCrop(info.width, info.height, box.w / box.h, cut.zoom, cut.focusX, cut.focusY);
      place = placeIn(cut.follow ? await faceCrop(c0, 0.2) : c0, info.width, info.height, box, FW, FH); // the cut-out: the head near the top, the body below
      await cc.call("edit_apply", { path: folder, command: { op: "setClipCutout", clipId: cv, cutout: { mode: "auto", subject: "person", feather: 0.01, strokes: [] } } });
    } else {
      const pip = tidyPip(g.pip), box = boxOf(pip);
      const c0 = pipCrop(info.width, info.height, box.w / box.h, pip.zoom, pip.focusX, pip.focusY);
      place = placeIn(pip.follow ? await faceCrop(c0) : c0, info.width, info.height, box, FW, FH);
      if (pip.shape === "circle") mask = { shape: "circle", roundness: 0 };
      else if (pip.shape !== "square") mask = { shape: "rectangle", roundness: 0.24 };
    }
    if (place) {
      await cc.call("clip_update", { path: folder, clipId: cv, patch: { crop: place.crop } });
      await cc.call("clip_transform", { path: folder, clipId: cv, scale: place.scale, offsetX: place.offsetX, offsetY: place.offsetY });
    }
    if (mask) {
      await cc.call("clip_masks", { path: folder, clipId: cv, masks: [{ source: { kind: "shape", shape: mask.shape, width: 1, height: 1, roundness: mask.roundness }, mode: "add" }] }).catch((e) => update({ log: `Shape not set in Concat: ${e.message}` }));
    }
    if (g.fx?.voice) {
      // noise reduction, a clearer voice and even loudness: Concat renders these anywhere. Its AI
      // voice isolation is set too: the Concat window works it out when the project is opened there.
      await cc.call("clip_update", { path: folder, clipId: cv, patch: { filters: [{ id: "concat.denoise", params: { strength: 70 } }, { id: "concat.enhance-voice", params: { amount: 60 } }, { id: "concat.loudness", params: { target: -16 } }] } });
      await cc.call("edit_apply", { path: folder, command: { op: "setClipVoice", clipId: cv, voice: { kind: "speech", voice: 1, background: 0.05 } } }).catch(() => {});
    }

    // 3. captions, editable in Concat
    const caps = (p.graphicSource?.kind === "short" ? [] : captionChunks(p.srtText)).filter(([a, b]) => b > a).map(([start, end, text]) => ({ start, end, text }));
    if (caps.length) await cc.call("captions_add", { path: folder, captions: caps, offsetY: half ? 0.47 : 0.4 });
    await cc.call("project_close", { path: folder, save: true });
  } finally {
    cc.close();
  }
  return { id, layout, folder, gfx, land: fr.land };
}

function checkFresh(p, g, dir) {
  const src = sourceInfo(p, g, dir);
  const what = { clips: "the Short's clips", whole: "the whole talk", short: "the made Short" }[src.kind];
  if (staleScenes(g, src)) throw new Error(`The scenes were planned for another video. Plan the scenes again for ${what}.`);
}
export async function exportToConcat(p, dir, update) {
  const g = loadGraphic(dir);
  if (!g.scenes?.length) throw new Error("Plan the scenes first.");
  checkFresh(p, g, dir);
  p = await withSource(p, dir, update);
  const { id, layout, folder } = await buildConcatProject(p, dir, g, update);
  const fresh = loadGraphic(dir);
  fresh.concat = [{ id, layout, folder, createdAt: new Date().toISOString() }, ...(fresh.concat || [])];
  saveGraphic(dir, fresh);
  openInConcat(folder);
  update({ step: "Opened in Concat", progress: 1 });
  return graphicView(p, dir);
}

// The video made by Concat (for what only Concat can do: the cut-out, voice cleanup): the same
// project is built, then Concat renders it; the project folder is removed afterwards.
async function renderWithConcat(p, dir, g, { preview }, update) {
  const m = concatModels();
  if (g.layout === "cutout" && !m.cutout) update({ log: "Concat's cut-out model isn't downloaded (Concat › Settings): the speaker keeps their background." });
  const { id, layout, folder, gfx, land } = await buildConcatProject(p, dir, g, update, { tag: preview ? "Preview" : "Render", from: 0.02, to: 0.55 });
  const out = path.join(gdir(dir), `${preview ? "preview" : "graphic"}-${layout}${land ? "-169" : ""}-${id}.mp4`);
  onStop(() => fs.rmSync(out, { force: true }));
  update({ step: `Concat is making the ${preview ? "preview" : "video"}${layout === "cutout" ? " (cutting the speaker out)" : ""}${g.fx?.voice ? " (cleaning the voice)" : ""}…`, progress: 0.56 });
  const cc = await concatSession();
  try {
    await cc.call("project_open", { path: folder });
    const job = await cc.call("export_start", { path: folder, output: out, ...(preview ? { width: land ? 960 : 540, height: land ? 540 : 960, crf: 28, preset: "ultrafast" } : { crf: 18, preset: "medium" }) });
    const jid = job.job || job.id;
    // Concat gets 10 minutes with no progress at all before we give up (it used to wait forever)
    const STALL_MS = 10 * 60 * 1000;
    let best = -1;
    let movedAt = Date.now();
    for (;;) {
      const st = await cc.call("export_wait", { job: jid, timeoutSeconds: 20 });
      const prog = Number(st.progress ?? st.fraction ?? 0);
      if (Number.isFinite(prog)) update({ progress: 0.56 + 0.42 * Math.min(1, prog > 1 ? prog / 100 : prog), quiet: true });
      if (Number.isFinite(prog) && prog > best) (best = prog), (movedAt = Date.now());
      if (st.state !== "done" && Date.now() - movedAt > STALL_MS) {
        await cc.call("export_cancel", { job: jid }).catch(() => {});
        throw new Error("Concat's export made no progress for 10 minutes: stopped. Open Concat to see what it is doing.");
      }
      if (st.state === "done") break;
      if (st.state === "failed" || st.state === "cancelled") throw new Error(`Concat's export ${st.state}: ${st.error || st.message || ""}`);
    }
    await cc.call("project_close", { path: folder });
  } finally {
    cc.close();
  }
  fs.rmSync(folder, { recursive: true, force: true });
  fs.rmSync(gfx, { force: true });
  await addBookends(out, p, dir, g, preview, update);
  // the finished video at the Short's loudness (YouTube plays at about -14 LUFS)
  if (!preview && p.short?.look?.loudness !== 0) await normalizeFile(out, { target: numIn(p.short?.look?.loudness, -14, -24, -9) }).catch((e) => update({ log: `Loudness not changed: ${e.message}` }));
  const fresh = loadGraphic(dir);
  const aspect = land ? "16:9" : "9:16";
  const r = { id, layout, aspect, preview, file: path.basename(out), createdAt: new Date().toISOString(), from: sourceLabel(p), concat: true, voice: !!g.fx?.voice };
  const same = (x) => x.preview && x.layout === layout && (x.aspect || "9:16") === aspect;
  if (preview) for (const old of (fresh.renders || []).filter(same)) fs.rmSync(path.join(gdir(dir), old.file), { force: true });
  fresh.renders = [r, ...(fresh.renders || []).filter((x) => !(preview && same(x)))];
  fresh.layout = layout;
  saveGraphic(dir, fresh);
  update({ step: preview ? "Preview ready" : "Video ready", progress: 1 });
  return { ...graphicView(p, dir), render: r };
}

// Opens a Concat project folder in the Concat window.
export function openInConcat(folder) {
  const bin = concatBin();
  if (!bin) throw new Error("Concat isn't installed.");
  if (!fs.existsSync(folder)) throw new Error("That Concat project is gone.");
  spawn(bin, ["--project", folder], { detached: true, stdio: "ignore" }).unref();
  return { ok: true };
}

// Ask AI's Graphic video: from a Short made here, in one go. The Graphic video tab is set to that
// Short, its scenes are planned by the AI, then the final video is made in the layout asked for.
// What it leaves is the tab's own state, so the result can be opened and changed there.
// stage: "plan" stops once the scenes are planned (Ask AI shows them), "render" makes the video from
// the scenes planned (with the layout and what's on screen as set now), "all" does both.
export async function makeGraphic(p, dir, { shortId, layout = "split", pip, cut, show, bookends, brief = "", engine, stage = "all" } = {}, update) {
  const r = madeShorts(p, dir).find((x) => x.id === shortId);
  if (!r) throw new Error("That Short isn't in this project any more. Pick another one, or make it again.");
  if (!LAYOUTS[layout]) throw new Error("Pick a layout.");
  let shown = 0; // the bar only goes forward (the render's own steps start again from 0)
  const part = (a, b) => (u) => update(u && typeof u.progress === "number" ? { ...u, progress: (shown = Math.max(shown, a + (b - a) * u.progress)) } : u);
  const look = { layout, ...(pip && typeof pip === "object" ? { pip } : {}), ...(cut && typeof cut === "object" ? { cut } : {}),
    ...(show && typeof show === "object" ? { show: { straps: show.straps !== false, speakers: show.speakers === true } } : {}),
    ...(bookends && typeof bookends === "object" ? { bookends: { opener: bookends.opener !== false, closer: bookends.closer !== false } } : {}) };
  brief = String(brief || "").trim().slice(0, 1500);
  const [from, to] = stage === "plan" ? [0.02, 1] : stage === "render" ? [0, 0] : [0.02, 0.35];
  if (stage !== "render") {
    setGraphic(p, dir, { source: "short", shortId: r.id, aspect: r.aspect === "16:9" ? "16:9" : "9:16", ...look });
    if (brief) update({ log: `Your direction for the scenes: ${brief}` });
    update({ step: "Planning the scenes from the Short…", progress: from, log: `Graphic video from the Short "${r.title || "Short"}" (${r.aspect || "9:16"}), ${LAYOUTS[layout].toLowerCase()}` });
    await planScenes(p, dir, { engine, brief }, part(from, to));
    update({ log: `${loadGraphic(dir).scenes?.length || 0} scenes planned`, progress: to });
    if (stage === "plan") return { ...graphicView(p, dir), planned: true };
  } else {
    // the scenes planned for this Short must still be the tab's (not replaced in the meantime)
    const g = loadGraphic(dir);
    if (g.source !== "short" || g.shortId !== r.id || !g.scenes?.length) throw new Error("The scenes planned for this Short were changed in the Graphic video tab. Plan them again here.");
    setGraphic(p, dir, look);
  }
  const out = await renderGraphic(p, dir, { layout }, part(to, 1));
  // its card in Graphic Shorts: the Short's title, the length, and how it was made
  const made = out.render;
  if (made) {
    const info = await probe(path.join(gdir(dir), made.file)).catch(() => ({}));
    const fresh = loadGraphic(dir);
    const tag = { title: r.title || "Graphic video", duration: info.duration || null, made: { kind: "graphic", layout, short: r.id, brief, by: engine === "grok-cli" ? "grok" : "claude" } };
    fresh.renders = (fresh.renders || []).map((x) => (x.id === made.id ? { ...x, ...tag } : x));
    saveGraphic(dir, fresh);
    return { ...graphicView(p, dir), render: { ...made, ...tag } };
  }
  return out;
}
