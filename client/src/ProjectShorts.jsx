// The project's Shorts tab: every Short made for it (newest first), each with a small player of
// its own (no native controls), what it was made from, Download and Delete; and, while one is
// being made, its progress with Stop.
import { ask } from "./dialog.jsx";
import { useEffect, useRef, useState } from "react";
import CleanReview from "./CleanReview.jsx";
import Icon from "./Icon.jsx";

const KIND = { speaker: "Speaker", summary: "Summary", signals: "Signals", topic: "Topic", chapter: "Chapter", narrative: "Narrative", insights: "Boldest statements", graphic: "Graphic" };
const BY = { claude: "Claude", grok: "Grok" };
const clock = (s) => {
  s = Math.max(0, Math.round(s || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const when = (iso) => {
  const d = new Date(iso);
  return isNaN(d) ? "" : d.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};

function ShortPlayer({ url, aspect }) {
  const v = useRef(null);
  const box = useRef(null);
  const [playing, setPlaying] = useState(false);
  const [full, setFull] = useState(false);
  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === box.current);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  // the whole player goes full screen (our own bar stays), with F or a double-click too
  const fullScreen = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else box.current?.requestFullscreen?.().catch(() => {});
  };
  const [t, setT] = useState(0);
  const [len, setLen] = useState(0);
  const toggle = () => {
    const el = v.current;
    if (!el) return;
    if (el.paused) el.play().catch(() => {});
    else el.pause();
  };
  const seek = (e) => {
    const el = v.current;
    const r = e.currentTarget.getBoundingClientRect();
    if (el && len) el.currentTime = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * len;
  };
  return (
    <div
      ref={box}
      className={`qshortplayer${playing ? " playing" : ""}${full ? " full" : ""}`}
      data-aspect={aspect}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === "f" || e.key === "F") fullScreen();
        else if (e.key === " " && e.target === e.currentTarget) (e.preventDefault(), toggle());
      }}
    >
      <video
        ref={v}
        src={`${url}#t=0.5`}
        preload="metadata"
        playsInline
        onClick={toggle}
        onDoubleClick={fullScreen}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onTimeUpdate={(e) => setT(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => setLen(e.currentTarget.duration || 0)}
        onContextMenu={(e) => e.preventDefault()}
      />
      {!playing && (
        <button type="button" className="qshortbig" onClick={toggle} aria-label="Play">
          <Icon name="play" size={22} />
        </button>
      )}
      <div className="qshortbar">
        <button type="button" onClick={toggle} aria-label={playing ? "Pause" : "Play"}>
          <Icon name={playing ? "pause" : "play"} size={13} />
        </button>
        <div className="qshortseek" onClick={seek} role="slider" aria-label="Seek" aria-valuemin={0} aria-valuemax={Math.round(len)} aria-valuenow={Math.round(t)} tabIndex={0}>
          <i style={{ width: `${len ? (t / len) * 100 : 0}%` }} />
        </div>
        <small>{clock(t)} / {clock(len)}</small>
        <button type="button" onClick={fullScreen} title={full ? "Exit full screen (F)" : "Full screen (F)"} aria-label={full ? "Exit full screen" : "Full screen"}>
          <Icon name={full ? "shrink" : "expand"} size={13} />
        </button>
      </div>
    </div>
  );
}

