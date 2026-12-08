// SRT parsing and timestamp helpers.

export function tsToSeconds(ts) {
  if (typeof ts === "number") return ts;
  const m = String(ts).trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/);
  if (!m) return NaN;
  const [, h = "0", mi, s, ms = "0"] = m;
  return +h * 3600 + +mi * 60 + +s + +ms.padEnd(3, "0") / 1000;
}

export function secondsToTs(sec, withMs = false) {
  const t = Math.max(0, sec);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.floor(t % 60);
  const base = [h, m, s].map((n) => String(n).padStart(2, "0")).join(":");
  if (!withMs) return base;
  return `${base},${String(Math.round((t % 1) * 1000)).padStart(3, "0").slice(0, 3)}`;
}

export function parseSrt(text) {
  const cues = [];
  const blocks = text.replace(/\r/g, "").replace(/^﻿/, "").split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split("\n").filter(Boolean);
    const timeIdx = lines.findIndex((l) => l.includes("-->"));
    if (timeIdx === -1) continue;
    const [a, b] = lines[timeIdx].split("-->").map((x) => x.trim().split(" ")[0]);
    const body = lines
      .slice(timeIdx + 1)
      .join(" ")
      .replace(/<[^>]+>/g, "")
      .replace(/\{[^}]+\}/g, "")
      .trim();
    if (!body) continue;
    cues.push({ start: tsToSeconds(a), end: tsToSeconds(b), text: body });
  }
  return cues.filter((c) => Number.isFinite(c.start) && Number.isFinite(c.end));
}

// Compact form for the model: one line per cue, "[HH:MM:SS] text".
export function compactSrt(cues) {
  return cues.map((c) => `[${secondsToTs(c.start)}] ${c.text}`).join("\n");
}

// Build an .srt file from [{start, end, text}].
export function buildSrt(entries) {
  return entries
    .map((e, i) => `${i + 1}\n${secondsToTs(e.start, true)} --> ${secondsToTs(e.end, true)}\n${e.text}\n`)
    .join("\n");
}
