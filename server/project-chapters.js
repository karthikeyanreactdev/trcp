// A project's chapters: the session split into parts (by topic, speaker, question…), as Ask AI
// proposes them and the user saves them. Kept on the project as chapters [{ id, start, end,
// title, about }] (start/end in seconds, end = the next chapter's start) and chaptersMade
// ({ style, by, at }). They show in the project's transcript area and on the player's seek bar,
// and Ask AI can make a Short of one.
import crypto from "node:crypto";

export const CHAPTER_STYLES = ["topics", "speakers", "questions", "story", "custom"];
const MIN_LEN = 10; // a chapter is at least this long (seconds), as YouTube asks
const MAX = 40;

// "12:31", "1:02:03" or a number of seconds
export function secondsOf(t) {
  if (typeof t === "number") return t;
  const s = String(t ?? "").trim().replace(/^\[|\]$/g, "");
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})(?:\.\d+)?$/.exec(s);
  return m ? +(m[1] || 0) * 3600 + +m[2] * 60 + +m[3] : NaN;
}

export function tidyChapters(list, duration) {
  const len = Number(duration) || Infinity;
  const rows = (Array.isArray(list) ? list : [])
    .map((c) => ({ start: secondsOf(c?.start), title: String(c?.title || "").replace(/\s+/g, " ").trim().slice(0, 100), about: String(c?.about || "").replace(/\s+/g, " ").trim().slice(0, 300) }))
    .filter((c) => Number.isFinite(c.start) && c.start >= 0 && c.start < len && c.title)
    .sort((a, b) => a.start - b.start);
  // too close to the one before: merged into it
  const out = [];
  for (const c of rows) {
    if (out.length && c.start - out[out.length - 1].start < MIN_LEN) continue;
    out.push(c);
  }
  if (out.length) out[0].start = 0; // the first chapter starts the video
  return out.slice(0, MAX).map((c, i, all) => ({
    id: crypto.createHash("sha1").update(`${c.start}|${c.title}`).digest("hex").slice(0, 8),
    start: Math.round(c.start),
    end: Math.round(i + 1 < all.length ? all[i + 1].start : Number.isFinite(len) ? len : c.start + 60),
    title: c.title,
    about: c.about,
  }));
}

// PUT body: { chapters: [{ start, title, about }], style?, by? } (an empty list removes them)
export function saveChapters(store, id, body) {
  return store.replace(id, (p) => {
    const chapters = tidyChapters(body?.chapters, p.duration);
    if (Array.isArray(body?.chapters) && body.chapters.length && !chapters.length) throw Object.assign(new Error("None of these chapters has a time and a title."), { status: 400 });
    return {
      ...p,
      chapters: chapters.length ? chapters : null,
      chaptersMade: chapters.length ? { style: CHAPTER_STYLES.includes(body?.style) ? body.style : "custom", by: String(body?.by || "").slice(0, 20), at: new Date().toISOString() } : null,
    };
  });
}
