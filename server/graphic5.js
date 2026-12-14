// ---------- Shorts v5 · Graphic video ----------
// A talk turned into animated scenes: the AI reads the transcript and plans scenes from a fixed
// set of templates (hero, cards, merge, orbit, checklist, counter, speed, features), each timed
// to when the words are said; scripts/graphic5.py draws them; ffmpeg lays them out with the
// speaker: graphics only (the speaker's voice), a corner inset, or a split screen.
// Everything is kept in the project's own folder, in graphic/ (graphic.json + the renders).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { probe, run } from "./ffmpeg.js";
import { track, onStop } from "./jobctx.js";
import { parseSrt } from "./srt.js";
import { askAI } from "./shorts5.js";
import { rosterLine, dateline, toRoster, saveHeadshot } from "./events5.js";
import { concatSession, concatBin } from "./concat5.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PY = path.join(ROOT, "tts-env", "bin", "python");
// the templates the AI picks from; "session" (the event intro: the session's title, date, stage and
// people with their headshots) is added from the event data, not by the AI
const AI_TYPES = ["hero", "cards", "merge", "orbit", "checklist", "counter", "speed", "features"];
export const SCENE_TYPES = ["session", ...AI_TYPES];
export const LAYOUTS = { graphics: "Graphics only", inset: "Corner inset", split: "Split screen", custom: "Your own", cutout: "Speaker cut-out" };
// layouts and options only Concat can make (its AI cuts the speaker out / cleans the voice)
const needsConcat = (g) => g.layout === "cutout" || !!g.fx?.voice;

// "Speaker cut-out": the speaker without their background, standing in front of the scenes.
// Same placement knobs as "Your own" (no shape: the person's outline is the shape).
export const CUT_DEFAULT = { x: 1, y: 1, size: 0.62, shape: "tall", zoom: 1.15, focusX: 0.5, focusY: 0.1, border: false };
const tidyCut = (raw) => ({ ...tidyPip({ ...CUT_DEFAULT, ...(raw || {}) }), shape: "tall", border: false });