// what the job has done so far, as it happens: open or closed (open stays open between visits)
let stepsOpen = false;
function Steps({ log = [], live }) {
  const [open, setOpen] = useState(stepsOpen);
  const box = useRef(null);
  useEffect(() => {
    const el = box.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 60) el.scrollTop = el.scrollHeight;
  }, [log.length, open]);
  if (!log.length) return null;
  return (
    <div className={`qsteps${open ? " open" : ""}`}>
      <button type="button" className="qstepsbtn" aria-expanded={open} onClick={() => setOpen((o) => (stepsOpen = !o))}>
        <Icon name="chevdown" size={13} /> {open ? "Hide steps" : "Show steps"} <span>{log.length}</span>
      </button>
      {open && (
        <ol className="qstepslist" ref={box}>
          {log.map((line, i) => (
            <li key={i} className={`${/^⚠/.test(line) ? "warn" : ""}${live && i === log.length - 1 ? " now" : ""}`}>
              {live && i === log.length - 1 ? <span className="qloader" aria-hidden="true" /> : <Icon name={/^⚠/.test(line) ? "alert" : "check"} size={11} />}
              <span>{line.replace(/^⚠\s*/, "")}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

// The list of videos made for this project, as cards: the Shorts tab, and (the same cards) the
// Graphic Shorts tab. noun / empty: the words for the kind of video.
const SHORT_EMPTY = { title: "No Shorts yet", text: "Tell Ask AI what you want — the best Signals, a summary, a speaker, a length and shape — then press Create Short on its plan." };
export default function ProjectShorts({ shorts, loading, making, onStop, onDelete, onAsk, onReview, onGraphic, fresh, noun = "Short", empty = SHORT_EMPTY, icon = "film" }) {
  const [busy, setBusy] = useState("");
  async function remove(s) {
    if (!(await ask(`Delete "${s.title || `this ${noun}`}" (${s.aspect})? The video file is removed and can't be brought back.`, { ok: "Delete", danger: true }))) return;
    setBusy(s.id);
    try {
      await onDelete(s.id);
    } finally {
      setBusy("");
    }
  }
  return (
    <div className="qshorts">
      {making && (
        <section className={`qmaking${making.error ? " err" : ""}`} aria-live="polite">
          <span className="qmakingmark" aria-hidden="true"><Icon name={making.error ? "x" : "film"} size={18} /></span>
          <div className="qmakingtext">
            <b>{making.error ? "Couldn't make the Short" : `Making “${making.title || "your Short"}”`}</b>
            <small>{making.error || making.step || "Starting…"}</small>
            {!making.error && (
              <div className="qmakingbar"><i style={{ width: `${Math.round((making.progress || 0) * 100)}%` }} /></div>
            )}
            <Steps log={making.log} live={!making.error && !making.review} />
          </div>
          {making.error ? (
            <button type="button" className="ghost sm" onClick={onStop}>Close</button>
          ) : (
            <button type="button" className="ghost sm" onClick={onStop}>Stop</button>
          )}
        </section>
      )}

      {making?.review && !making.error && <CleanReview key={making.jobId} review={making.review} onSubmit={onReview} />}

      {!shorts.length && !making && (
        <div className="qshortsnone">
          <Icon name={icon} size={28} />
          <b>{loading ? `Loading the ${noun}s…` : empty.title}</b>
          {!loading && (
            <>
              <p>{empty.text}</p>
              <button type="button" onClick={onAsk}><Icon name="chat" size={15} /> Open Ask AI</button>
            </>
          )}
        </div>
      )}

      {shorts.length > 0 && (
        <div className="qshortgrid">
          {shorts.map((s) => (
            <article key={s.id} className={`qshort${s.id === fresh ? " fresh" : ""}`}>
              <ShortPlayer url={s.url} aspect={s.aspect} />
              <div className="qshortinfo">
                <b title={s.title}>{s.title || "Short"}</b>
                <div className="qshorttags">
                  <span>{s.aspect}</span>
                  {s.duration > 0 && <span>{clock(s.duration)}</span>}
                  {s.made?.kind && <span className="k">{KIND[s.made.kind] || s.made.kind}</span>}
                </div>
                {(() => {
                  const m = s.made || {};
                  const about = m.kind === "speaker" ? m.speaker : m.kind === "topic" ? m.topic : m.kind === "chapter" && m.from != null ? `${clock(m.from)}–${clock(m.to)}` : m.kind === "graphic" ? m.layoutName : "";
                  const line = [about, m.focus || (m.brief && `“${m.brief}”`)].filter(Boolean).join(" · ");
                  return line ? <p className="qshortfocus">{line}</p> : null;
                })()}
                <small>{[when(s.createdAt), s.made?.by && `planned by ${BY[s.made.by] || s.made.by}`].filter(Boolean).join(" · ")}</small>
                <div className="qshortacts">
                  <a className="btnlike" href={s.url} download={`${(s.title || "short").replace(/[^\w-]+/g, "-").slice(0, 60)}-${s.aspect.replace(":", "x")}.mp4`}>
                    <Icon name="download" size={14} /> Download
                  </a>
                  {onGraphic && (
                    <button type="button" className="ghost sm qshortgfx" title="Make a graphic video from this Short, in Ask AI" onClick={() => onGraphic(s)}>
                      <Icon name="sparkle" size={14} /> Graphic
                    </button>
                  )}
                  <button type="button" className="iconbtn" title="Delete" aria-label={`Delete ${s.title || noun}`} disabled={busy === s.id} onClick={() => remove(s)}>
                    <Icon name="trash" size={14} />
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
