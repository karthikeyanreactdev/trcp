// New UI: one session's project (/programs/<program>/p/<project>).
//   the video, in our own player (no browser controls), with the transcript beside it, as on YouTube;
//   then the session's speakers; then its Signals (click one to hear it).
//   Tabs: Watch, Shorts (made from Ask AI plans) and Settings (the program's, changeable per project).
import { ask, notice } from "./dialog.jsx";
import { useEffect, useMemo, useRef, useState } from "react";
import Icon from "./Icon.jsx";
import { api, waitForJob } from "./api.js";
import { replayLinks } from "./gftn/api.js";
import SignalsPulse from "./SignalsPulse.jsx";
import ChatPanel from "./ChatPanel.jsx";
import ProjectGraphic from "./ProjectGraphic.jsx";
import { LAYOUT_INFO } from "./SignalsGraphicVideo1.jsx";
import { SHOW_GRAPHIC_TAB } from "./ui.js";
import ProjectShorts from "./ProjectShorts.jsx";
import { go } from "./route.js";
import { Shell } from "./Portal.jsx";
import { ProgramSettings } from "./ProgramTabs.jsx";

// ---------- time and transcript ----------
const clock = (sec) => {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
};
// "01:02:03,450" (SRT) or "02:03.450" / "01:02:03.450" (WebVTT)
const srtTime = (t) => {
  const m = /(?:(\d+):)?(\d{1,2}):(\d{2})[,.](\d{1,3})/.exec(String(t || "").trim().split(/\s+/)[0]);
  return m ? +(m[1] || 0) * 3600 + +m[2] * 60 + +m[3] + +m[4].padEnd(3, "0") / 1000 : NaN;
};
export function parseCues(srt) {
  const out = [];
  for (const b of String(srt || "").replace(/\r/g, "").split(/\n{2,}/)) {
    const lines = b.split("\n");
    const i = lines.findIndex((l) => l.includes("-->"));
    if (i < 0) continue;
    const [a, z] = lines[i].split("-->");
    const start = srtTime(a);
    const end = srtTime(z);
    const text = lines.slice(i + 1).join(" ").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (Number.isFinite(start) && Number.isFinite(end) && text) out.push({ start, end, text });
  }
  return out;
}
// the last cue that has started by t
const cueAt = (cues, t) => {
  let lo = 0;
  let hi = cues.length - 1;
  let at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].start <= t + 0.05) (at = mid), (lo = mid + 1);
    else hi = mid - 1;
  }
  return at;
};
const words = (s) => String(s || "").toLowerCase().replace(/[’']/g, "").replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);

// Finds where each Signal was said: the transcript as one run of words (each knowing its line), and
// a few runs of the Signal's words looked for in it. The first run found gives the time the Signal
// starts (counting back the words before that run). null when none is found: "Not matched".
export function signalMatcher(cues) {
  const all = [];
  cues.forEach((c, ci) => words(c.text).forEach((w) => all.push({ w, ci })));
  const text = ` ${all.map((x) => x.w).join(" ")} `;
  const starts = [];
  let at = 1;
  for (const x of all) (starts.push(at), (at += x.w.length + 1));
  const wordAt = (pos) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  return (quote) => {
    const q = words(quote);
    if (q.length < 3 || !all.length) return null;
    for (const n of [6, 5, 4]) {
      if (q.length < n) continue;
      // runs from the start, then further in (speech is often tidied at the start of a Signal)
      const offs = [...new Set([0, 1, 2, 3, 5, 8, Math.floor(q.length / 2), q.length - n].filter((o) => o >= 0 && o + n <= q.length))];
      for (const o of offs) {
        const k = text.indexOf(` ${q.slice(o, o + n).join(" ")} `);
        if (k < 0) continue;
        const wi = Math.max(0, wordAt(k + 1) - o);
        return cues[all[wi].ci].start;
      }
    }
    return null;
  };
}

// ---------- the player ----------
function VolumeBar({ value, onChange }) {
  const [drag, setDrag] = useState(false);
  const at = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    onChange(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)));
  };
  return (
    <span
      className={`qpvolbar${drag ? " drag" : ""}`}
      role="slider"
      tabIndex={0}
      aria-label="Volume"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      onPointerDown={(e) => (e.currentTarget.setPointerCapture(e.pointerId), setDrag(true), at(e))}
      onPointerMove={(e) => drag && at(e)}
      onPointerUp={() => setDrag(false)}
      onKeyDown={(e) => {
        const d = { ArrowRight: 0.05, ArrowUp: 0.05, ArrowLeft: -0.05, ArrowDown: -0.05 }[e.key];
        if (d) (e.preventDefault(), e.stopPropagation(), onChange(Math.max(0, Math.min(1, value + d))));
      }}
    >
      <i style={{ width: `${value * 100}%` }} />
      <b style={{ left: `${value * 100}%` }} />
    </span>
  );
}

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