// "Your own" layout: the speaker's video placed inside the graphics where you want it.
// x, y: where in the free space (0 = left/top, 1 = right/bottom); size: share of the width;
// shape: rounded | circle | square | wide (16:9) | tall (3:4); zoom 1-3 into the video, aimed at
// focusX / focusY (0-1); border: a white edge.
export const PIP_SHAPES = { rounded: 1, circle: 1, square: 1, wide: 16 / 9, tall: 3 / 4 };
export const PIP_DEFAULT = { x: 0.92, y: 0.04, size: 0.32, shape: "rounded", zoom: 1, focusX: 0.5, focusY: 0.15, border: true };
export function tidyPip(raw = {}) {
  const c = (v, a, b, d) => (Number.isFinite(Number(v)) ? Math.max(a, Math.min(b, Number(v))) : d);
  const d = PIP_DEFAULT;
  return {
    x: c(raw.x, 0, 1, d.x), y: c(raw.y, 0, 1, d.y), size: c(raw.size, 0.15, 1, d.size),
    shape: PIP_SHAPES[raw.shape] ? raw.shape : d.shape,
    zoom: c(raw.zoom, 1, 3, d.zoom), focusX: c(raw.focusX, 0, 1, d.focusX), focusY: c(raw.focusY, 0, 1, d.focusY),
    border: raw.border !== undefined ? !!raw.border : d.border,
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
  if (kind === "whole") return { kind, key: "whole", duration: p.duration, clips: shortClips(p).length };
  const key = `clips-${crypto.createHash("sha1").update(JSON.stringify(ranges)).digest("hex").slice(0, 10)}`;
  return { kind, key, ranges, duration: +ranges.reduce((a, r) => a + r.end - r.start, 0).toFixed(3), clips: shortClips(p).length };
}
const srtTime = (t) => {
  const ms = Math.max(0, Math.round(t * 1000));
  const z = (n, l = 2) => String(n).padStart(l, "0");
  return `${z(Math.floor(ms / 3600000))}:${z(Math.floor(ms / 60000) % 60)}:${z(Math.floor(ms / 1000) % 60)},${z(ms % 1000, 3)}`;
};
// The project as seen from the chosen source: videoPath, srtText and duration of the clips video.
export async function withSource(p, dir, update = () => {}) {
  const src = sourceInfo(p, loadGraphic(dir), dir);
  if (src.kind === "whole") return { ...p, graphicSource: src };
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
    return { ...p, videoPath: out, srtText, duration, graphicSource: { ...src, duration, speakers: tl.speakers } };
  }
  if (!fs.existsSync(p.videoPath)) throw new Error("The project's video file is missing.");
  const out = path.join(gdir(dir), `source-${src.key}.mp4`);
  if (!fs.existsSync(out)) {
    update({ step: `Cutting the Short's ${src.clips} clips from the talk`, log: `Graphic video uses the Short's ${src.clips} clips (${src.duration.toFixed(1)} s), not the whole talk.` });
    fs.mkdirSync(gdir(dir), { recursive: true });
    for (const f of fs.readdirSync(gdir(dir))) if (/^source-clips-.*\.mp4$/.test(f)) fs.rmSync(path.join(gdir(dir), f), { force: true });
    const info = await probe(p.videoPath);
    const hasAudio = info.hasAudio !== false;
    const ins = src.ranges.flatMap((r) => ["-ss", r.start.toFixed(3), "-t", (r.end - r.start).toFixed(3), "-i", p.videoPath]);
    const n = src.ranges.length;
    const norm = src.ranges.map((_, i) => `[${i}:v]setpts=PTS-STARTPTS,fps=30,format=yuv420p[v${i}];` + (hasAudio ? `[${i}:a]aresample=48000,asetpts=PTS-STARTPTS[a${i}];` : "")).join("");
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
  for (const x of shortClips(p).filter((x) => !off.has(x.id))) {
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
  const list = (g.scenes || []).filter((x) => !(x.type === "session" && b.opener && !show.speakers));
  if (list.length && list.length < (g.scenes || []).length) list[0] = { ...list[0], start: 0 };
  return list;
}
const wantsIntro = (g) => !(tidyBookends(g.bookends).opener && !tidyShow(g.show).speakers);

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
  return { ...g, pip: tidyPip(g.pip), cut: tidyCut(g.cut), fx: { voice: !!g.fx?.voice }, needsConcat: needsConcat(g), concatModels: concatModels(), event, concatInstalled: !!concatBin(), concat: (g.concat || []).filter((c) => fs.existsSync(c.folder)), renders: (g.renders || []).filter((r) => fs.existsSync(path.join(gdir(dir), r.file))), base: `/shorts5-files/${p.id}/graphic/`,
    source: { kind: src.kind, choice: ["whole", "short"].includes(g.source) ? g.source : "clips", clips: src.clips, duration: src.duration,
      items: shortClips(p).map((x, i) => ({ id: x.id, n: i + 1, start: Number(x.start), end: Number(x.end), length: +(x.parts?.length >= 2 ? x.parts.reduce((a, q) => a + q.end - q.start, 0) : x.end - x.start).toFixed(1), speaker: String(x.speaker || "").split(",")[0], note: x.note || x.text || "", on: !(g.clipsOff || []).includes(x.id) })),
      shorts: madeShorts(p, dir).map((r) => ({ id: r.id, title: r.title || "Short", duration: r.duration, aspect: r.aspect, createdAt: r.createdAt })), shortId: pickedShort(p, dir, g)?.id || "",
      url: src.kind === "short" ? `/shorts5-files/${p.id}/${src.short.file}` : src.kind === "clips" && fs.existsSync(path.join(gdir(dir), srcFile)) ? `/shorts5-files/${p.id}/graphic/${srcFile}` : "" },
    show: tidyShow(g.show), bookends: tidyBookends(g.bookends), bookendText: bookendView(p, dir, g), stale: staleScenes(g, src) };
}
export function setGraphic(p, dir, { scenes, layout, pip, cut, fx, source, shortId, bookends, clipsOff, show }) {
  const g = loadGraphic(dir);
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
      items: (Array.isArray(s.items) ? s.items : []).slice(0, 6).map((it) => (typeof it === "string" ? { text: str(it, 40) } : { text: str(it.text, 50), sub: str(it.sub, 50), ok: it.ok !== false, at: it.at == null || it.at === "" ? null : num(it.at), ...(it.photo ? { photo: str(it.photo, 120) } : {}) })).filter((it) => it.text),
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
    }))
    .sort((a, b) => a.start - b.start);
  list = list.filter((s, i) => i === 0 || s.start - list[i - 1].start >= 2.5);
  if (list.length) list[0].start = 0;
  list.forEach((s, i) => (s.end = i < list.length - 1 ? list[i + 1].start : T));
  return list;
}

