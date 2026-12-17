// ---------- Signals v1: projects made from several videos ----------
//
// A project can hold more than one video (sessions of a forum, or files). The videos are never
// joined or re-encoded: they sit one after another on one timeline, and the project keeps the map
// of where each starts (p.sources[].offset / .duration). The edit (clips, Signals lines, topics)
// is in timeline times, as before. Every read of the video goes through the map: a time on the
// timeline → its video file and the time in that file (inputAt, partAt), each clip is cut from
// its own video at render, and the analyses (pauses, voices, faces, on-screen text) run per video
// and are cached per video. One transcript is kept for the timeline: each video's subtitles moved
// by where it starts.
//
// Adding a video appends it (nothing moves). Removing or reordering videos moves what is in the
// later videos to their new place; clips and lines from a removed video are dropped.
//
// Older projects have no p.sources: their one video is the source (sourcesOf), and videoRef(p)
// is just its path, so everything runs exactly as before.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { probe } from "./ffmpeg.js";
import { parseSrt } from "./srt.js";

const uid = () => crypto.randomBytes(4).toString("hex");
const round = (t) => Math.round(t * 1000) / 1000;
export const MAX_SOURCES = 12;

const srtTime = (t) => {
  const ms = Math.max(0, Math.round(t * 1000));
  const z = (n, l = 2) => String(n).padStart(l, "0");
  return `${z(Math.floor(ms / 3600000))}:${z(Math.floor(ms / 60000) % 60)}:${z(Math.floor(ms / 1000) % 60)},${z(ms % 1000, 3)}`;
};

// the project's videos, each with where it starts on the joined timeline
export function sourcesOf(p) {
  const list = Array.isArray(p.sources) && p.sources.length
    ? p.sources
    : [{ id: "main", title: p.title, path: p.videoPath, duration: p.duration, width: p.width, height: p.height, srtText: p.srtText, subtitlesName: p.subtitlesName, agenda: p.agenda ? { ...p.agenda, photos: undefined } : null, gftn: p.gftn || null }];
  return withOffsets(list);
}

export function withOffsets(list) {
  let at = 0;
  return list.map((s) => {
    const o = { ...s, offset: round(at) };
    at += Number(s.duration) || 0;
    return o;
  });
}

// what the page sees of a project's videos (no subtitle text)
export function sourcesView(p) {
  return sourcesOf(p).map(({ srtText, agenda, ...s }) => ({
    ...s,
    lines: srtText ? parseSrt(srtText).length : 0,
    session: agenda?.session ? { id: agenda.session.id, title: agenda.session.title, date: agenda.session.date, stage: agenda.session.stage, people: (agenda.session.people || []).length } : null,
    exists: !!s.path && fs.existsSync(s.path),
  }));
}

// the video a time on the joined timeline is in (the last one for its very end)
export function sourceAt(sources, t) {
  if (!sources.length || !Number.isFinite(Number(t))) return null;
  return sources.find((s) => t >= s.offset && t < s.offset + s.duration) || (t >= sources[sources.length - 1].offset ? sources[sources.length - 1] : sources[0]);
}

// the subtitle lines of a time range, for finding a line only in its own video
export function cuesWithin(cues, src) {
  if (!src) return cues;
  const a = src.offset, b = src.offset + src.duration;
  return cues.filter((c) => c.start >= a - 0.05 && c.start < b);
}

// For the AI: which video (session) each stretch of a joined transcript is from.
export function videosBrief(p) {
  const list = sourcesOf(p);
  if (list.length < 2) return "";
  const hms = (t) => [Math.floor(t / 3600), Math.floor(t / 60) % 60, Math.floor(t) % 60].map((n) => String(n).padStart(2, "0")).join(":");
  return `This transcript joins ${list.length} videos, one after another:\n${list.map((s, i) => `- Video ${i + 1}, ${hms(s.offset)} to ${hms(s.offset + s.duration)}: ${s.title}`).join("\n")}\nA segment must stay inside one video (never across the time where one video ends and the next starts). Picking moments from several videos is fine.\n`;
}

