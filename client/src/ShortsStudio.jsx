import { ask, choose, askText } from "./dialog.jsx";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, fmt, waitForJob } from "./api.js";
import Icon from "./Icon.jsx";
import { useOpenId } from "./route.js";
import { EnginePicker, JobStatus, MovieSource } from "./App.jsx";
import { toSrt } from "./subs.js";
import { CardEditor, TemplateGallery, cardFromTemplate } from "./CardCanvas.jsx";

// The canvas card editor (CardCanvas.jsx) is switched off for now: start/end cards use the
// simple form below. Set this and CANVAS_CARDS in server/card-templates.js to true to bring
// the canvas, its designs and saved templates back.
const CANVAS_CARDS = false;

// Shorts v2: a vertical Short cut from a full video (talk, pitch, panel, interview).
//   [cards before] → [clips from the video] → [cards after]
// Each clip keeps its own sound or gets a voice-over; captions and a BBC-style name strap
// go on top. Everything is saved on the Mac (workspace/shorts/<id>/), not in the browser:
// the only thing the page remembers is which project is open, in the address (/shorts/<id>).

const LANGS = [
  ["", "Detect automatically"],
  ["en", "English"],
  ["ta", "Tamil"],
  ["hi", "Hindi"],
  ["te", "Telugu"],
  ["ml", "Malayalam"],
  ["kn", "Kannada"],
];
const LENGTHS = [20, 30, 45, 60, 90];
const mmss = (t) => {
  const s = Math.max(0, t || 0);
  const m = Math.floor(s / 60);
  const r = (s - m * 60).toFixed(1).padStart(4, "0");
  return `${m}:${r}`;
};
const parseTime = (t) => {
  const p = String(t).trim().split(":").map(Number);
  if (!p.length || p.some((n) => !Number.isFinite(n))) return NaN;
  return p.reduce((a, n) => a * 60 + n, 0);
};
const newId = () => Math.random().toString(16).slice(2, 10);