// What the renderer gets: only the fields a template uses, times inside the scene.
// What is shown: the speakers card (the intro's photos and names; off unless switched on) and
// the name straps (on unless switched off).
export function tidyShow(v = {}) {
  return { speakers: v.speakers === true, straps: v.straps !== false };
}
function forRenderer(s, dir, photos, show = tidyShow()) {
  const inside = (t) => (t == null ? undefined : Math.max(s.start + 0.3, Math.min(s.end - 0.8, t)));
  const items = s.items.map((it) => ({ text: it.text, title: it.text, sub: it.sub, note: it.sub, done: it.sub ? undefined : "Done", ok: it.ok, at: inside(it.at) }));
  const o = { type: s.type, start: s.start, end: s.end, kicker: s.kicker, title: s.title, sub: s.sub, items, count: s.count, result: s.result, center: s.center, value: s.value, prefix: s.prefix, suffix: s.suffix, label: s.label, highlight: s.highlight, footer: s.footer };
  if (s.type === "features") o.items = s.items.map((it) => ({ title: it.text, sub: it.sub, done: "Done", at: inside(it.at) }));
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
const planSchema = { type: "object", properties: { scenes: { type: "array", items: sceneSchema } }, required: ["scenes"], additionalProperties: false };

function parseJson(text) {
  if (text && typeof text === "object") return text;
  const body = String(text || "").replace(/```(?:json)?/g, "");
  const a = body.indexOf("{");
  const b = body.lastIndexOf("}");
  if (a === -1 || b <= a) throw new Error("The AI's reply had no scenes in it. Try again.");
  return JSON.parse(body.slice(a, b + 1).replace(/,\s*([}\]])/g, "$1"));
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
  p = await withSource(p, dir, update);
  const cues = parseSrt(p.srtText || "");
  if (cues.length < 2) throw new Error("This project has no transcript yet. Add or make one in Source first.");
  const spk = p.graphicSource?.speakers || [];
  const who = (c) => speakerAt(spk, (c.start + c.end) / 2).split(",")[0];
  const lines = cues.map((c) => `[${c.start.toFixed(1)}-${c.end.toFixed(1)}]${who(c) ? ` ${who(c)}:` : ""} ${c.text}`).join("\n");
  const total = num(p.duration, cues[cues.length - 1].end);
  const want = Math.max(3, Math.min(10, Math.round(total / 8)));
  const prompt = `You turn a spoken talk into an animated explainer video. The talk is ${total.toFixed(1)} seconds long. Below is its transcript with times in seconds (speech-to-text: fix obvious mishearings, e.g. "pot rod" that should be "spot fraud").

Plan about ${want} scenes that together cover the whole talk, in order. Each scene shows the key point being said at that moment, as short on-screen text (never full sentences from the transcript). Set "type" to the template that fits the point (one of: ${AI_TYPES.join(", ")}):
- hero: an opening idea or big statement. kicker (2-4 words), title (3-6 words), sub (a short line).
- cards: a list of 2-4 things (benefits, new things, steps). title, items[].text (2-5 words each).
- merge: many versions or pieces becoming one. title, count (2-7), result (the one thing, 2-5 words), sub.
- orbit: one thing with others around it. title, center (one word), items[].text (4-6 single words).
- checklist: what something does / doesn't do, pros and cons. title, items[].text with ok true/false, items[].sub a 1-3 word note.
- counter: a number that is said (a percentage, money, a count). title, value (the number), prefix ("$" or ""), suffix ("%", "x", "M" or ""), label (2-4 words under the number), highlight (a short takeaway).
- speed: speed, real time, moving fast. title, sub.
- features: two concrete capabilities and what they rest on. items (exactly 2): text (2-4 words) and sub (a short line); footer (what it's all built on, 2-5 words).

Rules:
- "start": when the scene begins (seconds). The first scene starts at 0. A scene lasts until the next one starts; make each 4-14 seconds.
- "at": the time the scene's main moment is said (a counter's number, a merge's coming together, a features footer). Each item's "at": when that item is said. Use times from the transcript.
- Keep in sync with the voice: start each scene exactly at the start time of a transcript line (the line where its point begins), never in the middle of a line.${spk.some((x) => x.speaker) ? `
- Each line says who is speaking ("Name:"). When the speaker changes, start a new scene there; "speaker" is the person speaking during the scene.` : ""}
- Write the on-screen text in the language the speaker uses. Every kicker is 2-4 words, every title at most 7 words.
- Fields a template doesn't use: "" for text, 0 for numbers, [] for items, true for ok.

${eventBrief(p)}Transcript:
${lines}

Answer with JSON only: {"scenes": [{"type": "hero", "start": 0, "kicker": "...", "title": "...", "sub": "...", "items": [], "count": 0, "result": "", "center": "", "value": 0, "prefix": "", "suffix": "", "label": "", "highlight": "", "footer": "", "at": 0, "speaker": ""}, ...]}`;
  update({ step: "The AI is planning the scenes…", progress: 0.1 });
  const reply = await askAI(ai, prompt, planSchema, (log) => update({ log }));
  const people = p.agenda?.session?.people || [];
  // each scene starts on the line it begins in (in sync with the voice), and its name strap is
  // whoever really speaks there when that is known
  const snap = (t) => {
    const c = cues.find((q) => t >= q.start - 0.05 && t < q.end) || cues.reduce((b, q) => (Math.abs(q.start - t) < Math.abs(b.start - t) ? q : b), cues[0]);
    return Math.abs(c.start - t) <= 2 ? +c.start.toFixed(2) : t;
  };
  const planned = (parseJson(reply).scenes || []).map((x) => {
    const start = Number(x?.start) > 0 ? snap(Number(x.start)) : 0;
    const said = speakerAt(spk, start + 0.3);
    const name = said || x?.speaker || "";
    return { ...x, start, speaker: name ? toRoster(name, people) || name : "" };
  });
  // each item pops in when its words are said (not at the start of the line)
  for (const x of planned) {
    for (const it of Array.isArray(x.items) ? x.items : []) {
      const t = wordTime(cues, it.text, Number(it.at) || x.start);
      if (t != null && t >= x.start - 0.2) it.at = Math.max(x.start + 0.3, t);
    }
    if (x.type === "counter" && x.value) { const t = wordTime(cues, String(x.value), Number(x.at) || x.start); if (t != null && t >= x.start) x.at = t; }
  }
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
    const pr = track(spawn(PY, [path.join(ROOT, "scripts", "graphic5.py")], { stdio: ["pipe", "pipe", "pipe"] }));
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

// The speaker's picture for the top half of a split screen (1080x960) or the corner inset (square).
function speakerCrop(w, h, aspect, topShare) {
  if (w / h > aspect) {
    const cw = even(h * aspect);
    return { w: cw, h: even(h), x: even((w - cw) / 2), y: 0 };
  }
  const ch = even(w / aspect);
  return { w: even(w), h: ch, x: 0, y: even(Math.min(h * topShare, h - ch)) };
}

// The speaker crop for "Your own": the biggest box of that shape, zoomed in, aimed at the focus.
function pipCrop(w, h, aspect, zoom, fx, fy) {
  let bw = w, bh = w / aspect;
  if (bh > h) { bh = h; bw = h * aspect; }
  const cw = even(bw / zoom), ch = even(bh / zoom);
  return { w: cw, h: ch, x: even((w - cw) * fx), y: even((h - ch) * fy) };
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
  const out = path.join(gdir(dir), `${preview ? "preview" : "graphic"}-${layout}-${id}.mp4`);
  const tmp = path.join(gdir(dir), `tmp-${id}.mp4`);
  fs.mkdirSync(gdir(dir), { recursive: true });
  onStop(() => [out, tmp].forEach((f) => fs.rmSync(f, { force: true })));

  const photos = await speakerPhotos(p, dir, g.scenes);
  update({ step: `Drawing ${g.scenes.length} scenes${preview ? " (quick preview)" : ""}…`, progress: 0.02 });
  await runPython(
    {
      out: tmp, duration: total, fps, mode: layout === "split" ? "half" : layout === "inset" ? "inset" : "full",
      captions: p.graphicSource?.kind === "short" ? [] : captionChunks(p.srtText), logos: logosOf(p, dir), scenes: drawnScenes(g).map((s) => forRenderer(s, dir, photos, tidyShow(g.show))),
      crf: preview ? 28 : 18, preset: preview ? "ultrafast" : "medium",
    },
    update, 0.02, 0.85
  );

  update({ step: `Putting it together: ${LAYOUTS[layout].toLowerCase()}…`, progress: 0.87 });
  const audio = info.hasAudio ? ["-map", "1:a:0", "-c:a", "aac", "-b:a", "192k"] : [];
  const enc = ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", preview ? "28" : "18", "-preset", preview ? "ultrafast" : "medium", "-r", String(fps)];
  const scale = preview ? ",scale=540:-2" : "";
  let filter;
  const extra = [], cleanup = [];
  if (layout === "graphics") {
    filter = `[0:v]null${scale}[v]`;
  } else if (layout === "inset") {
    const c = speakerCrop(info.width, info.height, 1, 0.05);
    filter = `[1:v]crop=${c.w}:${c.h}:${c.x}:${c.y},scale=248:248,pad=256:256:4:4:white[s];[0:v][s]overlay=W-w-32:24:shortest=1${scale}[v]`;
  } else if (layout === "custom") {
    const pip = tidyPip(g.pip);
    const pw = even(1080 * pip.size), ph = even(pw / PIP_SHAPES[pip.shape]);
    const X = Math.round((1080 - pw) * pip.x), Y = Math.round((1920 - ph) * pip.y);
    const c = pipCrop(info.width, info.height, pw / ph, pip.zoom, pip.focusX, pip.focusY);
    const b = pip.border ? 6 : 0;
    const mask = path.join(gdir(dir), `tmp-${id}-mask.png`), edge = path.join(gdir(dir), `tmp-${id}-edge.png`);
    onStop(() => [mask, edge].forEach((f) => fs.rmSync(f, { force: true })));
    await pipMasks(pip.shape, pw, ph, b, mask, edge);
    extra.push("-loop", "1", "-i", mask, "-loop", "1", "-i", edge);
    cleanup.push(mask, edge);
    filter =
      `[1:v]crop=${c.w}:${c.h}:${c.x}:${c.y},scale=${pw}:${ph},setsar=1,format=rgba[sp];[2:v]format=gray[m];[sp][m]alphamerge[s];` +
      (b ? `[0:v][3:v]overlay=${X - b}:${Y - b}:shortest=1[b0];[b0][s]` : `[0:v][s]`) +
      `overlay=${X}:${Y}:shortest=1,format=yuv420p${scale}[v]`;
  } else {
    const c = speakerCrop(info.width, info.height, 1080 / 960, 0.12);
    filter = `[1:v]crop=${c.w}:${c.h}:${c.x}:${c.y},scale=1080:960,setsar=1[s];[s][0:v]vstack=inputs=2:shortest=1${scale}[v]`;
  }
  await run("ffmpeg", ["-y", "-v", "error", "-i", tmp, "-i", p.videoPath, ...extra, "-filter_complex", filter, "-map", "[v]", ...audio, ...enc, "-shortest", "-movflags", "+faststart", out]);
  [tmp, ...cleanup].forEach((f) => fs.rmSync(f, { force: true }));
  await addBookends(out, p, dir, g, preview, update);

  const fresh = loadGraphic(dir);
  const r = { id, layout, preview, file: path.basename(out), createdAt: new Date().toISOString(), from: sourceLabel(p) };
  // one preview per layout is kept (the newest); final renders are all kept
  if (preview) for (const old of (fresh.renders || []).filter((x) => x.preview && x.layout === layout)) fs.rmSync(path.join(gdir(dir), old.file), { force: true });
  fresh.renders = [r, ...(fresh.renders || []).filter((x) => !(preview && x.preview && x.layout === layout))];
  fresh.layout = layout;
  saveGraphic(dir, fresh);
  update({ step: preview ? "Preview ready" : "Video ready", progress: 1 });
  return { ...graphicView(p, dir), render: r };
}

// ---------- Open in Concat ----------
// The Graphic video as an editable Concat project, in <project>/concat/<name>: the scenes as one
// clip (drawn without captions), the speaker's video on the lane above it, placed as the layout
// puts it (and carrying the sound), and the captions as Concat captions you can edit or restyle.
const FW = 1080, FH = 1920;

// clip_transform/crop values that put source rect c (of a w x h video) into box (x, y, bw, bh)
function placeIn(c, w, h, box) {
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
  await runPython({ out: gfx, duration: total, fps: 30, mode: half ? "half" : layout === "inset" ? "inset" : "full", captions: [], logos: logosOf(p, dir), scenes: drawnScenes(g).map((s) => forRenderer(s, dir, photos, tidyShow(g.show))), crf: 16, preset: "medium" }, update, from, from + (to - from) * 0.85);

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
    if (half) await cc.call("clip_transform", { path: folder, clipId: cg, scale: 1, offsetY: 0.25 });
    const cv = (await cc.call("clip_add", { path: folder, mediaId: mv, trackId: above, start: 0 })).createdId;

    // the speaker, as the layout places them
    let place = null, mask = null;
    const boxOf = (pip) => {
      const pw = even(FW * pip.size), ph = even(pw / PIP_SHAPES[pip.shape]);
      return { x: Math.round((FW - pw) * pip.x), y: Math.round((FH - ph) * pip.y), w: pw, h: ph };
    };
    if (layout === "graphics") {
      await cc.call("clip_update", { path: folder, clipId: cv, patch: { opacity: 0 } }); // heard, not seen
    } else if (layout === "inset") {
      place = placeIn(speakerCrop(info.width, info.height, 1, 0.05), info.width, info.height, { x: FW - 248 - 36, y: 28, w: 248, h: 248 });
    } else if (layout === "split") {
      place = placeIn(speakerCrop(info.width, info.height, FW / 960, 0.12), info.width, info.height, { x: 0, y: 0, w: FW, h: 960 });
    } else if (layout === "cutout") {
      const cut = tidyCut(g.cut), box = boxOf(cut);
      place = placeIn(pipCrop(info.width, info.height, box.w / box.h, cut.zoom, cut.focusX, cut.focusY), info.width, info.height, box);
      await cc.call("edit_apply", { path: folder, command: { op: "setClipCutout", clipId: cv, cutout: { mode: "auto", subject: "person", feather: 0.01, strokes: [] } } });
    } else {
      const pip = tidyPip(g.pip), box = boxOf(pip);
      place = placeIn(pipCrop(info.width, info.height, box.w / box.h, pip.zoom, pip.focusX, pip.focusY), info.width, info.height, box);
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
  return { id, layout, folder, gfx };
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
  const { id, layout, folder, gfx } = await buildConcatProject(p, dir, g, update, { tag: preview ? "Preview" : "Render", from: 0.02, to: 0.55 });
  const out = path.join(gdir(dir), `${preview ? "preview" : "graphic"}-${layout}-${id}.mp4`);
  onStop(() => fs.rmSync(out, { force: true }));
  update({ step: `Concat is making the ${preview ? "preview" : "video"}${layout === "cutout" ? " (cutting the speaker out)" : ""}${g.fx?.voice ? " (cleaning the voice)" : ""}…`, progress: 0.56 });
  const cc = await concatSession();
  try {
    await cc.call("project_open", { path: folder });
    const job = await cc.call("export_start", { path: folder, output: out, ...(preview ? { width: 540, height: 960, crf: 28, preset: "ultrafast" } : { crf: 18, preset: "medium" }) });
    const jid = job.job || job.id;
    for (;;) {
      const st = await cc.call("export_wait", { job: jid, timeoutSeconds: 20 });
      const prog = Number(st.progress ?? st.fraction ?? 0);
      if (Number.isFinite(prog)) update({ progress: 0.56 + 0.42 * Math.min(1, prog > 1 ? prog / 100 : prog), quiet: true });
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
  const fresh = loadGraphic(dir);
  const r = { id, layout, preview, file: path.basename(out), createdAt: new Date().toISOString(), from: sourceLabel(p), concat: true, voice: !!g.fx?.voice };
  if (preview) for (const old of (fresh.renders || []).filter((x) => x.preview && x.layout === layout)) fs.rmSync(path.join(gdir(dir), old.file), { force: true });
  fresh.renders = [r, ...(fresh.renders || []).filter((x) => !(preview && x.preview && x.layout === layout))];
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
