import { ask } from "./dialog.jsx";
import { useEffect, useRef, useState } from "react";
import { api, fmt, waitForJob } from "./api.js";
import Icon from "./Icon.jsx";
import { getItem, setItem } from "./store.js";
import { EnginePicker, JobStatus, MovieSource } from "./App.jsx";
import { Chapters, ytTime } from "./Chapters.jsx";
import { Transcript } from "./Transcript.jsx";
import { toSrt } from "./subs.js";

// YouTube chapters for a full video (your own upload), separate from recaps:
// 1. add the video, 2. give it a transcript (subtitles file or Whisper),
// 3. the AI finds the chapters, 4. watch, edit, copy them for YouTube.

const LANGS = [
  ["", "Detect automatically"],
  ["en", "English"],
  ["ta", "Tamil"],
  ["hi", "Hindi"],
  ["te", "Telugu"],
  ["ml", "Malayalam"],
  ["kn", "Kannada"],
];

export function ChapterStudio({ cfg, setCfg, engines, ollama, whisper, setError, setNotice }) {
  const [projects, setProjects] = useState([]);
  const [openId, setOpenId] = useState(() => getItem("chapters.open") || null);
  const refresh = () => api.get("/api/chapters").then(setProjects).catch(() => {});
  useEffect(() => {
    refresh();
  }, [openId]);
  useEffect(() => {
    setItem("chapters.open", openId || null);
  }, [openId]);

  async function create(m) {
    if (!m) return;
    try {
      const p = await api.post("/api/chapters", { path: m.path, name: m.name });
      setOpenId(p.id);
    } catch (e) {
      setError(e.message);
    }
  }
  async function remove(p) {
    if (!(await ask(`Delete the chapters for “${p.title}”? The video file itself is kept.`, { ok: "Delete", danger: true }))) return;
    await api.del(`/api/chapters/${p.id}`).catch((e) => setError(e.message));
    if (openId === p.id) setOpenId(null);
    refresh();
  }

  if (openId) {
    return (
      <Project
        key={openId}
        id={openId}
        onClose={() => setOpenId(null)}
        onGone={() => setOpenId(null)}
        cfg={cfg}
        setCfg={setCfg}
        engines={engines}
        ollama={ollama}
        whisper={whisper}
        setError={setError}
        setNotice={setNotice}
      />
    );
  }

  return (
    <>
      <MovieSource
        movie={null}
        setMovie={create}
        meta={{ title: "x" }}
        setMeta={() => {}}
        setError={setError}
        heading="Your video"
        what="video"
      />
      <div className="card">
        <h3>Your chaptered videos</h3>
        {projects.length === 0 ? (
          <p className="hint">Videos you add appear here, so you can come back and edit their chapters.</p>
        ) : (
          <ul className="chprojects">
            {projects.map((p) => (
              <li key={p.id}>
                <button className="chproj" onClick={() => setOpenId(p.id)}>
                  <b>{p.title}</b>
                  <span>{fmt(p.duration)} · {p.count ? `${p.count} chapters` : "no chapters yet"}</span>
                </button>
                <button className="iconbtn danger" onClick={() => remove(p)} title="Delete these chapters"><Icon name="trash" /></button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

function Project({ id, onClose, onGone, cfg, setCfg, engines, ollama, whisper, setError, setNotice }) {
  const [p, setP] = useState(null);
  const [srtText, setSrtText] = useState("");
  const [job, setJob] = useState(null);
  const [busy, setBusy] = useState("");
  const [lang, setLang] = useState("");
  const [count, setCount] = useState("");
  const [tab, setTab] = useState("chapters");
  const [title, setTitle] = useState("");
  const videoRef = useRef(null);

  async function load() {
    try {
      const x = await api.get(`/api/chapters/${id}`);
      setP(x);
      setTitle(x.title);
      setSrtText(x.transcript ? (await api.get(`/api/chapters/${id}/transcript`)).text : "");
      return x;
    } catch (e) {
      setError(e.message);
      if (/gone/.test(e.message)) onGone(); // deleted; a server restart only needs a retry
    }
  }
  useEffect(() => {
    // A Whisper or AI job still running (page reloaded): follow it again.
    load().then(async (x) => {
      if (!x?.job) return;
      const j = await api.job(x.job).catch(() => null);
      if (j) follow(j.kind === "chapters-ai" ? "ai" : "transcribe", Promise.resolve({ jobId: x.job }));
    });
  }, [id]);

  const runJob = (kind, url, body) => follow(kind, api.post(url, body));
  async function follow(kind, started) {
    setError("");
    setBusy(kind);
    setJob({ step: "Starting", progress: 0, log: [] });
    try {
      const { jobId } = await started;
      await waitForJob(jobId, setJob);
      await load();
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy("");
      setJob(null);
    }
  }
  async function pickSubs(f) {
    try {
      setError("");
      const text = toSrt(f.name, await f.text());
      setP(await api.put(`/api/chapters/${id}/transcript`, { name: f.name, text }));
      setSrtText(text);
    } catch (e) {
      setError(e.message);
    }
  }
  const transcribe = () => runJob("transcribe", `/api/chapters/${id}/transcribe`, { language: lang });
  async function generate() {
    if (p.chapters.length && !(await ask("Replace the current chapters with new ones from the AI?", { ok: "Replace" }))) return;
    const ok = await runJob("ai", `/api/chapters/${id}/generate`, { engine: cfg.engine, ollamaModel: cfg.ollamaModel, count: count || undefined });
    if (ok) {
      setTab("chapters");
      setNotice("Chapters ready. Check them while you watch, then Copy for YouTube.");
    }
  }
  async function saveChapters(list) {
    const x = await api.put(`/api/chapters/${id}/chapters`, { chapters: list });
    setP(x);
    return x.chapters;
  }
  async function rename() {
    if (title.trim() && title !== p.title) setP(await api.patch(`/api/chapters/${id}`, { title }).catch((e) => (setError(e.message), p)));
  }
  const seek = (t) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = t;
    v.play().catch(() => {});
  };

  if (!p) return <p className="hint">Loading…</p>;
  const whisperOk = whisper.installed && whisper.model;

  return (
    <>
      <div className="chtop">
        <button className="ghost sm" onClick={onClose}>← All videos</button>
        <input className="chname" value={title} onChange={(e) => setTitle(e.target.value)} onBlur={rename} onKeyDown={(e) => e.key === "Enter" && e.target.blur()} />
        <span className="muted">{fmt(p.duration)} · {p.width}×{p.height}</span>
      </div>
      {!p.videoOk && <p className="hint warn">The video file has moved or been deleted ({p.videoPath}). Add it again to keep editing.</p>}

      <section className="card chstep">
        <div className="chstephead">
          <h3><span className="snum">1</span> Transcript</h3>
          {p.transcript ? (
            <span className="pill ok"><Icon name="check" /> {p.transcript.name} · {p.transcript.lines} lines</span>
          ) : (
            <span className="hint">What is said in the video, with times. The AI uses it to find where each topic starts.</span>
          )}
        </div>
        <div className="row wrap">
          <label className={`btn ghost sm${busy ? " disabled" : ""}`}>
            <Icon name="folder" /> {p.transcript ? "Use another file…" : "Subtitles file (.srt, .vtt, .txt)…"}
            <input type="file" accept=".srt,.vtt,.txt,text/vtt,text/plain" hidden disabled={!!busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) pickSubs(f); }} />
          </label>
          <span className="or">or</span>
          <select value={lang} onChange={(e) => setLang(e.target.value)} disabled={!!busy} title="Language spoken in the video">
            {LANGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <button className="ghost sm" onClick={transcribe} disabled={!!busy || !whisperOk || !p.videoOk}>
            <Icon name="wand" /> {busy === "transcribe" ? "Making transcript…" : p.transcript ? "Make again with Whisper" : "Make with Whisper"}
          </button>
          <span className="hint">{!whisperOk ? "Whisper isn't set up yet (Models in the sidebar)." : "Whisper runs on this Mac, roughly a quarter of the video's length."}</span>
        </div>
        {busy === "transcribe" && job && <JobStatus job={job} />}
      </section>

      <section className="card chstep">
        <div className="chstephead">
          <h3><span className="snum">2</span> Chapters with AI</h3>
          <span className="hint">Pick the AI that reads the transcript and names the chapters.</span>
        </div>
        <EnginePicker cfg={cfg} setCfg={setCfg} engines={engines} ollama={ollama} meta={{}} exclude={["chat"]} />
        <div className="row wrap chgo">
          <select value={count} onChange={(e) => setCount(e.target.value)} disabled={!!busy} title="How many chapters">
            <option value="">Chapters: AI decides</option>
            {[5, 8, 10, 12, 15, 20, 25].map((n) => <option key={n} value={n}>{n} chapters</option>)}
          </select>
          <button className="sm" onClick={generate} disabled={!!busy || !p.transcript}>
            <Icon name="sparkle" /> {busy === "ai" ? "Finding chapters…" : p.chapters.length ? "Find chapters again" : "Find chapters"}
          </button>
          {!p.transcript && <span className="hint">Add a transcript first.</span>}
        </div>
        {busy === "ai" && job && <JobStatus job={job} />}
      </section>

      <div className="watch">
        <div className="player">
          <div className="out big">
            <video ref={videoRef} src={`/api/chapters/${id}/video`} controls preload="metadata" />
          </div>
          {p.chapters.length > 0 && <NowPlaying chapters={p.chapters} total={p.duration} videoRef={videoRef} onSeek={seek} />}
        </div>
        <aside className="chapters side">
          <div className="sideinner">
            <div className="chtabs" role="tablist">
              <span className="sidetitle">In this video</span>
              <button role="tab" aria-selected={tab === "chapters"} className={tab === "chapters" ? "on" : ""} onClick={() => setTab("chapters")}>Chapters</button>
              <button role="tab" aria-selected={tab === "transcript"} className={tab === "transcript" ? "on" : ""} onClick={() => setTab("transcript")}>Transcript</button>
            </div>
            {tab === "chapters" ? (
              p.chapters.length ? (
                <Chapters chapters={p.chapters} base={p.base} total={p.duration} videoRef={videoRef} onSave={saveChapters} title={p.title} />
              ) : (
                <p className="hint trempty">{p.transcript ? "Click Find chapters and the AI will split the video into chapters." : "Add a transcript, then let the AI find the chapters."}</p>
              )
            ) : (
              <Transcript srtText={srtText} chapters={p.chapters} videoRef={videoRef} onSeek={seek} />
            )}
          </div>
        </aside>
      </div>
    </>
  );
}

// Under the player: a chapter bar like YouTube's (one segment per chapter, the playing one
// filling up; click anywhere to jump there) and the chapter now playing with previous / next.
function NowPlaying({ chapters, total, videoRef, onSeek }) {
  const [t, setT] = useState(0);
  const [hover, setHover] = useState(null);
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const on = () => setT(v.currentTime);
    v.addEventListener("timeupdate", on);
    v.addEventListener("seeked", on);
    return () => {
      v.removeEventListener("timeupdate", on);
      v.removeEventListener("seeked", on);
    };
  }, [videoRef]);
  const list = [...chapters].sort((a, b) => a.start - b.start);
  let k = 0;
  list.forEach((c, i) => t >= c.start && (k = i));
  const end = (i) => list[i + 1]?.start ?? total;
  const cur = list[k];
  const at = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(total, ((e.clientX - r.left) / r.width) * total));
  };
  const hoverCh = hover == null ? null : list.findLast((c) => c.start <= hover);
  return (
    <div className="nowplaying">
      <div className="chbar" onClick={(e) => onSeek(at(e))} onMouseMove={(e) => setHover(at(e))} onMouseLeave={() => setHover(null)}>
        {list.map((c, i) => {
          const w = ((end(i) - c.start) / total) * 100;
          const fill = i < k ? 100 : i > k ? 0 : ((t - c.start) / (end(i) - c.start)) * 100;
          return (
            <span key={c.start} className={`seg${i === k ? " on" : ""}`} style={{ width: `${w}%` }}>
              <span style={{ width: `${Math.max(0, Math.min(100, fill))}%` }} />
            </span>
          );
        })}
        {hoverCh && (
          <span className="chtip" style={{ left: `${(hover / total) * 100}%` }}>
            <b>{ytTime(hover)}</b> {hoverCh.title}
          </span>
        )}
      </div>
      <div className="nprow">
        <button className="iconbtn" onClick={() => onSeek(list[Math.max(0, k - 1)].start)} disabled={k === 0} title="Previous chapter"><Icon name="prev" /></button>
        <div className="npinfo">
          <span className="muted">Chapter {k + 1} of {list.length} · {ytTime(cur.start)}–{ytTime(end(k))}</span>
          <b>{cur.title}</b>
        </div>
        <button className="iconbtn" onClick={() => onSeek(list[Math.min(list.length - 1, k + 1)].start)} disabled={k === list.length - 1} title="Next chapter"><Icon name="next" /></button>
      </div>
    </div>
  );
}