export function ShortsStudio({ cfg, setCfg, engines, ollama, whisper, setError, setNotice }) {
  const [projects, setProjects] = useState([]);
  const [openId, setOpenId] = useOpenId("shorts");
  const refresh = () => api.get("/api/shorts").then(setProjects).catch(() => {});
  useEffect(() => {
    refresh();
  }, [openId]);

  async function create(m) {
    if (!m) return;
    try {
      const p = await api.post("/api/shorts", { path: m.path, name: m.name });
      setOpenId(p.id);
    } catch (e) {
      setError(e.message);
    }
  }
  async function remove(p) {
    if (!(await ask(`Delete the Shorts project “${p.title}” and its rendered Shorts? The source video is kept.`, { ok: "Delete", danger: true }))) return;
    await api.del(`/api/shorts/${p.id}`).catch((e) => setError(e.message));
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
      <MovieSource movie={null} setMovie={create} meta={{ title: "x" }} setMeta={() => {}} setError={setError} heading="Your video" what="video" />
      <div className="card">
        <h3>Your Shorts projects</h3>
        {projects.length === 0 ? (
          <p className="hint">Add a talk, pitch, panel or interview above. Each video becomes a project you can come back to.</p>
        ) : (
          <ul className="chprojects">
            {projects.map((p) => (
              <li key={p.id}>
                <button className="chproj" onClick={() => setOpenId(p.id)}>
                  <b>{p.title}</b>
                  <span>
                    {fmt(p.duration)} · {p.clips ? `${p.clips} clip${p.clips > 1 ? "s" : ""}` : "no clips yet"}
                    {p.renders ? ` · ${p.renders} Short${p.renders > 1 ? "s" : ""} made` : ""}
                  </span>
                </button>
                <button className="iconbtn danger" onClick={() => remove(p)} title="Delete this project"><Icon name="trash" /></button>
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
  const [short, setShortRaw] = useState(null);
  const [saved, setSaved] = useState("saved");
  const [job, setJob] = useState(null);
  const [busy, setBusy] = useState("");
  const [lang, setLang] = useState("");
  const [seconds, setSeconds] = useState(45);
  const [focus, setFocus] = useState("");
  const [mode, setMode] = useState("insights"); // "insights": bold, fresh statements; "summary": the key points in order
  const [topicIds, setTopicIds] = useState([]); // chosen topics to cut from (none = the whole video)
  const [title, setTitle] = useState("");
  const [voices, setVoices] = useState({});
  const [cues, setCues] = useState([]); // transcript lines [start, end, text]: what each clip says
  useEffect(() => {
    if (!p?.transcript) return setCues([]);
    api.get(`/api/shorts/${id}/cues`).then(setCues).catch(() => setCues([]));
  }, [id, p?.transcript?.name, p?.transcript?.lines]);
  const [templates, setTemplates] = useState([]);
  const loadTemplates = () => api.get("/api/shorts-templates").then(setTemplates).catch(() => {});
  const videoRef = useRef(null);
  const saveTimer = useRef(null);
  const latest = useRef(null);
  const stopAt = useRef(null);

  async function load() {
    try {
      const x = await api.get(`/api/shorts/${id}`);
      setP(x);
      setTitle(x.title);
      setShortRaw(x.short);
      return x;
    } catch (e) {
      setError(e.message);
      if (/gone/.test(e.message)) onGone();
    }
  }
  useEffect(() => {
    api.get("/api/voices").then(setVoices).catch(() => {});
    if (CANVAS_CARDS) loadTemplates();
    load().then((x) => {
      if (x?.job) follow({ "shorts-draft": "draft", "shorts-render": "render" }[x.job.kind] || "transcribe", Promise.resolve({ jobId: x.job.id }));
    });
    return () => {
      // left with Back or a link just after a change: save it now
      if (saveTimer.current && latest.current) api.put(`/api/shorts/${id}/short`, { short: latest.current }).catch(() => {});
      clearTimeout(saveTimer.current);
    };
  }, [id]);

  // Every change is saved to disk (debounced); nothing is kept in the browser.
  // Takes a new edit, or a function of the latest one (so changes made at the same moment,
  // e.g. two cards updating together, never overwrite each other).
  function setShort(next) {
    setShortRaw((prev) => (latest.current = typeof next === "function" ? next(prev) : next));
    setSaved("saving");
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      saveTimer.current = null;
      try {
        const x = await api.put(`/api/shorts/${id}/short`, { short: latest.current });
        setP(x);
        setSaved("saved");
      } catch (e) {
        setSaved("error");
        setError(e.message);
      }
    }, 600);
  }
  async function flush() {
    clearTimeout(saveTimer.current);
    saveTimer.current = null;
    if (saved !== "saved" && (latest.current || short)) {
      const x = await api.put(`/api/shorts/${id}/short`, { short: latest.current || short });
      setP(x);
      setSaved("saved");
    }
  }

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
  const runJob = async (kind, url, body) => {
    await flush();
    return follow(kind, api.post(url, body));
  };

  async function pickSubs(f) {
    try {
      setError("");
      const text = toSrt(f.name, await f.text());
      setP(await api.put(`/api/shorts/${id}/transcript`, { name: f.name, text }));
    } catch (e) {
      setError(e.message);
    }
  }
  async function draft() {
    if (short.segments.length && !(await ask("Replace the current clips and card text with the AI's picks? Logos and pictures you added are kept.", { ok: "Replace" }))) return;
    const ok = await runJob("draft", `/api/shorts/${id}/draft`, { engine: cfg.engine, ollamaModel: cfg.ollamaModel, seconds, focus, mode, topicIds: topicIds.filter((t) => p.topics?.some((x) => x.id === t)) });
    if (ok) setNotice("The AI picked the moments. Check each clip, then make the Short.");
  }
  async function render() {
    const ok = await runJob("render", `/api/shorts/${id}/render`, {});
    if (ok) setNotice("Your Short is ready below.");
  }
  async function rename() {
    if (title.trim() && title !== p.title) setP(await api.patch(`/api/shorts/${id}`, { title }).catch((e) => (setError(e.message), p)));
  }
  async function upload(file) {
    if (!file) return "";
    if (file.size > 15 * 1024 * 1024) {
      setError("That file is over 15 MB. Use a smaller one.");
      return "";
    }
    const data = await new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = rej;
      r.readAsDataURL(file);
    });
    try {
      return (await api.post(`/api/shorts/${id}/asset`, { name: file.name, data })).path;
    } catch (e) {
      setError(e.message);
      return "";
    }
  }
  async function removeRender(r) {
    if (!(await ask("Delete this Short?", { ok: "Delete", danger: true }))) return;
    setP(await api.del(`/api/shorts/${id}/renders/${r.id}`).catch((e) => (setError(e.message), p)));
  }

  // Player helpers: jump to a time, or play one clip and stop at its end.
  const now = () => videoRef.current?.currentTime || 0;
  function playClip(s) {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = s.start;
    stopAt.current = s.end;
    v.play().catch(() => {});
  }
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const tick = () => {
      if (stopAt.current != null && v.currentTime >= stopAt.current) {
        v.pause();
        stopAt.current = null;
      }
    };
    v.addEventListener("timeupdate", tick);
    return () => v.removeEventListener("timeupdate", tick);
  }, [p?.id]);

  const total = useMemo(() => {
    if (!short) return 0;
    const cards = [...(short.look?.introCards !== false ? short.intro : []), ...(short.look?.outroCards !== false ? short.outro : [])].reduce((a, c) => a + c.seconds, 0);
    return cards + short.segments.reduce((a, s) => a + (s.end - s.start), 0);
  }, [short]);

  if (!p || !short) return <p className="hint">Loading…</p>;
  const whisperOk = whisper.installed && whisper.model;
  const look = short.look;
  const setLook = (k, v) => setShort({ ...short, look: { ...look, [k]: v } });
  const assetUrl = (a) => (!a ? "" : a.startsWith("tpl/") ? `/shorts-tpl/${a.slice(4)}` : `${p.base}${a}`);
  const frameUrl = (t) => `/api/shorts/${id}/frame?t=${(Number(t) || 0).toFixed(1)}`;
  // Use a design: its pictures are copied into this project first.
  const applyTemplate = async (t, prev) => {
    try {
      return await api.post(`/api/shorts/${id}/apply-template`, { card: cardFromTemplate(t, prev) });
    } catch (e) {
      setError(e.message);
    }
  };
  const tplActions = {
    onSave: async (card, name, kind) => {
      try {
        await flush();
        await api.post("/api/shorts-templates", { projectId: id, name, kind, card });
        await loadTemplates();
        setNotice(`Saved “${name}”. It's in the design list of every Shorts project.`);
      } catch (e) {
        setError(e.message);
      }
    },
    onDelete: async (t) => {
      await api.del(`/api/shorts-templates/${t.id}`).catch((e) => setError(e.message));
      loadTemplates();
    },
    onRename: async (t, name) => {
      await api.patch(`/api/shorts-templates/${t.id}`, { name }).catch((e) => setError(e.message));
      loadTemplates();
    },
  };
  // A still of a card, drawn by the same code as the real render.
  const previewCard = (c) => api.post(`/api/shorts/${id}/card-preview`, { card: c, look }).then((r) => `${p.base}${r.path}?v=${r.at}`);
  const cardProps = { now, upload, assetUrl, frameUrl, templates, tplActions, applyTemplate, checkRender: previewCard };

  return (
    <>
      <div className="chtop">
        <button className="ghost sm" onClick={async () => { await flush().catch(() => {}); onClose(); }}>← All projects</button>
        <input className="chname" value={title} onChange={(e) => setTitle(e.target.value)} onBlur={rename} onKeyDown={(e) => e.key === "Enter" && e.target.blur()} />
        <span className="muted">{fmt(p.duration)} · {p.width}×{p.height}</span>
        <span className={`savestate ${saved}`}>{saved === "saving" ? "Saving…" : saved === "error" ? "Not saved" : "Saved on this Mac"}</span>
      </div>
      {!p.videoOk && <p className="hint warn">The video file has moved or been deleted ({p.videoPath}). Add it again to keep editing.</p>}

      <section className="card chstep">
        <div className="chstephead">
          <h3><span className="snum">1</span> Transcript</h3>
          {p.transcript ? (
            <span className="pill ok"><Icon name="check" /> {p.transcript.name} · {p.transcript.lines} lines</span>
          ) : (
            <span className="hint">What is said, with times: the AI picks moments from it, and the captions come from it.</span>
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
          <button className="ghost sm" onClick={() => runJob("transcribe", `/api/shorts/${id}/transcribe`, { language: lang })} disabled={!!busy || !whisperOk || !p.videoOk}>
            <Icon name="wand" /> {busy === "transcribe" ? "Making transcript…" : p.transcript ? "Make again with Whisper" : "Make with Whisper"}
          </button>
        </div>
        {busy === "transcribe" && job && <JobStatus job={job} />}
      </section>

      <section className="card chstep">
        <div className="chstephead">
          <h3><span className="snum">2</span> Pick the moments with AI</h3>
          <span className="hint">
            {mode === "summary" ? "The AI picks the best line for each key point, in order: a highlight summary" : "The AI picks the boldest, freshest, most insightful statements, strongest first"}
            {topicIds.length ? ` from the ${topicIds.length === 1 ? "chosen topic" : `${topicIds.length} chosen topics`}.` : " from the whole video."} You can also add clips by hand below.
          </span>
        </div>
        <Topics
          topics={p.topics || []}
          chosen={topicIds}
          setChosen={setTopicIds}
          busy={busy}
          canRun={!!p.transcript}
          find={() => runJob("topics", `/api/shorts/${id}/topics`, { engine: cfg.engine, ollamaModel: cfg.ollamaModel })}
          play={(t) => { const v = videoRef.current; if (v) { v.currentTime = t.start; v.play().catch(() => {}); } }}
        />
        {busy === "topics" && job && <JobStatus job={job} />}
        <div className="seg sm shmode">
          <button className={mode !== "summary" ? "on" : ""} onClick={() => setMode("insights")} disabled={!!busy} title="Bold, fresh, insightful statements that work on their own">Bold insights</button>
          <button className={mode === "summary" ? "on" : ""} onClick={() => { setMode("summary"); if (seconds < 60) setSeconds(60); }} disabled={!!busy} title="The key points in order, as a highlight reel">Summarize</button>
        </div>
        <EnginePicker cfg={cfg} setCfg={setCfg} engines={engines} ollama={ollama} meta={{}} exclude={["chat"]} />
        <div className="row wrap chgo">
          <select value={seconds} onChange={(e) => setSeconds(Number(e.target.value))} disabled={!!busy} title="How long the Short should be">
            {(mode === "summary" ? [...LENGTHS, 120, 180] : LENGTHS).map((n) => <option key={n} value={n}>About {n >= 120 ? `${n / 60} min` : `${n} s`}</option>)}
          </select>
          <input className="grow" value={focus} onChange={(e) => setFocus(e.target.value)} disabled={!!busy} placeholder="Optional: what it should be about (e.g. the Mulai pitch, the fraud numbers)" />
          <button className="sm" onClick={draft} disabled={!!busy || !p.transcript}>
            <Icon name="sparkle" /> {busy === "draft" ? "Finding moments…" : short.segments.length ? "Pick again" : mode === "summary" ? (topicIds.length ? "Summarize the topic" + (topicIds.length > 1 ? "s" : "") : "Summarize the video") : "Find bold insights"}
          </button>
        </div>
        {busy === "draft" && job && <JobStatus job={job} />}
      </section>

      <div className="shgrid">
        <div className="shplayer">
          <div className="player">
            <video ref={videoRef} src={`/api/shorts/${id}/video`} controls preload="metadata" />
          </div>
          <p className="hint">Scrub here to find moments; use <b>⤓ now</b> next to a time to take the player's position.</p>
          <div className="card shtotal">
            <b>{fmt(total)}</b> <span className="muted">about, before voice-overs · {short.intro.length} card{short.intro.length === 1 ? "" : "s"} before · {short.segments.length} clip{short.segments.length === 1 ? "" : "s"} · {short.outro.length} after</span>
          </div>
        </div>

        <div className="shedit">
          {CANVAS_CARDS ? (
            <Cards
              label="Before the video"
              kind="start"
              list={short.intro}
              onChange={(f) => setShort((s) => ({ ...s, intro: typeof f === "function" ? f(s.intro) : f }))}
              {...cardProps}
              defaultAt={short.segments[0]?.start || 0}
            />
          ) : (
            <FormCards
              label="Before the video"
              enabled={look.introCards !== false}
              onToggle={(v) => setLook("introCards", v)}
              list={short.intro}
              onChange={(f) => setShort((s) => ({ ...s, intro: typeof f === "function" ? f(s.intro) : f }))}
              now={now}
              upload={upload}
              assetUrl={assetUrl}
              preview={previewCard}
              accent={look.cardAccent}
              defaults={{ style: "dark", seconds: 3, bg: { type: "frame", at: short.segments[0]?.start || 0 }, title: short.title || "" }}
            />
          )}

          <ClipEditor
            short={short}
            setShort={setShort}
            cues={cues}
            duration={p.duration}
            now={now}
            playClip={playClip}
            ai={{ engine: cfg.engine, ollamaModel: cfg.ollamaModel }}
            projectId={id}
            busy={busy}
            job={job}
            runJob={runJob}
            flush={flush}
            setError={setError}
            hasTranscript={!!p.transcript}
          />

          {CANVAS_CARDS ? (
            <Cards
              label="After the video"
              kind="end"
              list={short.outro}
              onChange={(f) => setShort((s) => ({ ...s, outro: typeof f === "function" ? f(s.outro) : f }))}
              {...cardProps}
              defaultAt={short.segments[short.segments.length - 1]?.end || 0}
            />
          ) : (
            <FormCards
              label="After the video"
              enabled={look.outroCards !== false}
              onToggle={(v) => setLook("outroCards", v)}
              list={short.outro}
              onChange={(f) => setShort((s) => ({ ...s, outro: typeof f === "function" ? f(s.outro) : f }))}
              now={now}
              upload={upload}
              assetUrl={assetUrl}
              preview={previewCard}
              accent={look.cardAccent}
              defaults={{ style: "dark", seconds: 2.5, bg: { type: "color", color: "#111111" }, title: "Follow for more" }}
            />
          )}

          <Graphics
            id={id} p={p} short={short} look={look} setLook={setLook} upload={upload} assetUrl={assetUrl} flush={flush}
            busy={busy} job={job}
            fillAI={async () => {
              const filled = ["openerTitle", "dateline", "event", "label", "tickerText", "endSub"].some((k) => String(look[k] || "").trim());
              const replace = filled ? await choose("Replace the graphics text you already have?", [{ label: "Fill the empty fields only", value: "empty" }, { label: "Replace all", value: "all" }], { body: "Or keep what you wrote and let the AI fill only the empty fields." }) : "empty";
              if (replace === null) return;
              const ok = await runJob("graphics", `/api/shorts/${id}/fill-graphics`, { engine: cfg.engine, ollamaModel: cfg.ollamaModel, replace: replace === "all" });
              if (ok) setNotice("The AI filled in the graphics text. Check it, then preview the style.");
            }}
          />

          <section className="card">
            <h3><Icon name="sliders" /> Look and sound</h3>
            <div className="grid3">
              <div className="field framing">
                <label>Framing</label>
                <div className="seg">
                  {[["speaker", "Follow speaker"], ["full", "Whole frame"], ["crop", "Crop centre"], ["split", "Split screen"]].map(([v, l]) => (
                    <button key={v} className={look.framing === v ? "on" : ""} onClick={() => setLook("framing", v)}>{l}</button>
                  ))}
                </div>
                {look.framing === "speaker" && (
                  <span className="row tightrow">
                    <span className="hint">Zoom in</span>
                    <select value={String(look.zoom ?? "auto")} onChange={(e) => setLook("zoom", e.target.value === "auto" ? "auto" : Number(e.target.value))}>
                      <option value="auto">Auto (from face size)</option>
                      <option value="1">None</option>
                      <option value="1.25">1.25×</option>
                      <option value="1.5">1.5×</option>
                      <option value="2">2×</option>
                    </select>
                  </span>
                )}
                <span className="hint">
                  {look.framing === "speaker"
                    ? "Keeps whoever is talking in the vertical frame; shots with nobody clear show the whole frame."
                    : look.framing === "full"
                      ? "The whole picture in the middle, blurred copy above and below."
                      : look.framing === "split"
                        ? "The whole stage (or the slides) on top, the speaker below."
                      : "The middle of the picture, filling the screen."}
                </span>
              </div>
              <div className="field setbox">
                <label className="check setmain"><input type="checkbox" checked={look.captions} onChange={(e) => setLook("captions", e.target.checked)} /> <b>Captions</b> <span className="muted">what is said, as text on screen</span></label>
                {look.captions && (
                  <div className="setrows">
                    <span className="setlab">Word being said</span>
                    <span className="setctl">
                      <select value={look.wordHighlight || "none"} onChange={(e) => setLook("wordHighlight", e.target.value)}>
                        <option value="none">Not highlighted</option>
                        <option value="color">Colour</option>
                        <option value="pop">Colour + grows</option>
                      </select>
                      {look.wordHighlight && look.wordHighlight !== "none" && (
                        <label className="swatch">Colour <input type="color" value={look.highlightColor || "#FFD400"} onChange={(e) => setLook("highlightColor", e.target.value)} /></label>
                      )}
                    </span>

                    <span className="setlab">Background</span>
                    <span className="setctl">
                      <select value={look.captionBg || "style"} onChange={(e) => setLook("captionBg", e.target.value)}>
                        <option value="style">Style's own</option>
                        <option value="box">A box in my colour</option>
                        <option value="none">None (outlined text)</option>
                      </select>
                    </span>

                    {look.captionBg === "box" && (
                      <>
                        <span className="setlab">Box colour</span>
                        <span className="setctl">
                          <input type="color" value={look.captionBgColor || "#000000"} onChange={(e) => setLook("captionBgColor", e.target.value)} />
                          <span className="hint">text turns dark on a light box</span>
                        </span>
                        <span className="setlab">Box strength</span>
                        <span className="setctl">
                          <span className="hint">see-through</span>
                          <input type="range" min="0" max="100" step="5" value={look.captionBgOpacity ?? 70} onChange={(e) => setLook("captionBgOpacity", Number(e.target.value))} />
                          <span className="hint">solid · {look.captionBgOpacity ?? 70}%</span>
                        </span>
                      </>
                    )}

                    <span className="setlab">Position</span>
                    <span className="setctl">
                      <select value={[0, 20, 35, 50, 65, 80].includes(look.captionPos || 0) ? look.captionPos || 0 : "custom"} onChange={(e) => e.target.value !== "custom" && setLook("captionPos", Number(e.target.value))}>
                        <option value={0}>Automatic</option>
                        <option value={20}>Top</option>
                        <option value={35}>Upper middle</option>
                        <option value={50}>Middle</option>
                        <option value={65}>Lower middle</option>
                        <option value={80}>Bottom</option>
                        {![0, 20, 35, 50, 65, 80].includes(look.captionPos || 0) && <option value="custom">My own height</option>}
                      </select>
                    </span>
                    {(look.captionPos || 0) > 0 && (
                      <>
                        <span className="setlab">Height</span>
                        <span className="setctl">
                          <span className="hint">top</span>
                          <input type="range" min="10" max="90" step="1" value={look.captionPos} onChange={(e) => setLook("captionPos", Number(e.target.value))} />
                          <span className="hint">bottom · {look.captionPos}% down</span>
                        </span>
                      </>
                    )}
                  </div>
                )}
              </div>
              <div className="field setbox">
                <label className="check setmain"><input type="checkbox" checked={look.strap} onChange={(e) => setLook("strap", e.target.checked)} /> <b>Name strap</b> <span className="muted">the speaker's name when someone new talks</span></label>
                {look.strap && (
                  <div className="setrows">
                    <span className="setlab">Strap colour</span>
                    <span className="setctl"><input type="color" value={look.accent} onChange={(e) => setLook("accent", e.target.value)} /></span>
                    <span className="setlab">Stays on for</span>
                    <span className="setctl">
                      <select value={look.strapSeconds} onChange={(e) => setLook("strapSeconds", Number(e.target.value))}>
                        {[3, 4.5, 6, 8].map((n) => <option key={n} value={n}>{n} seconds</option>)}
                      </select>
                    </span>
                  </div>
                )}
              </div>
              <div className="field">
                <label>Shape and size</label>
                <div className="seg sm">
                  {[["9:16", "9:16 Shorts / Reels"], ["4:5", "4:5 Feed"], ["1:1", "1:1 Square"], ["16:9", "16:9 YouTube"]].map(([v, l]) => (
                    <button key={v} className={(look.aspect || "9:16") === v ? "on" : ""} onClick={() => setLook("aspect", v)} title={l}>{v}</button>
                  ))}
                </div>
                <select value={look.resolution} onChange={(e) => setLook("resolution", Number(e.target.value))}>
                  {[1080, 720].map((r) => {
                    const a = { "9:16": 9 / 16, "4:5": 4 / 5, "1:1": 1, "16:9": 16 / 9 }[look.aspect || "9:16"];
                    const [w, h] = a < 1 ? [r, Math.round(r / a / 2) * 2] : [Math.round((r * a) / 2) * 2, r];
                    return <option key={r} value={r}>{w} × {h}{r === 720 ? " (faster)" : ""}</option>;
                  })}
                </select>
                <span className="hint">{{ "9:16": "YouTube Shorts, Reels, TikTok", "4:5": "Instagram / LinkedIn feed", "1:1": "Square posts", "16:9": "YouTube, LinkedIn, websites" }[look.aspect || "9:16"]}</span>
              </div>
              <div className="field">
                <label>Voice for voice-overs</label>
                <select value={look.voice} onChange={(e) => setLook("voice", e.target.value)}>
                  <optgroup label="Microsoft Edge · online, instant">
                    {Object.entries(voices).filter(([v]) => !v.startsWith("parler:") && !v.startsWith("gemini:")).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </optgroup>
                  <optgroup label="Gemini · online, natural (needs API key)">
                    {Object.entries(voices).filter(([v]) => v.startsWith("gemini:")).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </optgroup>
                  <optgroup label="Realistic · on this Mac (Parler, slower)">
                    {Object.entries(voices).filter(([v]) => v.startsWith("parler:")).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </optgroup>
                </select>
                <span className="hint">Only used where a card or clip has voice-over text.</span>
              </div>
              <div className="field">
                <label>Voice speed <b>{look.voiceSpeed > 0 ? "+" : ""}{look.voiceSpeed}%</b></label>
                <input type="range" min={-20} max={40} step={5} value={look.voiceSpeed} onChange={(e) => setLook("voiceSpeed", Number(e.target.value))} />
              </div>
              <div className="field">
                <label>Clip sound under a voice-over <b>{Math.round(look.underVoice * 100)}%</b></label>
                <input type="range" min={0} max={0.6} step={0.05} value={look.underVoice} onChange={(e) => setLook("underVoice", Number(e.target.value))} />
                <span className="hint">When the voice-over ends, the clip's own sound comes back up.</span>
              </div>
            </div>
          </section>

          <section className="card shrender">
            <div className="row wrap">
              <button onClick={render} disabled={!!busy || !short.segments.length || !p.videoOk}>
                <Icon name="play" /> {busy === "render" ? "Making the Short…" : p.renders?.length ? "Make the Short again" : "Make the Short"}
              </button>
              {!short.segments.length && <span className="hint">Add at least one clip first.</span>}
            </div>
            {busy === "render" && job && <JobStatus job={job} />}
            {p.renders?.length > 0 && (
              <div className="shrenders">
                {p.renders.map((r) => (
                  <figure key={r.id}>
                    <video src={`${p.base}${r.file}#t=1`} controls preload="metadata" />
                    <figcaption>
                      <b>{r.title}</b>
                      <span className="muted">{fmt(r.duration)} · {new Date(r.createdAt).toLocaleString()}</span>
                      <span className="row">
                        <a className="btn ghost sm" href={`${p.base}${r.file}`} download><Icon name="download" /> MP4</a>
                        <a className="btn ghost sm" href={`${p.base}${r.captions}`} download>.srt</a>
                        <button className="iconbtn danger" onClick={() => removeRender(r)} title="Delete this Short"><Icon name="trash" /></button>
                      </span>
                    </figcaption>
                  </figure>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </>
  );
}

function TimeBox({ value, max, onChange, now, label }) {
  const [text, setText] = useState(mmss(value));
  const [bad, setBad] = useState(false);
  useEffect(() => setText(mmss(value)), [value]);
  const commit = () => {
    const t = parseTime(text);
    if (!Number.isFinite(t) || t < 0 || (max && t > max)) return setBad(true);
    setBad(false);
    if (Math.abs(t - value) > 0.05) onChange(t);
  };
  return (
    <span className="timebox">
      <small>{label}</small>
      <input className={bad ? "bad" : ""} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && e.target.blur()} title="m:ss.s" />
      {now && (
        <button className="ghost xs" onClick={() => onChange(Math.round(now() * 10) / 10)} title="Use the player's position">⤓ now</button>
      )}
    </span>
  );
}

// The topics the video covers (the AI lists them with each whole-video pick, or on request).
// Choosing some limits the next pick to them; none chosen = the whole video.
function Topics({ topics, chosen, setChosen, busy, canRun, find, play }) {
  const toggle = (id) => setChosen(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]);
  const ids = new Set(topics.map((t) => t.id));
  const on = chosen.filter((x) => ids.has(x));
  // categories (Payments, Technology…) in the order they first come up, with their topics
  const cats = [];
  for (const t of topics) {
    const c = (t.category || "").trim();
    if (!c) continue;
    let g = cats.find((x) => x.name.toLowerCase() === c.toLowerCase());
    if (!g) cats.push((g = { name: c, ids: [] }));
    g.ids.push(t.id);
  }
  const catOn = (g) => g.ids.every((x) => on.includes(x));
  const toggleCat = (g) => setChosen(catOn(g) ? on.filter((x) => !g.ids.includes(x)) : [...new Set([...on, ...g.ids])]);
  return (
    <div className="shtopics">
      <div className="row wrap shtopichead">
        <b>Topics in this video</b>
        <span className="hint">{topics.length ? "Pick one or more to cut the Short from them only, or use the whole video." : "The AI lists them with the next pick, or now."}</span>
        <button className="ghost sm" onClick={find} disabled={!!busy || !canRun} title={canRun ? "The AI reads the transcript and lists the topics" : "Needs the transcript from step 1"}>
          <Icon name="list" /> {busy === "topics" ? "Listing topics…" : topics.length ? "List again" : "List the topics"}
        </button>
      </div>
      {cats.length > 0 && (
        <div className="shcats" role="group" aria-label="Categories">
          <span className="hint">Categories</span>
          {cats.map((g) => (
            <button key={g.name} className={`shcat ${catOn(g) ? "on" : ""}`} onClick={() => toggleCat(g)} disabled={!!busy} title={`Pick every ${g.name} topic (${g.ids.length})`}>
              {g.name} <span className="muted">{g.ids.length}</span>
            </button>
          ))}
        </div>
      )}
      {topics.length > 0 && (
        <ul className="shtopiclist">
          <li className={on.length ? "" : "on"}>
            <label className="tick"><input type="checkbox" checked={!on.length} onChange={() => setChosen([])} disabled={!!busy} /> <b>Whole video</b></label>
          </li>
          {topics.map((t) => (
            <li key={t.id} className={on.includes(t.id) ? "on" : ""}>
              <label className="tick">
                <input type="checkbox" checked={on.includes(t.id)} onChange={() => toggle(t.id)} disabled={!!busy} />
                <span>
                  <b>{t.title}</b> {t.category && <span className="shcattag">{t.category}</span>} <span className="muted">{fmt(t.start)}–{fmt(t.end)}</span>
                  {t.about && <span className="shtopicabout">{t.about}</span>}
                </span>
              </label>
              <button className="iconbtn" onClick={() => play(t)} title="Play this topic in the player"><Icon name="play" /></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------- the clip editor: like Edit scenes in v1, for the clips of a Short ----------

const CAPTION_QUICK = [
  "Fix misheard words and names",
  "Add punctuation and capitals",
  "Remove filler words (um, uh, you know)",
];
const VOICE_QUICK = [
  "Make it shorter",
  "Make it longer with more detail",
  "More dramatic and exciting",
  "Simpler, everyday words",
  "Connect it smoothly to the previous clip",
];

// the transcript lines [start, end, text] inside a clip
const linesIn = (cues, s) => cues.filter((c) => c[1] > s.start + 0.05 && c[0] < s.end - 0.05).map((c) => c[2]);
// what a clip's captions say: the edited text, or the transcript
const captionsOf = (cues, s) => s.captionText || linesIn(cues, s).join("\n");

function ClipEditor({ short, setShort, cues, duration, now, playClip, ai, projectId, busy, job, runJob, flush, setError, hasTranscript }) {
  const [history, setHistory] = useState([]); // earlier versions of the clips, for Undo
  const [finding, setFinding] = useState(false);
  const [inserting, setInserting] = useState(null); // position with the "add clip here" box open
  const [aiAt, setAiAt] = useState(null); // clip id the AI is rewriting
  const [proposal, setProposal] = useState(null); // { id, kind, text }
  const [tools, setTools] = useState(null); // { id, kind } with the rewrite panel open
  const [open, setOpen] = useState(() => new Set()); // clip ids shown with their editable fields
  const openClip = (id, on = true) => setOpen((o) => { const n = new Set(o); on ? n.add(id) : n.delete(id); return n; });
  const segs = short.segments;
  const latest = useRef(short);
  latest.current = short;

  // remember the clips as they are now, so Undo can bring them back
  const snap = () => setHistory((h) => [...h.slice(-49), latest.current.segments]);
  const setSegs = (segments, undoable = true) => {
    if (undoable) snap();
    setShort({ ...latest.current, segments });
  };
  const undo = () => {
    const prev = history[history.length - 1];
    if (!prev) return;
    setHistory(history.slice(0, -1));
    setShort({ ...latest.current, segments: prev });
    setProposal(null);
  };
  const upd = (id, patch, undoable = false) => setSegs(latest.current.segments.map((x) => (x.id === id ? { ...x, ...patch } : x)), undoable);
  const move = (k, d) => {
    const list = [...segs];
    const [x] = list.splice(k, 1);
    list.splice(k + d, 0, x);
    setSegs(list);
  };
  const blank = (at) => {
    const t = now();
    const list = [...segs];
    const id = newId();
    openClip(id);
    list.splice(at, 0, { id, start: t, end: Math.min(duration, t + 10), audio: "clip", voiceText: "", captionText: "", speaker: segs[at - 1]?.speaker || "" });
    setSegs(list);
    setInserting(null);
  };
  const job_ = async (kind, route, body = {}) => {
    snap();
    await runJob(kind, `/api/shorts/${projectId}/${route}`, { ...ai, ...body });
  };
  const findMoment = async (at, what) => {
    await job_("moment", "find-moment", { what, index: at });
    setInserting(null);
  };

  async function askAI(s, kind, instruction) {
    setError("");
    setAiAt(s.id);
    try {
      await flush();
      const r = await api.post(`/api/shorts/${projectId}/clip-ai`, { ...ai, short: latest.current, index: latest.current.segments.findIndex((x) => x.id === s.id), kind, instruction });
      setProposal({ id: s.id, kind, text: r.text });
    } catch (e) {
      setError(e.message);
    } finally {
      setAiAt(null);
    }
  }
  function accept() {
    const { id, kind, text } = proposal;
    upd(id, kind === "captions" ? { captionText: text } : { voiceText: text }, true);
    setProposal(null);
    setTools(null);
  }

  const aiBusy = aiAt !== null || !!busy;
  const voiced = segs.filter((s) => s.audio === "voice").length;
  const total = segs.reduce((a, s) => a + s.end - s.start, 0);
  const named = segs.filter((s) => s.speaker).length;

  // Cmd/Ctrl+F opens Find & replace while the Short is on screen.
  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setFinding(true);
        setTimeout(() => document.querySelector(".findbar input")?.select(), 0);
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !e.shiftKey && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "")) {
        e.preventDefault();
        undo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <section className="card">
      <div className="shhead">
        <h3><Icon name="film" /> Clips from the video</h3>
        <button className="ghost sm" onClick={() => blank(segs.length)} title="A new clip starting at the player's position">
          <Icon name="new" /> Add clip at player
        </button>
      </div>
      <div className="toolbar">
        <div className="stats">
          <span><b>{segs.length}</b> clip{segs.length === 1 ? "" : "s"}</span>
          <span><b>{fmt(total)}</b> of video</span>
          {voiced > 0 && <span>{voiced} with voice-over</span>}
          {segs.length > 0 && <span>{named}/{segs.length} speakers named</span>}
        </div>
        <div className="row">
          <button className={`ghost sm${finding ? " on" : ""}`} onClick={() => setFinding(!finding)} title="Find & replace words in all captions, narration and speaker names (⌘F)">
            <Icon name="search" /> Find & replace
          </button>
          <button className="ghost sm" onClick={undo} disabled={!history.length || aiBusy} title="Undo last change">
            <Icon name="undo" /> Undo
          </button>
          <button className="ghost sm" onClick={() => job_("speakers", "find-speakers")} disabled={aiBusy || !hasTranscript || !segs.length} title={hasTranscript ? "The AI reads the transcript and names who is talking in every clip" : "Needs the transcript from step 1"}>
            <Icon name="mic" /> {busy === "speakers" ? "Finding speakers…" : named ? "Find speakers again" : "Find who's speaking"}
          </button>
          <button className="sm" onClick={() => job_("polish", "polish")} disabled={aiBusy || !voiced} title={voiced ? "Rewrite every voice-over so the Short flows as one story" : "Switch a clip to Voice-over first: this rewrites the narration"}>
            <Icon name="sparkle" /> {busy === "polish" ? "Polishing…" : "Polish story flow"}
          </button>
        </div>
      </div>
      {finding && <ClipFind segs={segs} cues={cues} setSegs={setSegs} openClip={openClip} onClose={() => setFinding(false)} disabled={aiBusy} />}
      {["speakers", "polish", "moment"].includes(busy) && job && <JobStatus job={job} />}
      {segs.length === 0 && <p className="hint">No clips yet: let the AI pick them (step 2), add one at the player's position, or describe one below.</p>}

      <ClipInsert at={0} open={inserting === 0} setOpen={setInserting} blank={blank} find={findMoment} working={busy === "moment" && inserting === 0} disabled={aiBusy} canFind={hasTranscript} />
      {segs.map((s, k) => (
        <div key={s.id}>
          <ClipRow
            s={s}
            k={k}
            n={segs.length}
            lines={linesIn(cues, s)}
            max={duration}
            now={now}
            play={() => playClip(s)}
            set={(patch, undoable) => upd(s.id, patch, undoable)}
            editing={open.has(s.id) || tools?.id === s.id}
            setEditing={(on) => { openClip(s.id, on); if (!on && tools?.id === s.id) setTools(null); }}
            snap={snap}
            onMove={(d) => move(k, d)}
            onRemove={() => setSegs(segs.filter((x) => x.id !== s.id))}
            tools={tools?.id === s.id ? tools.kind : null}
            setTools={(kind) => setTools(kind ? { id: s.id, kind } : null)}
            working={aiAt === s.id}
            aiBusy={aiBusy}
            askAI={(kind, instr) => askAI(s, kind, instr)}
            proposal={proposal?.id === s.id ? proposal : null}
            accept={accept}
            discard={() => setProposal(null)}
          />
          <ClipInsert at={k + 1} open={inserting === k + 1} setOpen={setInserting} blank={blank} find={findMoment} working={busy === "moment" && inserting === k + 1} disabled={aiBusy} canFind={hasTranscript} />
        </div>
      ))}
    </section>
  );
}

function ClipRow({ s, k, n, lines, max, now, play, set, snap, editing, setEditing, onMove, onRemove, tools, setTools, working, aiBusy, askAI, proposal, accept, discard }) {
  const caps = s.captionText || lines.join("\n");
  const edited = !!s.captionText && s.captionText !== lines.join("\n");
  const capLines = caps ? caps.split("\n").length : 0;
  const voiceWords = (s.voiceText || "").split(/\s+/).filter(Boolean).length;
  const fitWords = Math.max(6, Math.round((s.end - s.start) * 2.4));
  const [more, setMore] = useState(false);
  if (!editing) {
    return (
      <article className={`scene shclip${working ? " working" : ""}`}>
        <div className="shcliphead">
          <span className="snum">{k + 1}</span>
          <span className="shtimes">{fmt(s.start)} – {fmt(s.end)}</span>
          <span className="muted">{(s.end - s.start).toFixed(1)} s · {s.audio === "voice" ? "voice-over" : "clip sound"}</span>
          <div className="tools">
            <button className="iconbtn" onClick={play} title="Play this clip in the player"><Icon name="play" /></button>
            <button className="iconbtn" onClick={() => onMove(-1)} disabled={k === 0 || aiBusy} title="Move up"><Icon name="up" /></button>
            <button className="iconbtn" onClick={() => onMove(1)} disabled={k === n - 1 || aiBusy} title="Move down"><Icon name="down" /></button>
            <button className="sm ghost" onClick={() => setEditing(true)} title="Edit the times, captions, speaker and voice-over"><Icon name="edit" /> Edit</button>
            <button className="iconbtn danger" onClick={onRemove} disabled={aiBusy} title="Remove clip"><Icon name="trash" /></button>
          </div>
        </div>
        {s.note && <p className="hint shnote">AI: {s.note}</p>}
        {s.speaker && <p className="shspeaker"><Icon name="mic" /> {s.speaker}</p>}
        {s.audio === "voice" && <blockquote className="shsaid shvoice"><span className="shsaidlabel">Voice-over</span> {s.voiceText || <span className="muted">(not written yet)</span>}</blockquote>}
        {caps ? (
          <blockquote className={`shsaid shpre${more ? "" : " clamp"}`} onClick={() => setMore(!more)} title={more ? "Click to show less" : "Click to show all"}>
            <span className="shsaidlabel">{s.audio === "voice" ? "Clip says" : "Says"}{edited ? " · edited" : ""}</span> {caps}
          </blockquote>
        ) : (
          <p className="hint">No transcript lines in this part of the video.</p>
        )}
      </article>
    );
  }
  return (
    <article className={`scene shclip${working ? " working" : ""}`}>
      <div className="shcliphead">
        <span className="snum">{k + 1}</span>
        <TimeBox label="from" value={s.start} max={max} now={now} onChange={(t) => set({ start: t, end: Math.max(t + 0.5, s.end) }, true)} />
        <TimeBox label="to" value={s.end} max={max} now={now} onChange={(t) => set({ end: Math.max(s.start + 0.5, t) }, true)} />
        <span className="muted">{(s.end - s.start).toFixed(1)} s</span>
        <div className="tools">
          <button className="iconbtn" onClick={play} title="Play this clip in the player"><Icon name="play" /></button>
          <button className="iconbtn" onClick={() => onMove(-1)} disabled={k === 0 || aiBusy} title="Move up"><Icon name="up" /></button>
          <button className="iconbtn" onClick={() => onMove(1)} disabled={k === n - 1 || aiBusy} title="Move down"><Icon name="down" /></button>
          <button className={`iconbtn ai${tools ? " on" : ""}`} onClick={() => setTools(tools ? null : s.audio === "voice" ? "voice" : "captions")} disabled={aiBusy && !working} title="Rewrite with AI">
            <Icon name="sparkle" />
          </button>
          <button className="iconbtn danger" onClick={onRemove} disabled={aiBusy} title="Remove clip"><Icon name="trash" /></button>
          <button className="sm" onClick={() => setEditing(false)} title="Close the editing fields"><Icon name="check" /> Done</button>
        </div>
      </div>
      {s.note && <p className="hint shnote">AI: {s.note}</p>}

      <div className="field shcaps">
        <label>
          {s.audio === "voice" ? "What the clip says (quiet under your voice-over)" : "What they say: the captions"}
          {lines.length > 0 && <span className="muted"> · {capLines} line{capLines === 1 ? "" : "s"}{edited ? " · edited" : ""}</span>}
          {edited && <button className="linkbtn" onClick={() => set({ captionText: "" }, true)} title="Go back to the transcript's words">Use the transcript again</button>}
        </label>
        {lines.length ? (
          <textarea
            className="ta"
            data-clip={`${s.id}:captions`}
            rows={Math.min(10, Math.max(3, capLines + Math.ceil(caps.length / 80)))}
            value={caps}
            onFocus={snap}
            onChange={(e) => set({ captionText: e.target.value === lines.join("\n") ? "" : e.target.value })}
          />
        ) : (
          <p className="hint">No transcript lines in this part of the video.</p>
        )}
        {edited && capLines !== lines.length && (
          <p className="hint">{lines.length} transcript lines, {capLines} here: the captions are spread evenly over the clip. Keep one line per transcript line to keep each line's own timing.</p>
        )}
      </div>

      <div className="row wrap shcliprow">
        <div className="seg sm">
          <button className={s.audio === "clip" ? "on" : ""} onClick={() => set({ audio: "clip" }, true)} title="Hear the people in the video">Clip sound</button>
          <button className={s.audio === "voice" ? "on" : ""} onClick={() => set({ audio: "voice" }, true)} title="Your narration over the clip">Voice-over</button>
        </div>
        <input className="grow" data-clip={`${s.id}:speaker`} value={s.speaker} onFocus={snap} onChange={(e) => set({ speaker: e.target.value })} placeholder="Who's speaking: Name, role, company (for the name strap)" />
      </div>
      {s.audio === "voice" && (
        <div className="field">
          <label>
            Voice-over <span className={`muted${voiceWords > fitWords * 1.3 ? " warn" : ""}`}>· {voiceWords} words, about {fitWords} fit</span>
          </label>
          <textarea
            className="ta"
            data-clip={`${s.id}:voice`}
            rows={Math.min(6, Math.max(2, Math.ceil((s.voiceText || "").length / 90)))}
            value={s.voiceText}
            onFocus={snap}
            onChange={(e) => set({ voiceText: e.target.value })}
            placeholder="What the voice-over says over this clip, or use the AI button to write it. The clip's own sound drops low while it speaks."
          />
        </div>
      )}

      {tools && (
        <ClipRewrite
          kind={tools}
          setKind={setTools}
          voice={s.audio === "voice"}
          hasLines={lines.length > 0}
          working={working}
          disabled={aiBusy}
          onRun={(instr) => askAI(tools, instr)}
          proposal={proposal?.kind === tools ? proposal.text : null}
          current={tools === "captions" ? caps : s.voiceText}
          onAccept={accept}
          onDiscard={discard}
        />
      )}
    </article>
  );
}

function ClipRewrite({ kind, setKind, voice, hasLines, working, disabled, onRun, proposal, current, onAccept, onDiscard }) {
  const [instr, setInstr] = useState("");
  const what = kind === "captions" ? "captions" : "voice-over";
  if (proposal !== null) {
    return (
      <div className="rewrite">
        <div className="compare">
          <div>
            <label>Before</label>
            <p className="ta shpre">{current || "(empty)"}</p>
          </div>
          <div className="new">
            <label>AI version · {what}</label>
            <p className="ta shpre">{proposal}</p>
          </div>
        </div>
        <div className="row">
          <button className="sm" onClick={onAccept}><Icon name="check" /> Use this</button>
          <button className="ghost sm" onClick={() => onRun(instr)} disabled={disabled}>Try again</button>
          <button className="ghost sm" onClick={onDiscard}>Discard</button>
        </div>
      </div>
    );
  }
  return (
    <div className="rewrite">
      {voice && hasLines && (
        <div className="seg sm">
          <button className={kind === "voice" ? "on" : ""} onClick={() => setKind("voice")}>Voice-over</button>
          <button className={kind === "captions" ? "on" : ""} onClick={() => setKind("captions")}>Captions</button>
        </div>
      )}
      <div className="chips">
        {(kind === "captions" ? CAPTION_QUICK : VOICE_QUICK).map((q) => (
          <button key={q} className="chip" disabled={disabled || (kind === "captions" && !hasLines)} onClick={() => onRun(q)}>{q}</button>
        ))}
      </div>
      <div className="row">
        <input
          value={instr}
          onChange={(e) => setInstr(e.target.value)}
          placeholder={kind === "captions" ? "Or tell the AI what to fix, e.g. the company is spelled Proxtera" : "Or tell the AI what to change, e.g. say why this matters to small banks"}
          onKeyDown={(e) => e.key === "Enter" && !disabled && onRun(instr)}
        />
        <button className="sm" onClick={() => onRun(instr)} disabled={disabled || (kind === "captions" && !hasLines)}>
          <Icon name="sparkle" /> {working ? "Rewriting…" : kind === "captions" ? "Fix captions" : "Rewrite"}
        </button>
      </div>
      {kind === "captions" && <p className="hint">Captions keep what was said: the AI only fixes misheard words, names and punctuation, one line per transcript line.</p>}
      {working && <p className="hint">The AI is working on this clip. With the local model this takes about 20-60 seconds.</p>}
    </div>
  );
}

function ClipInsert({ at, open, setOpen, blank, find, working, disabled, canFind }) {
  const [what, setWhat] = useState("");
  if (!open) {
    return (
      <div className="insert">
        <button className="insertbtn" onClick={() => setOpen(at)} disabled={disabled}>
          <Icon name="plus" size={14} /> Add clip here
        </button>
      </div>
    );
  }
  return (
    <div className="insert open">
      <div className="insertbox">
        <input
          autoFocus
          value={what}
          onChange={(e) => setWhat(e.target.value)}
          placeholder="What should this clip be about? e.g. where she explains the fraud numbers"
          onKeyDown={(e) => e.key === "Enter" && !disabled && canFind && what.trim() && find(at, what)}
        />
        <div className="row">
          <button className="sm" onClick={() => find(at, what)} disabled={disabled || !canFind || !what.trim()} title={canFind ? "The AI finds that moment in the transcript" : "Needs the transcript from step 1"}>
            <Icon name="sparkle" /> {working ? "Finding…" : "Find with AI"}
          </button>
          <button className="ghost sm" onClick={() => blank(at)} disabled={disabled}>At the player's position</button>
          <button className="ghost sm" onClick={() => setOpen(null)} disabled={working}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

// Find & replace over every clip's captions, voice-over and speaker name.
function findPattern(q, { word, matchCase }) {
  if (!q) return null;
  const esc = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const src = word ? `(?<![\\p{L}\\p{M}\\p{N}_])${esc}(?![\\p{L}\\p{M}\\p{N}_])` : esc;
  return new RegExp(src, matchCase ? "gu" : "giu");
}
const FIND_FIELDS = [
  ["captions", "captions", (s, cues) => captionsOf(cues, s), (t) => ({ captionText: t })],
  ["voice", "voice-over", (s) => (s.audio === "voice" ? s.voiceText || "" : ""), (t) => ({ voiceText: t })],
  ["speaker", "speaker", (s) => s.speaker || "", (t) => ({ speaker: t })],
];

function ClipFind({ segs, cues, setSegs, openClip, onClose, disabled }) {
  const [q, setQ] = useState("");
  const [rep, setRep] = useState("");
  const [word, setWord] = useState(false);
  const [matchCase, setMatchCase] = useState(false);
  const [done, setDone] = useState("");
  const inputRef = useRef(null);
  const ours = useRef(null);
  useEffect(() => inputRef.current?.focus(), []);
  useEffect(() => {
    if (segs !== ours.current) setDone("");
  }, [segs]);

  const matches = useMemo(() => {
    const re = findPattern(q, { word, matchCase });
    if (!re) return [];
    return segs.flatMap((s, k) =>
      FIND_FIELDS.flatMap(([f, label, get]) => {
        const text = get(s, cues);
        return [...text.matchAll(re)].map((m) => ({ id: s.id, k, f, label, start: m.index, end: m.index + m[0].length, text }));
      })
    );
  }, [q, word, matchCase, segs, cues]);
  const places = new Set(matches.map((m) => `${m.id}:${m.f}`)).size;
  const setter = (f) => FIND_FIELDS.find((x) => x[0] === f)[3];

  function show(m) {
    openClip(m.id);
    setTimeout(() => jump(m), 0);
  }
  function jump(m) {
    const el = document.querySelector(`[data-clip="${m.id}:${m.f}"]`);
    if (!el) return;
    const bar = document.querySelector(".findbar");
    el.style.scrollMarginTop = `${(bar ? bar.getBoundingClientRect().bottom : 0) + 16}px`;
    el.scrollIntoView({ block: "start", behavior: "smooth" });
    el.focus({ preventScroll: true });
    el.setSelectionRange?.(m.start, m.end);
  }
  function replaceOne(m) {
    const t = m.text.slice(0, m.start) + rep + m.text.slice(m.end);
    ours.current = segs.map((s) => (s.id === m.id ? { ...s, ...setter(m.f)(t) } : s));
    setSegs(ours.current);
    setDone(`Replaced 1 in clip ${m.k + 1}'s ${m.label}.`);
  }
  function replaceAll() {
    const re = findPattern(q, { word, matchCase });
    ours.current = segs.map((s) => {
      let next = s;
      for (const [f, , get, put] of FIND_FIELDS) {
        const text = get(s, cues);
        if (text && re.test(text)) next = { ...next, ...put(text.replace(re, () => rep)) };
        re.lastIndex = 0;
      }
      return next;
    });
    setSegs(ours.current); // one step, so Undo brings every clip back at once
    setDone(`Replaced ${matches.length} in ${places} ${places === 1 ? "place" : "places"}. Undo puts them back.`);
  }
  const onKey = (e) => {
    if (e.key === "Escape") onClose();
    if (e.key === "Enter" && matches[0]) show(matches[0]);
  };
  const ctx = 34;
  return (
    <div className="findbar" onKeyDown={onKey}>
      <div className="findrow">
        <input ref={inputRef} value={q} onChange={(e) => { setQ(e.target.value); setDone(""); }} placeholder="Find a word or phrase" />
        <input value={rep} onChange={(e) => setRep(e.target.value)} placeholder="Replace with (leave empty to delete)" />
        <button className="sm" onClick={replaceAll} disabled={disabled || !matches.length}>
          Replace all{matches.length ? ` (${matches.length})` : ""}
        </button>
        <button className="iconbtn" onClick={onClose} title="Close (Esc)"><Icon name="x" /></button>
      </div>
      <div className="findopts">
        <label className="tick"><input type="checkbox" checked={word} onChange={(e) => setWord(e.target.checked)} /> Whole word only</label>
        <label className="tick"><input type="checkbox" checked={matchCase} onChange={(e) => setMatchCase(e.target.checked)} /> Match case</label>
        <span className="findcount">{done || (q ? (matches.length ? `${matches.length} found in ${places} ${places === 1 ? "place" : "places"}` : "Not found") : "")}</span>
      </div>
      {matches.length > 0 && (
        <ul className="findlist">
          {matches.slice(0, 200).map((m, i) => (
            <li key={`${m.id}-${m.f}-${m.start}-${i}`}>
              <button className="findhit" onClick={() => show(m)} title="Show in the clip">
                <span className="where">Clip {m.k + 1} · {m.label}</span>
                <span className="snip">
                  {m.start > ctx ? "…" : ""}{m.text.slice(Math.max(0, m.start - ctx), m.start)}
                  <mark>{m.text.slice(m.start, m.end)}</mark>
                  {m.text.slice(m.end, m.end + ctx)}{m.end + ctx < m.text.length ? "…" : ""}
                </span>
              </button>
              <button className="ghost sm" onClick={() => replaceOne(m)} disabled={disabled}>Replace</button>
            </li>
          ))}
          {matches.length > 200 && <li className="muted">and {matches.length - 200} more. Replace all covers them too.</li>}
        </ul>
      )}
    </div>
  );
}

// Start / end cards: each one is a small canvas (see CardCanvas.jsx), started from a design.
function Cards({ label, kind, list, onChange, now, upload, assetUrl, frameUrl, templates, tplActions, applyTemplate, checkRender, defaultAt }) {
  const [adding, setAdding] = useState(false);
  const upd = (id, patch) => onChange((l) => l.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  async function addFrom(t) {
    const c = await applyTemplate(t, { bg: { at: defaultAt } });
    if (c) onChange((l) => [...l, c]);
    setAdding(false);
  }
  return (
    <section className="card">
      <div className="shhead">
        <h3><Icon name="image" /> {label}</h3>
        <button className="ghost sm" onClick={() => setAdding(!adding)} disabled={list.length >= 6}><Icon name="new" /> Add card</button>
      </div>
      {adding && (
        <TemplateGallery templates={templates} kind={kind} frameUrl={frameUrl} assetUrl={assetUrl} onPick={addFrom} onClose={() => setAdding(false)} at={defaultAt} {...tplActions} />
      )}
      {list.length === 0 && !adding && <p className="hint">No cards. Add one for a title, logo or picture {kind === "start" ? "before" : "after"} the clips.</p>}
      {list.map((c, k) => (
        <CardBlock
          key={c.id}
          c={c}
          k={k}
          n={list.length}
          kind={kind}
          now={now}
          upload={upload}
          assetUrl={assetUrl}
          frameUrl={frameUrl}
          templates={templates}
          tplActions={tplActions}
          applyTemplate={applyTemplate}
          checkRender={checkRender}
          set={(patch) => upd(c.id, patch)}
          replace={(next) => onChange((l) => l.map((x) => (x.id === c.id ? next : x)))}
          onMove={(d) => {
            const l = [...list];
            const [x] = l.splice(k, 1);
            l.splice(k + d, 0, x);
            onChange(l);
          }}
          onRemove={() => ask("Remove this card?", { ok: "Remove", danger: true }).then((yes) => yes && onChange((l) => l.filter((x) => x.id !== c.id)))}
        />
      ))}
    </section>
  );
}

function CardBlock({ c, k, n, kind, now, upload, assetUrl, frameUrl, templates, tplActions, applyTemplate, checkRender, set, replace, onMove, onRemove }) {
  const [changing, setChanging] = useState(false);
  const [checking, setChecking] = useState(false);
  // An older card (made before the canvas editor): turn it into layers once, keeping its text.
  useEffect(() => {
    if (c.layers?.length || !templates.length) return;
    const t = templates.find((x) => x.id === (c.style === "editorial" ? "editorial" : kind === "end" ? "follow" : "bold-centre"));
    if (!t) return;
    const next = cardFromTemplate(t, c);
    if (c.style !== "editorial" && c.bg) next.bg = { ...next.bg, ...c.bg };
    replace(next);
  }, [c.id, templates.length]);
  const tpl = templates.find((t) => t.id === c.template);
  async function change(t) {
    const next = await applyTemplate(t, c);
    if (next) replace(next);
    setChanging(false);
  }
  async function check() {
    setChecking(true);
    const w = window.open("", "_blank");
    try {
      const url = await checkRender(c);
      if (w) w.location = url;
    } catch {
      w?.close();
    } finally {
      setChecking(false);
    }
  }
  if (!c.layers?.length) return <p className="hint">Loading the card…</p>;
  return (
    <div className="shcard">
      <div className="shcliphead">
        <span className="snum">{k + 1}</span>
        <span className="muted">{tpl?.name || "Custom design"}</span>
        <select value={c.seconds} onChange={(e) => set({ seconds: Number(e.target.value) })} title="How long the card shows (longer if its voice-over needs it)">
          {[1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 8].map((v) => <option key={v} value={v}>{v} s</option>)}
        </select>
        <div className="tools">
          <button className="ghost xs" onClick={() => setChanging(!changing)}>Change design</button>
          <button className="ghost xs" onClick={() => { askText("Save this design as a template for future Shorts. Name:", { value: tpl && !tpl.builtin ? tpl.name : "" }).then((name) => name && tplActions.onSave(c, name, kind)); }}>Save as template</button>
          <button className="ghost xs" onClick={check} disabled={checking} title="Render this card exactly as the video will show it">{checking ? "Rendering…" : "Check final look"}</button>
          <button className="iconbtn" onClick={() => onMove(-1)} disabled={k === 0} title="Move up"><Icon name="up" /></button>
          <button className="iconbtn" onClick={() => onMove(1)} disabled={k === n - 1} title="Move down"><Icon name="down" /></button>
          <button className="iconbtn danger" onClick={onRemove} title="Remove card"><Icon name="trash" /></button>
        </div>
      </div>
      {changing && (
        <TemplateGallery templates={templates} kind={kind} frameUrl={frameUrl} assetUrl={assetUrl} onPick={change} onClose={() => setChanging(false)} at={c.bg?.at || 0} {...tplActions} />
      )}
      <CardEditor card={c} set={set} frameUrl={frameUrl} assetUrl={assetUrl} upload={upload} now={now} TimeBox={TimeBox} />
      <div className="field">
        <label>Voice-over <span className="muted">optional, spoken while the card shows</span></label>
        <input value={c.voiceText || ""} onChange={(e) => set({ voiceText: e.target.value })} placeholder="e.g. Can one AI model stop credit fraud in real time? Watch this." />
      </div>
    </div>
  );
}

// ---------- Simple card form (used while the canvas editor is switched off) ----------

function FormCards({ label, list, onChange, now, upload, assetUrl, preview, accent, defaults, enabled = true, onToggle }) {
  const add = () => onChange((l) => [...l, { id: newId(), ...defaults, logo: null, text: "", voiceText: "", kicker: "", tags: [], photo: "", layers: [] }]);
  const upd = (id, patch) => onChange((l) => l.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  return (
    <section className="card">
      <div className="shhead">
        <h3>
          {onToggle ? (
            <label className="check tight cardtoggle" title="Off keeps the cards but leaves them out of the Short">
              <input type="checkbox" checked={enabled} onChange={(e) => onToggle(e.target.checked)} /> {label}
            </label>
          ) : (
            <><Icon name="image" /> {label}</>
          )}
        </h3>
        {enabled && <button className="ghost sm" onClick={add} disabled={list.length >= 6}><Icon name="new" /> Add card</button>}
      </div>
      {!enabled && <p className="hint">Off: {list.length ? `the ${list.length} card${list.length > 1 ? "s are" : " is"} kept but left out of the Short.` : "no cards here."} Tick to use {label.startsWith("Before") ? "cards before" : "cards after"} the clips.</p>}
      {enabled && list.length === 0 && <p className="hint">No cards. Add one for a title, logo or picture {label.startsWith("Before") ? "before" : "after"} the clips.</p>}
      {enabled && list.map((c, k) => (
        <FormCardRow
          key={c.id}
          c={c}
          k={k}
          n={list.length}
          now={now}
          upload={upload}
          assetUrl={assetUrl}
          preview={preview}
          accent={accent}
          set={(patch) => upd(c.id, patch)}
          onMove={(d) =>
            onChange((l) => {
              const x = [...l];
              const [m] = x.splice(k, 1);
              x.splice(k + d, 0, m);
              return x;
            })
          }
          onRemove={() => onChange((l) => l.filter((x) => x.id !== c.id))}
        />
      ))}
    </section>
  );
}

// Broadcast graphics: a style package (opener with the event logo, straps, captions, ticker,
// wipes, closer with the end logo), your logos and the words it shows.
const TRANSITIONS = [["auto", "Style's own"], ["cut", "Cut"], ["line", "Line wipe"], ["lines", "Colour bars"], ["slide", "Slide"], ["flash", "Flash"], ["dip", "Dip to black"]];
const MOODS = { upbeat: "Upbeat (light beat)", news: "Newsroom pulse", corporate: "Corporate (soft piano)", calm: "Calm (no drums)" };
const LOGO_ANIMS = [["auto", "Style's own"], ["wipe", "Line wipe"], ["pop", "Pop"], ["slide", "Slide in"], ["rise", "Rise"], ["fade", "Fade"]];
function Graphics({ id, p, short, look, setLook, upload, assetUrl, flush, busy, job, fillAI }) {
  const [styles, setStyles] = useState([]);
  const [pv, setPv] = useState({ state: "idle" });
  useEffect(() => {
    api.get("/api/shorts-styles").then(setStyles).catch(() => {});
  }, []);
  const st = styles.find((x) => x.id === look.style) || styles[0];
  const parts = look.parts || {};
  const on = (k) => (typeof parts[k] === "boolean" ? parts[k] : k === "opener" ? st?.opener !== "none" : k === "closer" ? st?.closer !== "none" : !!st?.[k]);
  const setPart = (k, v) => setLook("parts", { ...parts, [k]: v });
  const groups = [...new Set(styles.map((x) => x.group))];
  const preview = async () => {
    setPv({ state: "busy" });
    try {
      await flush();
      const r = await api.post(`/api/shorts/${id}/style-preview`, { look });
      setPv({ state: "ok", img: `${p.base}${r.path}?v=${r.at}`, video: `${p.base}${r.video}` });
    } catch (e) {
      setPv({ state: "error", error: e.message });
    }
  };
  const field = (k, label, ph, wide) => (
    <div className={`field${wide ? " wide" : ""}`}>
      <label>{label}</label>
      <input value={look[k] || ""} onChange={(e) => setLook(k, e.target.value)} placeholder={ph} />
    </div>
  );
  return (
    <section className="card">
      <div className="chstephead">
        <h3><Icon name="sparkle" /> Broadcast graphics</h3>
        <span className="row tightrow">
          <button className="ghost sm" onClick={fillAI} disabled={!!busy || !p.transcript} title="The AI writes the opener headline, dateline, event, label, ticker and closer from the transcript (with the AI picked in step 2)">
            <Icon name="sparkle" /> {busy === "graphics" ? "Writing…" : "Fill in text with AI"}
          </button>
          <button className="ghost sm" onClick={preview} disabled={pv.state === "busy" || !short.segments.length}>
            {pv.state === "busy" ? "Making preview…" : "Preview this style"}
          </button>
        </span>
      </div>
      {busy === "graphics" && job && <JobStatus job={job} />}
      {groups.map((g) => (
        <div key={g} className="gfxgroup">
          <div className="gfxgrouptitle">{g}</div>
          <div className="gfxstyles">
            {styles.filter((x) => x.group === g).map((x) => (
              <button key={x.id} className={`gfxstyle${look.style === x.id ? " on" : ""}`} onClick={() => setLook("style", x.id)} title={x.desc}>
                <span className="gfxsw" style={{ background: x.colors.ink }}>
                  <i style={{ background: x.colors.primary }} />
                  <i style={{ background: x.colors.secondary }} />
                </span>
                <span className="gfxname">{x.name}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
      {st && <p className="hint">{st.desc}</p>}
      {pv.state === "ok" && (
        <div className="gfxpreview">
          <img src={pv.img} alt="Opener, clip and closer in this style" />
          <a href={pv.video} target="_blank" rel="noreferrer" className="hint">Play the preview clip</a>
        </div>
      )}
      {pv.state === "error" && <p className="hint warn">{pv.error}</p>}

      <div className="gfxsec">
        <h4>Logos and motion</h4>
        <div className="grid3">
          <div className="field">
            <label>Event logo <span className="muted">animated in the opener</span></label>
            <ImagePick label="event logo" value={look.eventLogo} onPick={upload} onClear={(a) => setLook("eventLogo", a)} assetUrl={assetUrl} />
          </div>
          <div className="field">
            <label>End logo <span className="muted">in the closer; event logo if empty</span></label>
            <ImagePick label="end logo" value={look.endLogo} onPick={upload} onClear={(a) => setLook("endLogo", a)} assetUrl={assetUrl} />
          </div>
          <div className="field">
            <label>Logo animation</label>
            <select value={look.logoAnim || "auto"} onChange={(e) => setLook("logoAnim", e.target.value)}>
              {LOGO_ANIMS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
          <div className="field">
            <label>Between clips</label>
            <select value={look.transition || "auto"} onChange={(e) => setLook("transition", e.target.value)}>
              {TRANSITIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
          <div className="field">
            <label>Brand colour</label>
            <span className="row tightrow">
              <input type="color" value={look.brandColor || st?.colors.primary || "#FF8000"} onChange={(e) => setLook("brandColor", e.target.value)} />
              {look.brandColor ? <button className="ghost xs" onClick={() => setLook("brandColor", "")}>Use the style's</button> : <span className="hint">the style's own</span>}
            </span>
          </div>
        </div>
      </div>

      <div className="gfxsec">
        <h4>
          <label className="check tight"><input type="checkbox" checked={on("opener")} onChange={(e) => setPart("opener", e.target.checked)} /> Opener</label>
          <span className="muted">first seconds: event logo, headline, dateline</span>
        </h4>
        {on("opener") && (
          <div className="grid3">
            {field("openerTitle", "Headline", short.title || "The Short's title")}
            {field("dateline", "Dateline", "e.g. SINGAPORE · 9 DEC 2026")}
            {field("event", "Event", "e.g. Global Fintech Hackcelerator 2026")}
          </div>
        )}
      </div>

      <div className="gfxsec">
        <h4>During the clips</h4>
        <div className="gfxparts">
          {[["headline", "Headline strap"], ["ticker", "Ticker"], ["statPop", "Number callouts"]].map(([k, l]) => (
            <label key={k} className="check tight"><input type="checkbox" checked={on(k)} onChange={(e) => setPart(k, e.target.checked)} /> {l}</label>
          ))}
          <span className="row tightrow">
            <span className="hint">Corner</span>
            <select value={parts.bug || ""} onChange={(e) => { const { bug, ...rest } = parts; setLook("parts", e.target.value ? { ...rest, bug: e.target.value } : rest); }}>
              <option value="">Style's own ({st?.bug || "dateline"})</option>
              <option value="dateline">Dateline</option>
              <option value="live">LIVE tag</option>
              <option value="logo">Event logo</option>
              <option value="none">Nothing</option>
            </select>
          </span>
        </div>
        {(on("headline") || on("ticker")) && (
          <div className="grid3">
            {field("label", "Label", st?.label || "e.g. LIVE, MARKETS, BREAKING")}
            {on("ticker") && field("tickerText", "Ticker items", "Separated by •  (default: title, event, dateline)", true)}
          </div>
        )}
        <p className="hint">Name straps and captions are set in Look and sound below.</p>
      </div>

      <div className="gfxsec">
        <h4>
          <label className="check tight"><input type="checkbox" checked={on("closer")} onChange={(e) => setPart("closer", e.target.checked)} /> Closer</label>
          <span className="muted">last seconds: end logo and a call to action</span>
        </h4>
        {on("closer") && (
          <div className="grid3">
            {field("endText", "Line", "e.g. Follow for more")}
            {field("endSub", "Small line", "e.g. www.yourevent.com")}
            <div className="field">
              <label>Closer background</label>
              <span className="row tightrow">
                <select value={look.closerBgColor ? "color" : "style"} onChange={(e) => setLook("closerBgColor", e.target.value === "color" ? "#111111" : "")}>
                  <option value="style">Style's own</option>
                  <option value="color">My colour</option>
                </select>
                {look.closerBgColor && <input type="color" value={look.closerBgColor} onChange={(e) => setLook("closerBgColor", e.target.value)} title="Closer background colour" />}
              </span>
            </div>
          </div>
        )}
      </div>

      <div className="gfxsec">
        <h4>
          <label className="check tight"><input type="checkbox" checked={look.music !== false} onChange={(e) => setLook("music", e.target.checked)} /> Background music</label>
          <span className="muted">mild, under the whole Short; it dips while someone talks</span>
        </h4>
        {look.music !== false && (
          <div className="grid3">
            <div className="field">
              <label>Music</label>
              <select value={look.musicMood || "auto"} onChange={(e) => setLook("musicMood", e.target.value)}>
                <option value="auto">Style's own ({MOODS[st?.music] || "Newsroom pulse"})</option>
                {Object.entries(MOODS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                <option value="file">My own music file</option>
              </select>
            </div>
            {look.musicMood === "file" && (
              <div className="field">
                <label>Music file <span className="muted">MP3, M4A, WAV; loops if short</span></label>
                <span className="impick">
                  {look.musicFile && <audio src={assetUrl(look.musicFile)} controls preload="none" />}
                  <label className="btn ghost xs">
                    <Icon name="folder" /> {look.musicFile ? "Change" : "Add music"}
                    <input type="file" accept="audio/*" hidden onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ""; const a = await upload(f); if (a) setLook("musicFile", a); }} />
                  </label>
                </span>
              </div>
            )}
            <div className="field">
              <label>Volume <span className="muted">{Math.round((look.musicVolume ?? 0.35) * 100)}%</span></label>
              <input type="range" min={0.05} max={1} step={0.05} value={look.musicVolume ?? 0.35} onChange={(e) => setLook("musicVolume", Number(e.target.value))} />
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function ImagePick({ label, value, onPick, onClear, assetUrl }) {
  return (
    <span className="impick">
      {value ? <img src={assetUrl(value)} alt="" /> : null}
      <label className="btn ghost xs">
        <Icon name="folder" /> {value ? `Change ${label}` : `Add ${label}`}
        <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ""; const a = await onPick(f); if (a) onClear(a); }} />
      </label>
      {value && <button className="ghost xs" onClick={() => onClear("")}>Remove</button>}
    </span>
  );
}

// Live preview: drawn by the real renderer shortly after the card stops changing.
function CardPreview({ c, preview, accent }) {
  const [url, setUrl] = useState("");
  const [state, setState] = useState("loading");
  const key = JSON.stringify({ ...c, voiceText: "" }) + accent;
  useEffect(() => {
    let live = true;
    setState("loading");
    const t = setTimeout(() => {
      preview(c)
        .then((u) => live && (setUrl(u), setState("ok")))
        .catch(() => live && setState("error"));
    }, 700);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [key]);
  return (
    <a className={`shpreview ${state}`} href={url || undefined} target="_blank" rel="noreferrer" title="Preview of this card in the Short (click for full size)">
      {url ? <img src={url} alt="Card preview" /> : <span />}
      {state === "loading" && <small>Updating…</small>}
      {state === "error" && <small>No preview</small>}
    </a>
  );
}

function FormCardRow({ c, k, n, now, upload, assetUrl, preview, accent, set, onMove, onRemove }) {
  const ed = c.style === "editorial";
  return (
    <div className="shcard withpreview">
      <CardPreview c={c} preview={preview} accent={accent} />
      <div className="shcardbody">
        <div className="shcliphead">
          <span className="snum">{k + 1}</span>
          <div className="seg sm">
            <button className={!ed ? "on" : ""} onClick={() => set({ style: "dark" })} title="Text over a blurred video moment, colour or picture">Dark</button>
            <button className={ed ? "on" : ""} onClick={() => set({ style: "editorial" })} title="Paper card: brand line, tags, serif headline, photo">Editorial</button>
          </div>
          {!ed && c.bg?.type === "video" ? (
            <span className="muted" title="A video-clip card lasts as long as its clip">{Number(c.seconds).toFixed(1)} s</span>
          ) : (
            <select value={c.seconds} onChange={(e) => set({ seconds: Number(e.target.value) })} title="How long the card shows (longer if its voice-over needs it)">
              {[1.5, 2, 2.5, 3, 4, 5, 6, 8].map((v) => <option key={v} value={v}>{v} s</option>)}
            </select>
          )}
          <div className="tools">
            <button className="iconbtn" onClick={() => onMove(-1)} disabled={k === 0} title="Move up"><Icon name="up" /></button>
            <button className="iconbtn" onClick={() => onMove(1)} disabled={k === n - 1} title="Move down"><Icon name="down" /></button>
            <button className="iconbtn danger" onClick={onRemove} title="Remove card"><Icon name="trash" /></button>
          </div>
        </div>
        <div className="shcardgrid">
          <div className="field">
            <label>Title {ed && <span className="muted">put *stars* around words to highlight them</span>}</label>
            <input value={c.title || ""} onChange={(e) => set({ title: e.target.value })} placeholder={ed ? "Meeting English: which one is *native*?" : "A short, bold headline"} />
          </div>
          <div className="field">
            <label>Text</label>
            <input value={c.text || ""} onChange={(e) => set({ text: e.target.value })} placeholder="One short line (speaker, event, date…)" />
          </div>
          {ed ? (
            <>
              <div className="field">
                <label>Brand line</label>
                <input value={c.kicker || ""} onChange={(e) => set({ kicker: e.target.value })} placeholder="e.g. Global Fintech Hackcelerator" />
              </div>
              <div className="field">
                <label>Tags <span className="muted">comma separated, up to 3</span></label>
                <input value={(c.tags || []).join(", ")} onChange={(e) => set({ tags: e.target.value.split(",").map((t) => t.trimStart()) })} placeholder="e.g. Demo Day 2026, 3/5" />
              </div>
              <div className="field">
                <label>Photo <span className="muted">a PNG cut-out gets a white outline; a photo goes in a circle</span></label>
                <ImagePick label="photo" value={c.photo} onPick={upload} onClear={(a) => set({ photo: a })} assetUrl={assetUrl} />
              </div>
            </>
          ) : (
            <div className="field">
              <label>Background</label>
              <div className="row wrap tightrow">
                <select
                  value={c.bg.type}
                  onChange={(e) => {
                    const type = e.target.value;
                    if (type === "video") {
                      const at = c.bg.at || 0;
                      const to = c.bg.to > at ? c.bg.to : at + 4;
                      set({ bg: { ...c.bg, type, at, to }, seconds: to - at });
                    } else set({ bg: { ...c.bg, type } });
                  }}
                >
                  <option value="frame">Blurred video moment</option>
                  <option value="video">Video clip (plays behind)</option>
                  <option value="color">Colour</option>
                  <option value="image">Picture</option>
                </select>
                {c.bg.type === "frame" && <TimeBox label="at" value={c.bg.at || 0} now={now} onChange={(t) => set({ bg: { ...c.bg, at: t } })} />}
                {c.bg.type === "video" && (
                  <>
                    <TimeBox label="from" value={c.bg.at || 0} now={now} onChange={(t) => { const to = Math.max(t + 1, Math.min(t + 15, c.bg.to || t + 4)); set({ bg: { ...c.bg, at: t, to }, seconds: to - t }); }} />
                    <TimeBox label="to" value={c.bg.to || (c.bg.at || 0) + 4} now={now} onChange={(t) => { const to = Math.max((c.bg.at || 0) + 1, Math.min((c.bg.at || 0) + 15, t)); set({ bg: { ...c.bg, to }, seconds: to - (c.bg.at || 0) }); }} />
                    <select value={c.bg.fit || "fill"} onChange={(e) => set({ bg: { ...c.bg, fit: e.target.value } })} title="Fill the tall frame, or show the whole picture with blurred edges">
                      <option value="fill">Fill</option>
                      <option value="whole">Whole frame</option>
                    </select>
                    <label className="check tight" title="Play the clip's own sound under the card (quieter under a voice-over)">
                      <input type="checkbox" checked={!!c.bg.sound} onChange={(e) => set({ bg: { ...c.bg, sound: e.target.checked } })} /> Sound
                    </label>
                  </>
                )}
                {c.bg.type === "color" && <input type="color" value={c.bg.color} onChange={(e) => set({ bg: { ...c.bg, color: e.target.value } })} />}
                {c.bg.type === "image" && <ImagePick label="picture" value={c.bg.image} onPick={upload} onClear={(a) => set({ bg: { ...c.bg, image: a } })} assetUrl={assetUrl} />}
              </div>
            </div>
          )}
          <div className="field">
            <label>Logo</label>
            <div className="row wrap tightrow">
              <ImagePick label="logo" value={c.logo?.image} onPick={upload} onClear={(a) => set({ logo: a ? { image: a, pos: c.logo?.pos || "top", size: c.logo?.size || 0.45 } : null })} assetUrl={assetUrl} />
              {c.logo?.image && (
                <select value={c.logo.pos} onChange={(e) => set({ logo: { ...c.logo, pos: e.target.value } })}>
                  <option value="top">Top</option>
                  <option value="center">Middle</option>
                  <option value="bottom">Bottom</option>
                </select>
              )}
            </div>
          </div>
          <div className="field wide">
            <label>Voice-over <span className="muted">optional, spoken while the card shows</span></label>
            <input value={c.voiceText || ""} onChange={(e) => set({ voiceText: e.target.value })} placeholder="e.g. Can one AI model stop credit fraud in real time? Watch this." />
          </div>
        </div>
      </div>
    </div>
  );
}
