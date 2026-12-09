// Turn a subtitles file into SRT text, which the rest of the app uses.
// .srt is kept as it is; .vtt (WebVTT, e.g. from YouTube or a browser) and timed .txt
// transcripts are converted. Throws a readable error when there are no times to use.

const pad = (n, w = 2) => String(n).padStart(w, "0");
function srtTime(sec) {
  const ms = Math.round(Math.max(0, sec) * 1000);
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
}
// "01:02:03.450", "02:03,450", "1:02:03", "62.5"
function seconds(t) {
  const m = String(t).trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/);
  if (!m) return NaN;
  const [, h = "0", mi, s, ms = "0"] = m;
  return +h * 3600 + +mi * 60 + +s + +ms.padEnd(3, "0") / 1000;
}
const clean = (s) =>
  s
    .replace(/<\d{1,2}:\d{2}[:.\d]*>/g, "") // inline karaoke times
    .replace(/<\/?[^>]+>/g, "") // <c>, <v Speaker>, <i>…
    .replace(/\{[^}]*\}/g, "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();

function build(cues) {
  return cues
    .filter((c) => c.text && Number.isFinite(c.start) && c.end > c.start)
    .map((c, i) => `${i + 1}\n${srtTime(c.start)} --> ${srtTime(c.end)}\n${c.text}`)
    .join("\n\n") + "\n";
}

// Cue blocks with "-->" (SRT and VTT share this shape).
function fromArrows(text) {
  const cues = [];
  let prevLast = "";
  for (const block of text.replace(/\r/g, "").replace(/^﻿/, "").split(/\n\s*\n/)) {
    const lines = block.split("\n");
    const at = lines.findIndex((l) => l.includes("-->"));
    if (at === -1) continue; // WEBVTT header, NOTE, STYLE, REGION, cue numbers
    const [a, rest = ""] = lines[at].split("-->");
    const b = rest.trim().split(/\s+/)[0]; // drop VTT cue settings (align:start position:0%)
    // YouTube auto-captions roll: each cue repeats the previous cue's last line first.
    let body = lines.slice(at + 1).map(clean).filter(Boolean);
    if (body.length > 1 && body[0] === prevLast) body = body.slice(1);
    if (!body.length) continue;
    prevLast = body[body.length - 1];
    const textOut = body.join(" ");
    const start = seconds(a.trim());
    const end = seconds(b);
    if (cues.length && cues[cues.length - 1].text === textOut) {
      cues[cues.length - 1].end = end; // same line shown again: extend it
      continue;
    }
    cues.push({ start, end, text: textOut });
  }
  return cues;
}

// Transcripts like "00:01:23 text", "[1:23] text", or a time on its own line with the text below
// (how YouTube's "Show transcript" copies). Each line lasts until the next one starts.
function fromTimedLines(text) {
  const items = [];
  const re = /^\s*[[(]?((?:\d+:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)[\])]?\s*[-–:|]?\s*(.*)$/;
  for (const raw of text.replace(/\r/g, "").replace(/^﻿/, "").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(re);
    if (m) items.push({ start: seconds(m[1]), text: clean(m[2]) });
    else if (items.length) items[items.length - 1].text = `${items[items.length - 1].text} ${clean(line)}`.trim();
  }
  return items
    .filter((c) => Number.isFinite(c.start))
    .map((c, i, a) => ({ ...c, end: a[i + 1] && a[i + 1].start > c.start ? Math.min(a[i + 1].start, c.start + 15) : c.start + 4 }));
}

export function toSrt(name, text) {
  const ext = (name.match(/\.([^.]+)$/)?.[1] || "").toLowerCase();
  if (ext === "srt" && text.includes("-->")) return text;
  let cues = text.includes("-->") ? fromArrows(text) : fromTimedLines(text);
  if (cues.length < 2) {
    throw new Error(
      ext === "txt"
        ? `“${name}” has no times in it. Subtitles need a time for each line, like “00:01:23 text” or SRT/VTT style. For plain story text, put it in Extra instructions instead.`
        : `Couldn't find any subtitle lines with times in “${name}”.`,
    );
  }
  return build(cues);
}
