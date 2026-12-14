// Checks a movie-recap script against the movie and its subtitles before it is voiced and cut:
// every time must come from the data, not from a guess. Fixes what it safely can (times clamped to
// the movie, a movie moment snapped onto whole subtitle lines) and reports the rest as notes.
//
// script: the normalised script (clip times in seconds; movieMoment {start "HH:MM:SS", seconds}).
// Returns { script, notes: [{ scene, level: "fix" | "warn", text }] }.
import { tsToSeconds, secondsToTs } from "./srt.js";

const MAX_CARDS = 8;

export function checkRecap(script, { movieDuration = 0, cues = [], kind = "movie" } = {}) {
  const D = movieDuration || 0;
  const notes = [];
  const note = (scene, level, text) => notes.push({ scene, level, text });
  const used = []; // footage already shown: [start, end, scene]
  let lastStart = -1;
  let cards = 0;
  const cardNames = new Set();
  const scenes = (script.scenes || []).map((s, i) => {
    const n = i + 1;
    // 1. clips inside the movie, long enough to see, not the credits, not shown twice
    const clips = [];
    for (const c of s.clips || []) {
      let { start, end } = c;
      if (!Number.isFinite(start) || !Number.isFinite(end)) {
        note(n, "fix", "a clip without a time was left out");
        continue;
      }
      if (D && (start >= D || end > D + 0.5)) {
        if (start >= D) {
          note(n, "fix", `a clip at ${secondsToTs(start)} is past the end of the movie (${secondsToTs(D)}): left out`);
          continue;
        }
        note(n, "fix", `a clip ran past the end of the movie: ends at ${secondsToTs(D)} now`);
        end = D;
      }
      if (start < 0) start = 0;
      if (end - start < 1) {
        note(n, "warn", `the clip at ${secondsToTs(start)} is under a second long`);
      }
      if (D && kind === "movie" && (end < D * 0.02 || start > D * 0.97)) note(n, "warn", `the clip at ${secondsToTs(start)} is in the opening or end credits`);
      const twice = used.find(([a, b]) => Math.min(b, end) - Math.max(a, start) > 0.5 * Math.min(b - a, end - start));
      if (twice) note(n, "warn", `the clip at ${secondsToTs(start)} shows the same footage as scene ${twice[2]}`);
      used.push([start, end, n]);
      clips.push({ ...c, start, end });
    }
    if (kind === "movie" && clips.length && lastStart >= 0 && clips[0].start < lastStart - 600) note(n, "warn", `jumps back ${Math.round((lastStart - clips[0].start) / 60)} min in the movie (the story is told in order)`);
    if (clips.length) lastStart = Math.max(lastStart, clips[clips.length - 1].start);

    // 2. a movie moment (the film's own sound) starts and ends on whole subtitle lines
    let movieMoment = s.movieMoment;
    const secs = Number(movieMoment?.seconds) || 0;
    if (secs > 0 && movieMoment?.start !== "" && movieMoment?.start != null && cues.length) {
      const a = tsToSeconds(movieMoment.start);
      if (Number.isFinite(a)) {
        const fixed = snapMoment(a, secs, cues);
        if (!fixed) note(n, "warn", `no one speaks in the movie moment at ${movieMoment.start} (no subtitle line there)`);
        else if (Math.abs(fixed.start - a) > 0.05 || Math.abs(fixed.seconds - secs) > 0.05) {
          note(n, "fix", `movie moment moved onto whole subtitle lines: ${secondsToTs(fixed.start, true).replace(",", ".")} for ${fixed.seconds} s (was ${movieMoment.start}, ${secs} s)`);
          movieMoment = { ...movieMoment, start: secondsToTs(fixed.start, true).replace(",", "."), seconds: fixed.seconds };
        }
      }
    }

    // 3. a character card: once per name, at most MAX_CARDS
    let card = s.card && String(s.card.name || "").trim() ? { name: String(s.card.name).trim().slice(0, 60), role: String(s.card.role || "").trim().slice(0, 80) } : undefined;
    if (card) {
      const key = card.name.toLowerCase();
      if (cardNames.has(key)) {
        note(n, "fix", `${card.name} already had a card: left out here`);
        card = undefined;
      } else if (cards >= MAX_CARDS) {
        note(n, "fix", `more than ${MAX_CARDS} character cards: ${card.name}'s left out`);
        card = undefined;
      } else {
        cardNames.add(key);
        cards += 1;
      }
    }
    return { ...s, clips, ...(movieMoment ? { movieMoment } : {}), card };
  });
  return { script: { ...script, scenes }, notes };
}

// A moment of `secs` from `a`, moved to start at the start of the subtitle line it begins in (or
// the next one within 2 s) and to end at the end of a line: 2.5-12 s long, as close to `secs` as
// the lines allow. null when there is no line near it.
export function snapMoment(a, secs, cues) {
  const near = cues.filter((c) => c.end > a - 0.3 && c.start < a + 2);
  if (!near.length) return null;
  const first = near.find((c) => c.start <= a && c.end > a) || near[0];
  const start = first.start;
  const want = start + Math.max(2.5, Math.min(12, secs));
  const after = cues.filter((c) => c.start >= start - 0.01 && c.end <= start + 12.01);
  if (!after.length) return { start, seconds: Math.round(Math.min(12, Math.max(2.5, first.end - start)) * 10) / 10 };
  let best = after[0];
  for (const c of after) if (Math.abs(c.end - want) < Math.abs(best.end - want)) best = c;
  const seconds = Math.round(Math.max(2.5, Math.min(12, best.end - start + 0.3)) * 10) / 10;
  return { start, seconds };
}