function Player({ src, poster, cues, marks, chapters = [], control, onTime }) {
  const box = useRef(null);
  const v = useRef(null);
  const bar = useRef(null);
  const [st, setSt] = useState({ playing: false, t: 0, dur: 0, buf: 0, vol: 1, muted: false, rate: 1, waiting: false });
  const [cc, setCc] = useState(true);
  const [full, setFull] = useState(false);
  const [pip, setPip] = useState(false);
  const [menu, setMenu] = useState(false);
  const [hover, setHover] = useState(null); // { x, t } over the seek bar
  const [drag, setDrag] = useState(null); // time while dragging
  const [idle, setIdle] = useState(false);
  const [flash, setFlash] = useState(null); // the icon shown briefly in the middle after a key or click
  const idleTimer = useRef(0);

  const seek = (t) => {
    const el = v.current;
    if (!el) return;
    el.currentTime = Math.max(0, Math.min(t, el.duration || t));
    setSt((s) => ({ ...s, t: el.currentTime }));
  };
  const toggle = () => {
    const el = v.current;
    if (!el) return;
    if (el.paused) el.play().catch(() => {});
    else el.pause();
    show(el.paused ? "pause" : "play");
  };
  const show = (icon) => {
    setFlash({ icon, k: Date.now() });
    wake();
  };
  const wake = () => {
    setIdle(false);
    clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => setIdle(true), 2600);
  };
  const setVol = (vol) => {
    const el = v.current;
    el.volume = Math.max(0, Math.min(1, vol));
    el.muted = el.volume === 0;
  };
  const toggleFull = () => (document.fullscreenElement ? document.exitFullscreen() : box.current?.requestFullscreen?.())?.catch?.(() => {});
  const togglePip = () => {
    const el = v.current;
    if (!document.pictureInPictureEnabled || !el) return;
    (document.pictureInPictureElement ? document.exitPictureInPicture() : el.requestPictureInPicture()).catch(() => {});
  };

  // the page's handle on the player (the transcript and Signals seek through it)
  useEffect(() => {
    if (control) control.current = { seek, play: () => v.current?.play().catch(() => {}), time: () => v.current?.currentTime || 0 };
  });
  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === box.current);
    document.addEventListener("fullscreenchange", on);
    return () => (document.removeEventListener("fullscreenchange", on), clearTimeout(idleTimer.current));
  }, []);
  useEffect(() => {
    const el = v.current;
    if (!el) return;
    const a = () => setPip(true);
    const b = () => setPip(false);
    el.addEventListener("enterpictureinpicture", a);
    el.addEventListener("leavepictureinpicture", b);
    return () => (el.removeEventListener("enterpictureinpicture", a), el.removeEventListener("leavepictureinpicture", b));
  }, []);

  const sync = () => {
    const el = v.current;
    if (!el) return;
    const b = el.buffered;
    let buf = 0;
    for (let i = 0; i < b.length; i++) if (b.start(i) <= el.currentTime + 0.5) buf = Math.max(buf, b.end(i));
    setSt((s) => ({ ...s, playing: !el.paused, t: el.currentTime, dur: el.duration || s.dur, buf, vol: el.volume, muted: el.muted, rate: el.playbackRate }));
    onTime?.(el.currentTime);
  };

  // dragging the seek bar
  const timeAtX = (x) => {
    const r = bar.current.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (x - r.left) / r.width));
    return { f, t: f * (st.dur || 0), x: f * r.width };
  };
  const down = (e) => {
    if (!st.dur) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag(timeAtX(e.clientX).t);
  };
  const move = (e) => {
    const p = timeAtX(e.clientX);
    setHover(p);
    if (drag != null) setDrag(p.t);
  };
  const up = () => {
    if (drag != null) seek(drag);
    setDrag(null);
  };

  function keys(e) {
    if (e.target.closest("input, select, textarea") || e.metaKey || e.ctrlKey || e.altKey) return;
    const el = v.current;
    const k = e.key.toLowerCase();
    const act = {
      " ": toggle,
      k: toggle,
      j: () => (seek(el.currentTime - 10), show("back10")),
      l: () => (seek(el.currentTime + 10), show("fwd10")),
      arrowleft: () => (seek(el.currentTime - 5), show("back10")),
      arrowright: () => (seek(el.currentTime + 5), show("fwd10")),
      arrowup: () => (setVol(el.volume + 0.1), show("volume")),
      arrowdown: () => (setVol(el.volume - 0.1), show(el.volume <= 0.1 ? "mute" : "volumelow")),
      m: () => ((el.muted = !el.muted), show(el.muted ? "mute" : "volume")),
      c: () => (setCc((x) => !x), show("cc")),
      f: toggleFull,
      i: togglePip,
      home: () => seek(0),
      end: () => seek(el.duration),
    }[k];
    if (/^[0-9]$/.test(k)) return (e.preventDefault(), seek((el.duration || 0) * (+k / 10)));
    if (act) (e.preventDefault(), act());
  }

  const shown = drag ?? st.t;
  const pct = (x) => `${st.dur ? Math.min(100, (x / st.dur) * 100) : 0}%`;
  const cue = cc && cues.length ? cues[cueAt(cues, st.t)] : null;
  const capText = cue && st.t <= cue.end + 0.3 ? cue.text : "";
  const volIcon = st.muted || st.vol === 0 ? "mute" : st.vol < 0.5 ? "volumelow" : "volume";

  return (
    <div
      ref={box}
      className={`qplayer${st.playing ? " playing" : ""}${idle && st.playing && !menu && drag == null ? " idle" : ""}${full ? " full" : ""}`}
      tabIndex={0}
      onKeyDown={keys}
      onMouseMove={wake}
      onMouseLeave={() => st.playing && setIdle(true)}
      aria-label="Video player. Space plays or pauses; arrows seek and change volume; C captions; F full screen."
    >
      <video
        ref={v}
        src={src}
        poster={poster || undefined}
        preload="metadata"
        playsInline
        onClick={toggle}
        onDoubleClick={toggleFull}
        onContextMenu={(e) => e.preventDefault()}
        onLoadedMetadata={sync}
        onTimeUpdate={sync}
        onProgress={sync}
        onPlay={sync}
        onPause={sync}
        onVolumeChange={sync}
        onRateChange={sync}
        onSeeked={sync}
        onWaiting={() => setSt((s) => ({ ...s, waiting: true }))}
        onPlaying={() => setSt((s) => ({ ...s, waiting: false }))}
        onCanPlay={() => setSt((s) => ({ ...s, waiting: false }))}
        onEnded={sync}
      />
      {capText && <div className="qpcap"><span>{capText}</span></div>}
      {!st.playing && !st.t && (
        <button type="button" className="qpbig" onClick={toggle} aria-label="Play">
          <Icon name="play" size={34} />
        </button>
      )}
      {st.waiting && st.playing && <span className="qpspin" aria-label="Loading" />}
      {flash && <span key={flash.k} className="qpflash" aria-hidden="true"><Icon name={flash.icon} size={30} /></span>}
      {pip && <div className="qppip"><Icon name="pip" size={30} /> Playing in picture-in-picture</div>}

      <div className="qpbar" onClick={(e) => e.stopPropagation()}>
        <div
          ref={bar}
          className={`qpseek${drag != null ? " drag" : ""}`}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerLeave={() => setHover(null)}
          role="slider"
          tabIndex={-1}
          aria-label="Seek"
          aria-valuemin={0}
          aria-valuemax={Math.round(st.dur)}
          aria-valuenow={Math.round(shown)}
          aria-valuetext={`${clock(shown)} of ${clock(st.dur)}`}
        >
          <div className="qptrack">
            <i className="qpbuf" style={{ width: pct(st.buf) }} />
            {hover && <i className="qphov" style={{ width: `${hover.f * 100}%` }} />}
            <i className="qpplayed" style={{ width: pct(shown) }} />
            {chapters.slice(1).map((c) => (
              <u key={c.id} className="qpcut" style={{ left: pct(c.start) }} />
            ))}
            {marks.map((m, i) => (
              <b key={i} className={`qpmark K-${m.kind}`} style={{ left: pct(m.t) }} title={m.label} />
            ))}
          </div>
          <i className="qpknob" style={{ left: pct(shown) }} />
          {hover && st.dur > 0 && (
            <span className="qptip" style={{ left: hover.x }}>
              {(() => {
                const ch = chapters[chapterAt(chapters, hover.t)];
                return ch ? <b className="qptipchap">{ch.title}</b> : null;
              })()}
              {clock(hover.t)}
              {(() => {
                const c = cues[cueAt(cues, hover.t)];
                return c && hover.t <= c.end + 1 ? <small>{c.text.slice(0, 70)}{c.text.length > 70 ? "…" : ""}</small> : null;
              })()}
            </span>
          )}
        </div>
        <div className="qprow">
          <button type="button" onClick={toggle} aria-label={st.playing ? "Pause (k)" : "Play (k)"} title={st.playing ? "Pause (k)" : "Play (k)"}>
            <Icon name={st.playing ? "pause" : "play"} size={20} />
          </button>
          <button type="button" onClick={() => seek(st.t - 10)} aria-label="Back 10 seconds (j)" title="Back 10 s (j)"><Icon name="back10" size={20} /></button>
          <button type="button" onClick={() => seek(st.t + 10)} aria-label="Forward 10 seconds (l)" title="Forward 10 s (l)"><Icon name="fwd10" size={20} /></button>
          <div className="qpvol">
            <button type="button" onClick={() => (v.current.muted = !v.current.muted)} aria-label={st.muted ? "Unmute (m)" : "Mute (m)"} title={st.muted ? "Unmute (m)" : "Mute (m)"}>
              <Icon name={volIcon} size={20} />
            </button>
            <VolumeBar value={st.muted ? 0 : st.vol} onChange={setVol} />
          </div>
          <span className="qptime"><b>{clock(shown)}</b> / {clock(st.dur)}</span>
          {(() => {
            const ch = chapters[chapterAt(chapters, shown)];
            return ch ? <span className="qpchapnow" title={ch.title}>· {ch.title}</span> : null;
          })()}
          <span className="qpgap" />
          <button type="button" className={`qptxt${cc ? " on" : ""}`} onClick={() => setCc((x) => !x)} aria-pressed={cc} aria-label="Captions (c)" title={cues.length ? "Captions (c)" : "No captions for this video"} disabled={!cues.length}>
            <Icon name="cc" size={20} />
          </button>
          <div className="qpmenuwrap">
            <button type="button" className="qptxt" onClick={() => setMenu((x) => !x)} aria-haspopup="menu" aria-expanded={menu} title="Playback speed">
              {st.rate === 1 ? "1×" : `${st.rate}×`}
            </button>
            {menu && (
              <div className="qpmenu" role="menu" onMouseLeave={() => setMenu(false)}>
                <span>Speed</span>
                {RATES.map((r) => (
                  <button key={r} type="button" role="menuitemradio" aria-checked={st.rate === r} className={st.rate === r ? "on" : ""} onClick={() => ((v.current.playbackRate = r), setMenu(false))}>
                    {r === 1 ? "Normal" : `${r}×`}
                  </button>
                ))}
              </div>
            )}
          </div>
          {document.pictureInPictureEnabled && (
            <button type="button" className={pip ? "on" : ""} onClick={togglePip} aria-pressed={pip} aria-label="Picture in picture (i)" title="Picture in picture (i)"><Icon name="pip" size={20} /></button>
          )}
          <button type="button" onClick={toggleFull} aria-label={full ? "Exit full screen (f)" : "Full screen (f)"} title={full ? "Exit full screen (f)" : "Full screen (f)"}>
            <Icon name={full ? "unfull" : "full"} size={20} />
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------- the transcript beside it ----------
// which chapter a time is in (-1 before the first)
const chapterAt = (chapters, t) => {
  let k = -1;
  for (let i = 0; i < chapters.length && chapters[i].start <= t + 0.01; i++) k = i;
  return k;
};
const STYLE_NAME = { topics: "by topic", speakers: "by speaker", questions: "by question", story: "as a story" };

// the session's chapters, beside the video (a tab of the transcript area)
// "12:31", "1:02:03" or "75" → seconds (NaN when it isn't a time)
const secsOf = (t) => {
  const v = String(t ?? "").trim();
  if (/^\d+$/.test(v)) return +v;
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(v);
  return m ? +(m[1] || 0) * 3600 + +m[2] * 60 + +m[3] : NaN;
};

// the chapters, by hand: change times, titles and summaries, remove some, add new ones
function ChaptersEdit({ chapters, now, duration, onSave, onCancel, onPick }) {
  const [rows, setRows] = useState(() => chapters.map((c) => ({ key: c.id, start: clock(c.start), title: c.title, about: c.about || "" })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const box = useRef(null);
  const put = (i, k, v) => setRows((r) => r.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const bad = (r, i) => {
    const t = secsOf(r.start);
    if (i === 0) return "";
    if (!Number.isFinite(t)) return "Write the time as m:ss";
    if (duration && t >= duration) return "After the end of the video";
    return "";
  };
  // a new chapter at a time: in its place by time, its title box ready to type in
  const add = (t) => {
    const key = `new-${Date.now()}`;
    setRows((r) => {
      const at = r.findIndex((x, i) => i > 0 && secsOf(x.start) > t);
      const row = { key, start: clock(t), title: "", about: "" };
      return at < 0 ? [...r, row] : [...r.slice(0, at), row, ...r.slice(at)];
    });
    setTimeout(() => box.current?.querySelector(`[data-k="${key}"] input[name=title]`)?.focus(), 30);
  };
  // "at the end": halfway between the last chapter and the end of the video
  const from = rows.reduce((m, r) => Math.max(m, Number.isFinite(secsOf(r.start)) ? secsOf(r.start) : 0), 0);
  const endAdd = duration ? from + Math.max(10, (duration - from) / 2) : from + 60;
  const nowTaken = rows.some((r) => Math.abs(secsOf(r.start) - now) < 10);
  async function save() {
    setError("");
    const list = rows.map((r, i) => ({ start: i === 0 ? 0 : secsOf(r.start), title: r.title.trim(), about: r.about.trim() }));
    if (list.some((c) => !c.title)) return setError("Every chapter needs a title.");
    if (rows.some((r, i) => bad(r, i))) return setError("Fix the times marked in red.");
    const sorted = [...list].sort((a, b) => a.start - b.start);
    if (sorted.some((c, i) => i && c.start - sorted[i - 1].start < 10)) return setError("Chapters must start at least 10 seconds apart.");
    setBusy(true);
    try {
      await onSave(sorted);
    } catch (e) {
      setError(e.message || "Couldn't save the chapters.");
      setBusy(false);
    }
  }
  return (
    <div className="qchaplist editing" ref={box}>
      <p className="qchapedithelp">Change a time, a title or what it's about. The first chapter always starts at 0:00.</p>
      {rows.map((r, i) => {
        const why = bad(r, i);
        return (
          <div key={r.key} data-k={r.key} className="qchapedit">
            <span className="qchapn">{i + 1}</span>
            <div className="qchapeditf">
              <div className="qchapeditrow">
                <input
                  name="start"
                  className={why ? "bad" : ""}
                  value={i === 0 ? "0:00" : r.start}
                  disabled={i === 0 || busy}
                  title={why || (i === 0 ? "The first chapter starts the video" : "When it starts (m:ss)")}
                  aria-label={`Chapter ${i + 1} start`}
                  onChange={(e) => put(i, "start", e.target.value)}
                />
                <button type="button" className="iconbtn" title="Use the video's time now" aria-label={`Set chapter ${i + 1} to the video's time`} disabled={i === 0 || busy} onClick={() => put(i, "start", clock(now))}>
                  <Icon name="clock" size={13} />
                </button>
                <input name="title" value={r.title} disabled={busy} placeholder="Chapter title" aria-label={`Chapter ${i + 1} title`} onChange={(e) => put(i, "title", e.target.value)} />
                <button type="button" className="iconbtn danger" title="Remove this chapter" aria-label={`Remove chapter ${i + 1}`} disabled={rows.length < 2 || busy} onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>
                  <Icon name="trash" size={13} />
                </button>
              </div>
              <input name="about" value={r.about} disabled={busy} placeholder="What it's about (optional)" aria-label={`Chapter ${i + 1} summary`} onChange={(e) => put(i, "about", e.target.value)} />
              {why && <small className="qchapbad">{why}</small>}
              {Number.isFinite(secsOf(r.start)) && (
                <button type="button" className="linkish" onClick={() => onPick(i === 0 ? 0 : secsOf(r.start))}>Play from here</button>
              )}
            </div>
          </div>
        );
      })}
      <div className="qchapadd">
        <button type="button" className="ghost sm" disabled={busy || nowTaken} title={nowTaken ? "A chapter already starts near here" : ""} onClick={() => add(Math.floor(now))}>
          <Icon name="plus" size={13} /> Add at {clock(now)}
        </button>
        <button type="button" className="ghost sm" disabled={busy} onClick={() => add(Math.floor(endAdd))}>
          <Icon name="plus" size={13} /> Add at the end
        </button>
      </div>
      {error && <p className="qchapbad" role="alert">{error}</p>}
      <div className="qchapfoot sticky">
        <button type="button" className="qplango" disabled={busy} onClick={save}>
          {busy ? <span className="qloader" aria-hidden="true" /> : <Icon name="check" size={14} />} Save chapters
        </button>
        <button type="button" className="ghost sm" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function Chapters({ chapters, made, now, onPick, thumb, onShortOf, onRedo, onRemove, onEdit }) {
  const at = chapterAt(chapters, now);
  const list = useRef(null);
  useEffect(() => {
    const row = list.current?.querySelector(`[data-c="${at}"]`);
    if (row) row.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [at]);
  return (
    <div className="qchaplist" ref={list}>
      {chapters.map((c, i) => (
        <div key={c.id} data-c={i} className={`qchap${i === at ? " on" : ""}`}>
          <button type="button" className="qchapgo" onClick={() => onPick(c.start)} title={`Play from ${clock(c.start)}`}>
            {thumb && (
              <span className="qchapthumb">
                <img src={thumb(c.start + 2)} alt="" loading="lazy" decoding="async" onError={(e) => (e.currentTarget.style.visibility = "hidden")} />
                <small>{clock(c.end - c.start)}</small>
              </span>
            )}
            <span className="qchaptext">
              <small>
                {i + 1} · {clock(c.start)}–{clock(c.end)}
              </small>
              <b>{c.title}</b>
              {c.about && <em>{c.about}</em>}
            </span>
          </button>
          <button type="button" className="qchapshort" onClick={() => onShortOf(c, i)} title="Make a Short of this chapter in Ask AI">
            <Icon name="film" size={13} /> Short
          </button>
        </div>
      ))}
      <div className="qchapfoot">
        <small>
          {chapters.length} chapters{made?.style && STYLE_NAME[made.style] ? `, ${STYLE_NAME[made.style]}` : ""}
        </small>
        <button type="button" className="ghost sm" onClick={onEdit}><Icon name="edit" size={13} /> Edit or add</button>
        <button type="button" className="linkish" onClick={onRedo}>Redo in Ask AI</button>
        <button type="button" className="linkish danger" onClick={onRemove}>Remove</button>
      </div>
    </div>
  );
}

function Transcript({ cues, now, onPick, note, thumb, chapters = [], chaptersMade, onShortOf, onRedoChapters, onRemoveChapters, onEditChapters, duration }) {
  const [editing, setEditing] = useState(false);
  const list = useRef(null);
  const has = chapters.length > 0;
  const [view, setView] = useState(has ? "chapters" : "transcript");
  const hadChapters = useRef(has);
  useEffect(() => {
    if (has && !hadChapters.current) setView("chapters"); // new chapters: show them
    if (!has) setView("transcript");
    hadChapters.current = has;
  }, [has]);
  const showChapters = has && view === "chapters";
  const [q, setQ] = useState("");
  const [follow, setFollow] = useState(true);
  const [pics, setPics] = useState(false); // a picture of each moment beside its time: off unless asked for
  const touched = useRef(0); // when the reader last scrolled the list themselves
  const at = cueAt(cues, now);
  const needle = q.trim().toLowerCase();
  const rows = useMemo(() => cues.map((c, i) => ({ ...c, i })).filter((c) => !needle || c.text.toLowerCase().includes(needle)), [cues, needle]);

  useEffect(() => {
    if (showChapters || !follow || needle || at < 0 || Date.now() - touched.current < 4000) return;
    const box = list.current;
    const row = box?.querySelector(`[data-i="${at}"]`);
    if (!row) return;
    const want = row.offsetTop - box.clientHeight / 2 + row.clientHeight / 2;
    if (Math.abs(box.scrollTop - want) > 4) box.scrollTo({ top: want, behavior: "smooth" });
  }, [at, follow, needle, showChapters]);

  const mark = (text) => {
    if (!needle) return text;
    const out = [];
    let from = 0;
    const low = text.toLowerCase();
    for (let k = low.indexOf(needle); k >= 0; k = low.indexOf(needle, k + needle.length)) {
      out.push(text.slice(from, k), <mark key={k}>{text.slice(k, k + needle.length)}</mark>);
      from = k + needle.length;
    }
    out.push(text.slice(from));
    return out;
  };

  return (
    <aside className="qtrans" aria-label="Transcript">
      <div className="qtranshead">
        {has ? (
          <div className="qtranstabs" role="tablist" aria-label="Chapters or transcript">
            <button type="button" role="tab" aria-selected={showChapters} className={showChapters ? "on" : ""} onClick={() => setView("chapters")}>
              Chapters <span>{chapters.length}</span>
            </button>
            <button type="button" role="tab" aria-selected={!showChapters} className={showChapters ? "" : "on"} onClick={() => setView("transcript")}>
              Transcript
            </button>
          </div>
        ) : (
          <span className="qtranstitle">
            <b>Transcript</b>
            {note && <small>{note}</small>}
          </span>
        )}
        {!showChapters && (
          <label className="gqtoggle sm" title="Keep the line being said in view">
            <input type="checkbox" checked={follow} onChange={(e) => ((touched.current = 0), setFollow(e.target.checked))} />
            <span /> Follow
          </label>
        )}
        {!showChapters && thumb && (
          <label className="gqtoggle sm" title="Show a picture of each moment beside its time">
            <input type="checkbox" checked={pics} onChange={(e) => setPics(e.target.checked)} />
            <span /> Thumbnails
          </label>
        )}
      </div>
      {showChapters &&
        (editing ? (
          <ChaptersEdit chapters={chapters} now={now} duration={duration} onPick={onPick} onCancel={() => setEditing(false)} onSave={async (list) => (await onEditChapters(list), setEditing(false))} />
        ) : (
          <Chapters chapters={chapters} made={chaptersMade} now={now} onPick={onPick} thumb={thumb} onShortOf={onShortOf} onRedo={onRedoChapters} onRemove={onRemoveChapters} onEdit={() => setEditing(true)} />
        ))}
      {!showChapters && cues.length > 0 && (
        <div className="qtranssearch">
          <Icon name="search" size={14} />
          <input type="text" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setQ("")} placeholder="Search the transcript" aria-label="Search the transcript" />
          {needle && <small>{rows.length}</small>}
        </div>
      )}
      <div className={`qtranslist${pics && thumb ? " pics" : ""}`} hidden={showChapters} ref={list} onWheel={() => (touched.current = Date.now())} onTouchMove={() => (touched.current = Date.now())}>
        {!cues.length && <p className="qtransnone">This video has no transcript yet.</p>}
        {needle && !rows.length && <p className="qtransnone">Nothing in the transcript matches “{q}”.</p>}
        {rows.map((c, n) => [
          // a chapter's title above its first line (not while searching)
          ...(!needle && has
            ? chapters
                .map((ch, k) => ({ ch, k }))
                .filter(({ ch }) => ch.start <= c.start + 0.01 && (n === 0 || ch.start > rows[n - 1].start + 0.01))
                .map(({ ch, k }) => (
                  <div key={`ch-${ch.id}`} className="qtranschap">
                    <small>Chapter {k + 1}</small> {ch.title}
                  </div>
                ))
            : []),
          <button key={c.i} type="button" data-i={c.i} className={`qline${c.i === at ? " on" : ""}`} onClick={() => ((touched.current = 0), onPick(c.start))}>
            {pics && thumb ? (
              <span className="qlinethumb">
                <img src={thumb(c.start)} alt="" loading="lazy" decoding="async" onError={(e) => (e.currentTarget.style.visibility = "hidden")} />
                <span className="qlinet">{clock(c.start)}</span>
              </span>
            ) : (
              <span className="qlinet">{clock(c.start)}</span>
            )}
            <span className="qlinex">{mark(c.text)}</span>
          </button>,
        ])}
      </div>
    </aside>
  );
}

// ---------- the page ----------
const KIND = { bold: "Bold", fresh: "Fresh", insightful: "Insightful" };
const KINDS = ["bold", "fresh", "insightful"];
const initials = (n) => String(n || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();

function Face({ src, name }) {
  const [bad, setBad] = useState(false);
  return src && !bad ? <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBad(true)} /> : <i>{initials(name)}</i>;
}

export default function ProgramProject({ programId, id, tab = "watch" }) {
  const [p, setP] = useState(null);
  const [error, setError] = useState("");
  const [now, setNow] = useState(0);
  const [srcId, setSrcId] = useState("");
  const control = useRef(null);
  // the AI chat on the right: open from the start on wide screens
  const [chat, setChat] = useState(() => typeof innerWidth === "number" && innerWidth >= 1280);
  const chatLog = useState([]); // the chat, kept while the panel is closed
  const chatModel = useState("claude:"); // the AI and model it answers with ("claude:" = Claude Code's default)
  const pendingSeek = useRef(null); // a time picked in the chat while Settings was showing
  const load = () => {
    setError("");
    api.get(`/api/signals1/${id}`).then((x) => (setP(x), setSrcId((s) => s || x.sources?.[0]?.id || ""))).catch((e) => setError(e.message));
  };
  useEffect(load, [id]);

  // ---- Shorts: the ones made (Shorts tab) and the one being made (from an Ask AI plan) ----
  const [shorts, setShorts] = useState({ list: [], loading: true });
  const [making, setMaking] = useState(null); // { jobId, title, step, progress, key, error }
  const [plans, setPlans] = useState({}); // chat plan card → "making" | "done" | "error"
  const [fresh, setFresh] = useState(""); // the newest Short, picked out for a moment
  const loadShorts = () => api.get(`/api/signals1/${id}/shorts`).then((x) => setShorts({ list: x.shorts || [], loading: false })).catch(() => setShorts((s) => ({ ...s, loading: false })));
  useEffect(() => void loadShorts(), [id]);
  const follow = (jobId, title, key) => {
    setMaking({ jobId, title, key, step: "Starting…", progress: 0 });
    waitForJob(jobId, (j) => setMaking((m) => (m?.jobId === jobId ? { ...m, step: j.step, progress: j.progress, log: j.log || m.log, review: j.review || null } : m)))
      .then((r) => {
        setMaking(null);
        if (key) setPlans((x) => ({ ...x, [key]: "done" }));
        setFresh(r?.renders?.[r.renders.length - 1] || "");
        loadShorts();
      })
      .catch((e) => {
        if (key) setPlans((x) => ({ ...x, [key]: undefined }));
        setMaking((m) => (m?.jobId === jobId ? { ...m, error: /stopped/i.test(e.message) ? "Stopped." : e.message } : m));
        loadShorts();
      });
  };
  // a Short still being made when the page opened (or after a refresh): follow it
  useEffect(() => {
    if (p?.job?.kind === "shorts-make" && !making) follow(p.job.id, "your Short");
  }, [p?.job?.id]);
  const createShort = async (plan, key) => {
    if (making && !making.error) return notice("A Short is already being made for this project. Wait for it or stop it first.");
    setPlans((x) => ({ ...x, [key]: "making" }));
    try {
      const r = await api.post(`/api/signals1/${id}/make-short`, { ...plan, provider: (chatModel[0] || "claude:").split(":")[0] });
      follow(r.jobId, plan.title, key);
      go(`/programs/${programId}/p/${id}/shorts`);
    } catch (e) {
      setPlans((x) => ({ ...x, [key]: "error" }));
      notice(e.message);
    }
  };
  // ---- Graphic Shorts: the graphic videos made (from Ask AI or the Graphic video tab), as cards ----
  const [gvids, setGvids] = useState({ list: [], loading: true });
  const loadGvids = () =>
    api.get(`/api/signals1/${id}/graphic`).then((g) => setGvids({
      loading: false,
      list: (g.renders || []).filter((r) => !r.preview).map((r) => ({
        id: r.id, title: r.title || `Graphic video · ${LAYOUT_INFO[r.layout]?.label || r.layout}`, aspect: r.aspect || "9:16", duration: r.duration, createdAt: r.createdAt, url: `${g.base}${r.file}`,
        made: { ...(r.made || {}), kind: "graphic", layoutName: LAYOUT_INFO[r.layout]?.label || r.layout },
      })),
    })).catch(() => setGvids((x) => ({ ...x, loading: false })));
  useEffect(() => void loadGvids(), [id, tab === "gshorts"]); // again when the tab opens (the Graphic video tab makes them too)
  const deleteGvid = async (rid) => {
    await api.del(`/api/signals1/${id}/graphic/renders/${rid}`);
    await loadGvids();
  };
  // ---- Graphic video from Ask AI: a Short made here, planned and made in one job ----
  const [graphics, setGraphics] = useState({}); // chat graphic card → { state, step, progress, url, error, jobId }
  const putGfx = (key, patch) => setGraphics((x) => ({ ...x, [key]: { ...x[key], ...(typeof patch === "function" ? patch(x[key]) : patch) } }));
  const followGraphic = (jobId, key, stage) => {
    const stop = async () => {
      if (await ask("Stop making this graphic video? What's done so far is thrown away.", { ok: "Stop", danger: true })) api.post(`/api/jobs/${jobId}/stop`, {}).catch(() => {});
    };
    putGfx(key, { state: "making", jobId, stage, step: "Starting…", progress: 0, error: "", onStop: stop });
    waitForJob(jobId, (j) => putGfx(key, { step: j.step, progress: j.progress }))
      .then((r) => (r?.planned ? putGfx(key, { state: "planned", scenes: r.scenes || [], source: r.source }) : (putGfx(key, { state: "done", url: r?.render ? `${r.base}${r.render.file}` : "", scenes: r?.scenes || undefined }), loadGvids())))
      .catch((e) => putGfx(key, (g) => ({ state: stage === "render" && g?.scenes?.length ? "planned" : "error", error: /stopped/i.test(e.message) ? "Stopped." : e.message })));
  };
  // one still being made when the page opened (or after a refresh): its card is gone, so follow it here
  useEffect(() => {
    if (p?.job?.kind === "graphic-make" && !Object.values(graphics).some((g) => g.jobId === p.job.id)) followGraphic(p.job.id, "page");
  }, [p?.job?.id]);
  // stage "plan": the AI plans the scenes and the card shows them; "render": the video from those scenes
  const makeGraphic = async ({ shortId, layout, title, pip, cut, show, bookends, brief, stage = "plan" }, key) => {
    if (Object.values(graphics).some((g) => g.state === "making")) return notice("A graphic video is already being made for this project. Wait for it or stop it first.");
    const now = stage === "render" ? null : await api.get(`/api/signals1/${id}/graphic`).catch(() => null);
    if (SHOW_GRAPHIC_TAB && now?.scenes?.length && !(await ask(`Make a graphic video from "${title || "this Short"}"?`, { ok: "Make it", body: `The Graphic video tab has ${now.scenes.length} scenes now. The AI plans new ones from this Short and they replace them there. Videos already made are kept.` }))) return;
    putGfx(key, { state: "making", stage, step: "Starting…", progress: 0, error: "" });
    try {
      const r = await api.post(`/api/signals1/${id}/make-graphic`, { shortId, layout, pip, cut, show, bookends, brief, stage, provider: (chatModel[0] || "claude:").split(":")[0] });
      followGraphic(r.jobId, key, stage);
    } catch (e) {
      putGfx(key, { state: stage === "render" ? "planned" : "error", error: e.message });
    }
  };
  // the clean-up review: the changes approved go back to the job, which then cuts the video
  const answerReview = async (accept) => {
    await api.post(`/api/signals1/${id}/review`, { accept });
    setMaking((m) => (m ? { ...m, review: null, step: "Applying your review…" } : m));
  };
  const stopMaking = async () => {
    if (!making) return;
    if (making.error) return setMaking(null);
    if (await ask("Stop making this Short? What's done so far is thrown away.", { ok: "Stop", danger: true })) api.post(`/api/jobs/${making.jobId}/stop`, {}).catch(() => {});
  };
  // chapters: saved from Ask AI's chapters card, removed from the Chapters tab
  const [send, setSend] = useState(null); // a request for the chat, from the page
  const askChat = (text) => (setChat(true), setSend({ text }));
  const saveChapters = async (list, style, key) => {
    try {
      const x = await api.put(`/api/signals1/${id}/chapters`, { chapters: list, style, by: String(chatModel || "").split(":")[0] });
      setP((old) => ({ ...old, chapters: x.chapters, chaptersMade: x.chaptersMade }));
      if (key) setPlans((m) => ({ ...m, [key]: "saved" }));
    } catch {
      if (key) setPlans((m) => ({ ...m, [key]: "error" }));
    }
  };
  // by hand, from the Chapters tab (throws when it can't save, for the editor to show)
  const editChapters = async (list) => {
    const x = await api.put(`/api/signals1/${id}/chapters`, { chapters: list, style: p.chaptersMade?.style || "custom", by: "you" });
    setP((old) => ({ ...old, chapters: x.chapters, chaptersMade: x.chaptersMade }));
  };
  const removeChapters = async () => {
    if (!(await ask("Remove this session's chapters? You can make new ones in Ask AI.", { ok: "Remove", danger: true }))) return;
    const x = await api.put(`/api/signals1/${id}/chapters`, { chapters: [] });
    setP((old) => ({ ...old, chapters: x.chapters, chaptersMade: x.chaptersMade }));
  };
  const deleteShort = async (rid) => {
    await api.del(`/api/signals1/${id}/renders/${rid}`);
    await loadShorts();
  };

  const sources = p?.sources || [];
  const source = sources.find((s) => s.id === srcId) || sources[0];
  // the transcript: GFTN's own subtitles for this video, fetched now from the link GFTN signs
  // with the video's (subtitleUrl); the copy saved with the project when GFTN has none
  const videoId = source?.gftn?.videoId || p?.gftn?.videoId || "";
  const [gftnSubs, setGftnSubs] = useState({ for: "", cues: null, state: "idle" }); // state: loading | ok | none | failed
  useEffect(() => {
    if (!videoId) return;
    let live = true;
    setGftnSubs({ for: videoId, cues: null, state: "loading" });
    replayLinks(videoId)
      .then(async ({ subtitleUrl }) => {
        if (!subtitleUrl) return { cues: [], state: "none" };
        const r = await fetch(subtitleUrl);
        if (!r.ok) throw new Error(`Subtitles answered ${r.status}`);
        const got = parseCues(await r.text());
        return { cues: got, state: got.length > 1 ? "ok" : "none" };
      })
      .then((x) => live && setGftnSubs({ for: videoId, ...x }), () => live && setGftnSubs({ for: videoId, cues: null, state: "failed" }));
    return () => (live = false);
  }, [videoId]);
  const saved = useMemo(() => parseCues(source?.srtText ?? p?.srtText), [source, p]);
  const fromGftn = gftnSubs.for === videoId && gftnSubs.state === "ok";
  const cues = fromGftn ? gftnSubs.cues : saved;
  const subsNote = !videoId ? "" : gftnSubs.state === "loading" ? "Getting GFTN's subtitles…" : fromGftn ? "GFTN subtitles" : saved.length ? "Saved transcript (GFTN's subtitles didn't load)" : "";
  const session = p?.agenda?.session || {};
  const people = session.people || [];
  const quotes = useMemo(() => {
    const find = signalMatcher(cues);
    return (p?.short?.quotes || [])
      .filter((q) => q.text && (!q.source || !source || q.source === source.id))
      .map((q, i) => ({ ...q, n: i, t: find(q.text) ?? (sources.length < 2 && Number.isFinite(q.start) ? q.start : null) }));
  }, [p, source, cues]);
  const [order, setOrder] = useState("time"); // "time" | "kind"
  const [only, setOnly] = useState(""); // a kind, "unmatched" or "" for all
  const counts = useMemo(() => ({ all: quotes.length, bold: 0, fresh: 0, insightful: 0, ...Object.fromEntries(KINDS.map((k) => [k, quotes.filter((q) => q.kind === k).length])), unmatched: quotes.filter((q) => q.t == null).length }), [quotes]);
  const byTime = (a, b) => (a.t == null) - (b.t == null) || (a.t ?? 0) - (b.t ?? 0) || a.n - b.n;
  const shownQuotes = quotes.filter((q) => !only || (only === "unmatched" ? q.t == null : q.kind === only)).sort(byTime);
  const groups = order === "kind" ? KINDS.map((k) => [k, shownQuotes.filter((q) => q.kind === k)]).filter(([, l]) => l.length) : [["", shownQuotes]];
  const marks = quotes.filter((q) => q.t != null).map((q) => ({ t: q.t, kind: q.kind, label: `${KIND[q.kind] || "Signal"}: ${q.text.slice(0, 80)}` }));
  const jump = (t) => {
    control.current?.seek(t);
    control.current?.play();
    document.querySelector(".qplayer")?.focus({ preventScroll: true });
    const top = document.querySelector(".qwatch")?.getBoundingClientRect().top;
    if (top < 60 || top > innerHeight * 0.5) window.scrollTo({ top: scrollY + top - 84, behavior: "smooth" });
  };
  const chatSeek = (t) => {
    if (tab === "watch" && control.current) return jump(t);
    pendingSeek.current = t;
    go(`/programs/${programId}/p/${id}`);
  };
  useEffect(() => {
    if (tab !== "watch" || pendingSeek.current == null || !p) return;
    const t = pendingSeek.current;
    pendingSeek.current = null;
    const timer = setTimeout(() => jump(t), 300);
    return () => clearTimeout(timer);
  }, [tab, p]);
  const ev = p?.agenda?.event || {};
  const when = [session.date && new Date(`${session.date}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }), session.start && session.start.slice(0, 5), session.stage].filter(Boolean).join(" · ");

  return (
    <Shell
      kicker={p?.gftn?.eventTitle || ev.title || "Project"}
      title={p ? session.title || p.gftn?.sessionTitle || p.title : error ? "Project" : "Loading…"}
      back={{ href: `/programs/${programId}/projects`, label: "Projects" }}
      side={
        p && chat ? (
          <ChatPanel
            projectId={p.id}
            src={source?.id}
            title={session.title || p.title}
            onSeek={chatSeek}
            onClose={() => setChat(false)}
            chat={chatLog}
            model={chatModel}
            signals={(p.short?.quotes || []).filter((q) => q.text)}
            speakers={people.map((x) => x.name).filter(Boolean)}
            plans={plans}
            onCreate={createShort}
            shorts={shorts.list}
            graphics={graphics}
            onMakeGraphic={makeGraphic}
            onOpenGraphic={() => go(`/programs/${programId}/p/${id}/gshorts`)}
            chapters={p.chapters || []}
            onSaveChapters={saveChapters}
            facts={{
              minutes: (p.duration || 0) / 60,
              speakers: people.filter((x) => x.role !== "moderator").length,
              moderator: people.some((x) => x.role === "moderator"),
              signals: quotes.length,
              matched: quotes.filter((q) => q.t != null).length,
              topics: (p.topics || p.gftn?.topics || []).length,
              lines: cues.length,
            }}
            send={send}
            onSent={() => setSend(null)}
            onOpenShorts={() => go(`/programs/${programId}/p/${id}/shorts`)}
          />
        ) : null
      }
    >
      {error && (
        <div className="portalerror" role="alert">
          {error} <button className="ghost sm" onClick={load}>Try again</button>
        </div>
      )}
      {p && (
        <>
          {when && <p className="portalnote">{when}</p>}
          <nav className="gqtabs" aria-label="Project">
            {[
              ["watch", "Watch", "play", `/programs/${programId}/p/${id}`],
              ["shorts", "Shorts", "film", `/programs/${programId}/p/${id}/shorts`, making && !making.error ? (making.review ? "Review" : "…") : shorts.list.length || ""],
              ["gshorts", "Graphic Shorts", "image", `/programs/${programId}/p/${id}/gshorts`, Object.values(graphics).some((g) => g.state === "making") ? "…" : gvids.list.length || ""],
              SHOW_GRAPHIC_TAB && ["graphic", "Graphic video", "sparkle", `/programs/${programId}/p/${id}/graphic`],
              ["settings", "Settings", "gear", `/programs/${programId}/p/${id}/settings`],
            ].filter(Boolean).map(([k, label, icon, href, n]) => (
              <a key={k} href={href} className={tab === k ? "on" : ""} aria-current={tab === k ? "page" : undefined}>
                <Icon name={icon} size={15} /> {label}
                {n !== undefined && n !== "" && <span className="gqtabn">{n}</span>}
              </a>
            ))}
            {!chat && (
              <button type="button" className="qaskbtn" onClick={() => setChat(true)}>
                <Icon name="chat" size={15} /> Ask AI
              </button>
            )}
          </nav>
        </>
      )}
      {p && tab === "shorts" && (
        <ProjectShorts shorts={shorts.list} loading={shorts.loading} making={making} fresh={fresh} onStop={stopMaking} onReview={answerReview} onDelete={deleteShort} onAsk={() => setChat(true)} onGraphic={(s) => askChat(`Make a graphic video from the Short "${s.title || "Short"}" (${s.aspect}).`)} />
      )}
      {p && tab === "gshorts" && (
        <ProjectShorts shorts={gvids.list} loading={gvids.loading} onDelete={deleteGvid} onAsk={() => askChat("Make a graphic video from a Short.")} noun="graphic video" icon="image"
          empty={{ title: "No graphic videos yet", text: shorts.list.length ? "A graphic video is a Short turned into animated scenes. Ask AI makes one from a Short: pick the Short, the layout and what's on screen, or describe the slides yourself." : "A graphic video is made from a Short, so make a Short first (in Ask AI), then turn it into a graphic video." }} />
      )}
      {p && tab === "graphic" && <ProjectGraphic id={id} p={p} provider={(chatModel[0] || "claude:").split(":")[0]} />}
      {p && tab === "settings" && <ProgramSettings id={programId} event={{ title: p.gftn?.eventTitle || ev.title }} project={id} />}
      {p && tab === "watch" && (
        <>
          {sources.length > 1 && (
            <div className="gqseg qsrcs" role="radiogroup" aria-label="Video">
              {sources.map((s) => (
                <button key={s.id} type="button" role="radio" aria-checked={s.id === source?.id} className={s.id === source?.id ? "on" : ""} onClick={() => setSrcId(s.id)}>{s.title}</button>
              ))}
            </div>
          )}
          <section className="qwatch">
            <Player
              key={source?.id}
              src={`/api/signals1/${p.id}/video${source ? `?src=${source.id}` : ""}`}
              poster={p.gftn?.videoId ? `/api/gftn/thumbs/${p.gftn.videoId}` : ""}
              cues={cues}
              marks={marks}
              chapters={p.chapters || []}
              control={control}
              onTime={setNow}
            />
            <Transcript
              cues={cues}
              now={now}
              onPick={jump}
              note={subsNote}
              chapters={p.chapters || []}
              chaptersMade={p.chaptersMade}
              onShortOf={(c, i) => askChat(`Make a Short of chapter ${i + 1}, "${c.title}" (${clock(c.start)}–${clock(c.end)}).`)}
              onRedoChapters={() => (setChat(true), setSend({ form: "chapters" }))}
              onRemoveChapters={removeChapters}
              onEditChapters={editChapters}
              duration={p.duration}
              thumb={(t) => `/api/signals1/${p.id}/thumb?t=${t.toFixed(1)}${source ? `&src=${source.id}` : ""}`} />
          </section>

          <section className="qsect">
            <header>
              <h2><Icon name="user" size={18} /> Speakers {people.length > 0 && <span className="qcount">{people.length}</span>}</h2>
            </header>
            {people.length ? (
              <div className="qpeople">
                {people.map((x, i) => (
                  <article key={i} className="qperson">
                    <span className="qface"><Face src={x.image || x.photo} name={x.name} /></span>
                    <div>
                      <b>{x.name}</b>
                      {x.title && <span>{x.title}</span>}
                      {x.org && <small>{x.org}</small>}
                      {/moderator/i.test(x.role || "") && <em className="qrole">Moderator</em>}
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <p className="portalnote">GFTN lists no speakers for this session.</p>
            )}
          </section>

          <section className="qsect">
            <header className="qsighead">
              <h2><SignalsPulse width={34} /> Signals <span className="qcount">{counts.all}</span></h2>
              {quotes.length > 0 && (
                <div className="qsigtools">
                  <div className="qsigfilter" role="group" aria-label="Show">
                    <button type="button" className={!only ? "on" : ""} aria-pressed={!only} onClick={() => setOnly("")}>All <b>{counts.all}</b></button>
                    {KINDS.map((k) => (
                      <button key={k} type="button" className={`K-${k}${only === k ? " on" : ""}`} aria-pressed={only === k} disabled={!counts[k]} onClick={() => setOnly(only === k ? "" : k)}>
                        <i /> {KIND[k]} <b>{counts[k]}</b>
                      </button>
                    ))}
                    {counts.unmatched > 0 && (
                      <button type="button" className={`K-unmatched${only === "unmatched" ? " on" : ""}`} aria-pressed={only === "unmatched"} onClick={() => setOnly(only === "unmatched" ? "" : "unmatched")}>
                        <i /> Not matched <b>{counts.unmatched}</b>
                      </button>
                    )}
                  </div>
                  <div className="gqseg" role="radiogroup" aria-label="Sort">
                    <button type="button" role="radio" aria-checked={order === "time"} className={order === "time" ? "on" : ""} onClick={() => setOrder("time")}>By time</button>
                    <button type="button" role="radio" aria-checked={order === "kind"} className={order === "kind" ? "on" : ""} onClick={() => setOrder("kind")}>By kind</button>
                  </div>
                </div>
              )}
            </header>
            {!quotes.length && <p className="portalnote">This session has no Signals on GFTN.</p>}
            {groups.map(([k, list]) => (
              <div key={k || "all"} className="qsiggroup">
                {k && <h3 className={`qsiggrouphead K-${k}`}><i /> {KIND[k]} <span>{list.length}</span></h3>}
                <div className="qsignals">
                  {list.map((q) => (
                    <article key={q.id || q.n} className={`qsignal K-${q.kind}${q.t == null ? " unmatched" : ""}`}>
                      <div className="qsigtop">
                        <span className="qkind">{KIND[q.kind] || "Signal"}</span>
                        {q.t != null ? (
                          <button type="button" className="qsigtime" onClick={() => jump(q.t)} aria-label={`Play this Signal at ${clock(q.t)}`}>
                            <Icon name="play" size={11} /> {clock(q.t)}
                          </button>
                        ) : (
                          <span className="qnomatch" title="These words weren't found in the transcript, so the time isn't known.">Not matched</span>
                        )}
                      </div>
                      <p><Icon name="quote" size={16} /> {q.text}</p>
                      {q.speaker && <footer><span>{q.speaker}</span></footer>}
                    </article>
                  ))}
                </div>
              </div>
            ))}
            {quotes.length > 0 && !shownQuotes.length && <p className="portalnote">No Signals of this kind.</p>}
          </section>
        </>
      )}
      {!p && !error && <div className="qwatch gqskel" aria-hidden="true"><div className="qplayer" /><div className="qtrans" /></div>}
    </Shell>
  );
}