// One transcript for the joined video: every video's lines moved by where it starts.
export function joinedSrt(sources) {
  const cues = sources.flatMap((s) => (s.srtText ? parseSrt(s.srtText) : []).map((c) => ({ start: c.start + s.offset, end: Math.min(c.end, s.duration) + s.offset, text: c.text })).filter((c) => c.end > c.start));
  return cues.length ? cues.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}\n`).join("\n") : null;
}

// One "session" for the AI and the graphics: the videos' sessions together (their people once).
export function mergedAgenda(sources, photos = {}) {
  const ags = sources.map((s) => s.agenda).filter((a) => a?.session);
  if (!ags.length) return null;
  if (ags.length === 1) return { ...ags[0], photos };
  const seen = new Set();
  const people = ags.flatMap((a) => a.session.people || []).filter((x) => {
    const k = String(x.name || "").toLowerCase();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const s0 = ags[0].session;
  const uniq = (l) => [...new Set(l.filter(Boolean))];
  return {
    event: ags[0].event,
    how: "joined",
    session: {
      ...s0,
      id: `joined-${ags.map((a) => a.session.id).join("-")}`.slice(0, 120),
      title: ags.map((a) => a.session.title).join(" · ").slice(0, 300),
      stage: uniq(ags.map((a) => a.session.stage)).join(", "),
      hall: uniq(ags.map((a) => a.session.hall)).join(", "),
      topics: uniq(ags.flatMap((a) => a.session.topics || [])).slice(0, 20),
      hashtags: uniq(ags.flatMap((a) => a.session.hashtags || [])).slice(0, 40),
      people,
    },
    sessions: ags.map((a) => ({ id: a.session.id, title: a.session.title })),
    photos,
  };
}

// ---------- moving the edit when videos move ----------

// a function from an old time to its new one (null: its video was removed)
export function remapper(before, after) {
  const now = new Map(after.map((s) => [s.id, s]));
  const at = (t) => {
    const s = sourceAt(before, t);
    const n = s && now.get(s.id);
    return n ? { s, n, shift: n.offset - s.offset } : null;
  };
  return (a, b) => {
    const m = at(a);
    if (!m) return null;
    const end = Math.min(b, m.s.offset + m.s.duration); // never into the next video
    return { start: round(a + m.shift), end: round(end + m.shift) };
  };
}
const same = (before, after) => before.length <= after.length && before.every((s, i) => after[i]?.id === s.id && Math.abs(after[i].offset - s.offset) < 0.001);

function moveItem(x, map, keepWithout = false) {
  if (x.parts?.length >= 2) {
    const parts = x.parts.map((q) => map(q.start, q.end)).filter(Boolean);
    if (parts.length < 2) return parts.length ? { ...x, parts: [], ...parts[0] } : null;
    return { ...x, parts, start: parts[0].start, end: parts[parts.length - 1].end };
  }
  if (x.start === null || x.start === undefined || !Number.isFinite(Number(x.start))) return keepWithout ? x : null;
  const r = map(Number(x.start), Number(x.end));
  return r ? { ...x, ...r } : null;
}

// The edit after the videos changed: clips, lines and topics moved to their new times, those
// from a removed video dropped. Nothing changes when videos were only added at the end.
export function moveEdit(p, before, after) {
  if (same(before, after)) return { short: p.short, topics: p.topics, moved: false };
  const map = remapper(before, after);
  const kept = new Set(after.map((s) => s.id));
  const short = { ...(p.short || {}) };
  short.segments = (short.segments || []).map((x) => moveItem(x, map)).filter(Boolean);
  short.quotes = (short.quotes || [])
    .filter((q) => !q.source || kept.has(q.source))
    .map((q) => moveItem(q, map, true)) // lines found by their words have no times: kept
    .filter(Boolean);
  short.speakerCheck = null; // where people sit is checked again on the new times
  const topics = Array.isArray(p.topics) ? p.topics.map((t) => moveItem(t, map)).filter(Boolean) : p.topics;
  return { short, topics, moved: true };
}

// Clips stay inside one video: an end past its video's end is brought back to it.
export function keepInOwnVideo(short, sources) {
  if (!short || sources.length < 2) return short;
  const fit = (x) => {
    const s = sourceAt(sources, Number(x.start));
    if (!s) return x;
    const end = s.offset + s.duration;
    if (x.parts?.length >= 2) {
      const parts = x.parts.map((q) => ({ start: q.start, end: Math.min(q.end, end) })).filter((q) => q.start < end && q.end - q.start >= 0.5);
      return parts.length >= 2 ? { ...x, parts, end: parts[parts.length - 1].end } : { ...x, parts: [], start: parts[0]?.start ?? x.start, end: Math.max(Number(x.start) + 0.5, parts[0]?.end ?? end) };
    }
    return Number(x.end) > end + 0.01 ? { ...x, end: Math.max(Number(x.start) + 0.5, end) } : x;
  };
  return { ...short, segments: (short.segments || []).map(fit) };
}

// ---------- reading the videos ----------

// What the analyses and the render read: the path of the one video, or the map of the videos.
export function videoRef(p) {
  const l = sourcesOf(p);
  if (l.length < 2) return l[0]?.path || p.videoPath;
  return { multi: true, parts: l.map((s) => ({ id: s.id, path: s.path, offset: s.offset, duration: s.duration })) };
}
// the video a timeline time is in: { path, offset, duration } (one video: offset 0)
export function partAt(v, t) {
  if (typeof v === "string") return { path: v, offset: 0, duration: Infinity };
  return sourceAt(v.parts, Number(t) || 0);
}
// ffmpeg input arguments for [t, t + len) of the timeline, read from the video it is in (len cut
// at that video's end). No len: from t on.
export function inputAt(v, t, len = null) {
  const s = partAt(v, t);
  const local = Math.max(0, (Number(t) || 0) - s.offset);
  const l = len === null ? null : Math.max(0.05, Math.min(Number(len), s.duration - local));
  return ["-ss", local.toFixed(3), ...(l === null ? [] : ["-t", l.toFixed(3)]), "-i", s.path];
}
// the timeline stretch of the video a time is in (one video: 0 to its end)
export function boundsAt(v, t, total = Infinity) {
  const s = partAt(v, t);
  return [s.offset, Math.min(total, s.offset + s.duration)];
}
// every file the ref reads, for cache keys
export const refFiles = (v) => (typeof v === "string" ? [v] : v.parts.map((x) => x.path));
export const refExists = (v) => !!v && refFiles(v).every((f) => f && fs.existsSync(f));

// A question about clips of the video (who speaks, where the faces are): asked of each video for
// its own clips, in that video's times, and the answers put back in the clips' order. `ask(path,
// clips)` answers for one video; `items(answer)` is its list (one per clip), `whole(lists, answers)`
// rebuilds the answer from the lists put back in order. One video: asked as it is.
export async function perVideo(v, clips, ask, { items = (r) => r, whole = (list) => list } = {}) {
  if (typeof v === "string") return ask(v, clips);
  const groups = new Map();
  clips.forEach((c, i) => {
    const mid = Number(c.start) + Math.max(0, Number(c.len) || 0) / 2;
    const s = partAt(v, mid);
    const start = Math.max(0, Number(c.start) - s.offset);
    const len = Math.max(0.05, Math.min(Number(c.len) || 0, s.duration - start));
    if (!groups.has(s.id)) groups.set(s.id, { s, list: [] });
    groups.get(s.id).list.push({ i, c: { ...c, start, len } });
  });
  const out = new Array(clips.length).fill(null);
  const answers = [];
  for (const { s, list } of groups.values()) {
    const r = await ask(s.path, list.map((x) => x.c));
    answers.push(r);
    const got = r ? items(r) || [] : [];
    list.forEach((x, j) => (out[x.i] = got[j] ?? null));
  }
  return answers.every((r) => r === null || r === undefined) ? answers[0] ?? null : whole(out, answers);
}

// A video file → a source (probed).
export async function makeSource(file, { title, srtText = null, subtitlesName = null, agenda = null, gftn = null } = {}) {
  const f = file && path.resolve(String(file));
  if (!f || !fs.existsSync(f)) throw new Error("That video file isn't there.");
  const info = await probe(f);
  if (!info.duration) throw new Error(`${path.basename(f)} has no length: is it a video?`);
  const name = String(title || path.basename(f)).replace(/^\d{10,}_/, "").replace(/\.[^.]+$/, "").replace(/[._]+/g, " ").trim();
  return { id: uid(), title: name.slice(0, 200), path: f, duration: round(info.duration), width: info.width, height: info.height, hasAudio: info.hasAudio, srtText: srtText && parseSrt(srtText).length >= 2 ? srtText : null, subtitlesName: srtText ? subtitlesName : null, agenda: agenda ? { ...agenda, photos: undefined } : null, gftn };
}

// Puts a new list of videos into the project: the map of where each starts, the transcript and
// the people, and the edit moved. Nothing is re-encoded: it takes a moment. `quotes` are Signals lines to add (each with
// the id of its video in .source).
export async function setSources(store, id, next, { quotes = [], update = () => {} } = {}) {
  if (!next.length) throw new Error("A project needs at least one video.");
  if (next.length > MAX_SOURCES) throw new Error(`A project can join at most ${MAX_SOURCES} videos.`);
  const missing = next.find((s) => !fs.existsSync(s.path));
  if (missing) throw new Error(`The video of “${missing.title}” is missing (${missing.path}).`);
  const after = withOffsets(next.map(({ offset, ...s }) => s));
  const dir = store.dirOf(id);
  update({ step: "Updating the transcript and the clips" });
  return store.replace(id, (p) => {
    const before = sourcesOf(p);
    const { short, topics, moved } = moveEdit(p, before, after);
    const one = after.length === 1;
    const fresh = after.length !== before.length || moved;
    const old = sourcesOf(p).map((x) => x.id).join();
    p.sources = after;
    // the first video's file: what older code and the event-data match read; every read of the
    // video goes through videoRef(p)
    p.videoPath = after[0].path;
    p.duration = round(after.reduce((a, s) => a + s.duration, 0));
    p.width = after[0].width;
    p.height = after[0].height;
    // one video: its own subtitles as they were (the timing check stands); several: joined,
    // each already in step with its own video (the one-offset check doesn't fit a joined video)
    p.srtText = one ? after[0].srtText : joinedSrt(after);
    p.subtitlesName = one ? after[0].subtitlesName : `Joined subtitles (${after.filter((s) => s.srtText).length} of ${after.length} videos)`;
    if (fresh) p.syncCheck = one ? null : { joined: true, applied: 0, at: new Date().toISOString() };
    p.agenda = mergedAgenda(after, p.agenda?.photos || {});
    p.short = { ...short, quotes: [...(short.quotes || []), ...quotes].slice(0, 120).map((q) => (q.id ? q : { ...q, id: uid() })) };
    p.topics = topics;
    // frames are kept by time: those of the old timeline go
    if (old !== after.map((x) => x.id).join()) {
      const pv = path.join(dir, "previews");
      for (const f of fs.existsSync(pv) ? fs.readdirSync(pv) : []) if (/^frame-[\d.]+\.jpg$/.test(f)) fs.rmSync(path.join(pv, f), { force: true });
    }
    return p;
  });
}

// What a video's own subtitles become when the project's transcript is replaced by hand or by
// Whisper on the joined video: cut back into each video, so a later join keeps them.
export function splitSrt(srtText, sources) {
  const cues = srtText ? parseSrt(srtText) : [];
  return sources.map((s) => {
    const mine = cuesWithin(cues, s).map((c) => ({ start: c.start - s.offset, end: Math.min(c.end, s.offset + s.duration) - s.offset, text: c.text }));
    return mine.length >= 2 ? mine.map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}\n`).join("\n") : null;
  });
}
