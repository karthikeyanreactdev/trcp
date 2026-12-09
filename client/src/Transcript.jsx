import { useEffect, useMemo, useRef, useState } from "react";
import { ytTime } from "./Chapters.jsx";

// YouTube-style transcript: lines grouped under their chapter, the line being spoken
// highlighted and kept in view while the video plays, click a line to play from it,
// and a search box that filters and marks matches.

function parseSrt(text) {
  const ts = (t) => {
    const m = t.trim().match(/^(\d+):(\d{2}):(\d{2})[,.](\d{1,3})$/);
    return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4].padEnd(3, "0") / 1000 : NaN;
  };
  const out = [];
  for (const block of String(text || "").replace(/\r/g, "").split(/\n\s*\n/)) {
    const lines = block.split("\n");
    const at = lines.findIndex((l) => l.includes("-->"));
    if (at === -1) continue;
    const [a, b] = lines[at].split("-->");
    const body = lines.slice(at + 1).join(" ").replace(/<[^>]+>/g, "").trim();
    const start = ts(a);
    if (body && Number.isFinite(start)) out.push({ start, end: ts(b.trim().split(/\s+/)[0]), text: body });
  }
  return out;
}

export function Transcript({ srtText, chapters, videoRef, onSeek }) {
  const cues = useMemo(() => parseSrt(srtText), [srtText]);
  const [q, setQ] = useState("");
  const [now, setNow] = useState(() => videoRef.current?.currentTime || 0); // open at the current line
  const listRef = useRef(null);
  const userScrolled = useRef(0);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const onTime = () => setNow(v.currentTime);
    v.addEventListener("timeupdate", onTime);
    v.addEventListener("seeked", onTime);
    return () => {
      v.removeEventListener("timeupdate", onTime);
      v.removeEventListener("seeked", onTime);
    };
  }, [videoRef]);

  // The line being spoken: the last one that has started.
  let active = -1;
  for (let i = 0; i < cues.length && cues[i].start <= now + 0.05; i++) active = i;

  // Keep it in view, unless the user scrolled the list in the last few seconds.
  useEffect(() => {
    if (q || active < 0 || Date.now() - userScrolled.current < 4000) return;
    const box = listRef.current;
    const el = box?.querySelector(`[data-i="${active}"]`);
    if (!box || !el) return;
    // .trlist is position: relative, so offsetTop is already measured inside the list.
    const top = el.offsetTop;
    const far = Math.abs(top - box.scrollTop) > box.clientHeight * 3; // a jump: don't animate through it
    if (top < box.scrollTop + 40 || top > box.scrollTop + box.clientHeight - 80) box.scrollTo({ top: top - box.clientHeight / 3, behavior: far ? "auto" : "smooth" });
  }, [active, q]);

  const sortedCh = [...(chapters || [])].sort((a, b) => a.start - b.start);
  const chapterAt = (t) => {
    let k = -1;
    sortedCh.forEach((c, i) => t >= c.start - 0.5 && (k = i));
    return k;
  };
  const needle = q.trim().toLowerCase();
  const shown = cues.map((c, i) => ({ ...c, i })).filter((c) => !needle || c.text.toLowerCase().includes(needle));

  const mark = (text) => {
    if (!needle) return text;
    const parts = [];
    let from = 0;
    const low = text.toLowerCase();
    for (let k = low.indexOf(needle); k !== -1; k = low.indexOf(needle, k + needle.length)) {
      parts.push(text.slice(from, k), <mark key={k}>{text.slice(k, k + needle.length)}</mark>);
      from = k + needle.length;
    }
    parts.push(text.slice(from));
    return parts;
  };

  if (!cues.length) return <p className="hint trempty">No transcript yet. Add a subtitles file or make one with Whisper.</p>;

  let lastCh = -2;
  return (
    <div className="trpanel">
      <input className="trsearch" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search transcript" />
      {needle && <p className="hint trcount">{shown.length ? `${shown.length} lines` : "Not found"}</p>}
      <div className="trlist" ref={listRef} onWheel={() => (userScrolled.current = Date.now())} onTouchMove={() => (userScrolled.current = Date.now())}>
        {shown.map((c) => {
          const ch = chapterAt(c.start);
          const head = ch !== lastCh && ch >= 0 ? <h5 key={`h${ch}`} className="trchap">Chapter {ch + 1}: {sortedCh[ch].title}</h5> : null;
          lastCh = ch;
          return [
            head,
            <button key={c.i} data-i={c.i} className={`trline${c.i === active ? " on" : ""}`} onClick={() => onSeek(c.start)}>
              <span className="trtime">{ytTime(c.start)}</span>
              <span className="trtext">{mark(c.text)}</span>
            </button>,
          ];
        })}
      </div>
    </div>
  );
}
