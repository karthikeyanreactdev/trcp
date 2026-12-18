import { useEffect, useMemo, useRef, useState } from "react";
import { getItem, setItem } from "./store.js";
import { api, fmt, waitForJob } from "./api.js";
import Icon from "./Icon.jsx";
import { ScriptEditor } from "./ScriptEditor.jsx";
import { toSrt } from "./subs.js";
import { ChapterStudio } from "./ChapterStudio.jsx";
import { ShortsStudio } from "./ShortsStudio.jsx";
import { ShortsStudio3 } from "./ShortsStudio3.jsx";
import { ShortsStudio4 } from "./ShortsStudio4.jsx";
import { ShortsStudio5 } from "./ShortsStudio5.jsx";
import { SignalsStudio1 } from "./SignalsStudio1.jsx";
import { LanguagePicker } from "./LanguagePicker.jsx";
import { AppBar, ThemeSwitch } from "./AppBar.jsx";
import { go, inStudio, onRoute, toolOf, toolPath } from "./route.js";

const SETTINGS_TAB = "settings.tab";
// Opens Settings at one of its sections (general, ai, models, storage).
export function openSettings(section) {
  try {
    sessionStorage.setItem(SETTINGS_TAB, section);
  } catch {
    /* no sessionStorage */
  }
  go("/settings");
}

export const WPS = 1.6; // Tamil words spoken per second at normal speed (estimate)
export const wpsFor = (langStyle) => (langStyle === "english" ? 2.4 : WPS); // English is faster in words

const DEFAULT_CFG = {
  targetMinutes: 8,
  style: "engaging and suspenseful, like a friend telling the story",
  langStyle: "tanglish",
  voice: "ta-IN-PallaviNeural",
  aspect: "16:9",
  resolution: 1080,
  fit: "pad",
  shortsSplitSeconds: 0,
  bgVolume: 0.12,
  matchLength: true,
  voiceSpeed: 15,
  engine: "ollama",
  ollamaModel: "gemma3:12b",
};
const EMPTY_META = { title: "", year: "", language: "Tamil", useOnline: false, notes: "" };

// [value sent to the AI, label]. "conversation-…" values switch the AI to retelling an event
// (a talk, or a moderator with speakers) instead of a movie story.
const TONES = [
  ["engaging and suspenseful, like a friend telling the story", "Engaging and suspenseful"],
  ["dramatic and cinematic", "Dramatic and cinematic"],
  ["light and funny", "Light and funny"],
  ["calm and documentary-like", "Calm, documentary-like"],
  ["conversation-talk", "Conversation · single presentation"],
  ["conversation-panel", "Conversation · moderator & speakers"],
];
const TONE_NOTES = {
  "conversation-talk": "A narrator retells one person's talk or presentation: who they are, each main point, the examples and numbers, and the conclusion.",
  "conversation-panel": "A narrator retells a discussion: who the moderator and speakers are, what's asked, how each one answers, and where they agree or differ.",
};

const STEPS = [
  { id: 1, label: "Movie & story", icon: "source" },
  { id: 2, label: "Write script", icon: "script" },
  { id: 3, label: "Edit scenes", icon: "edit" },
  { id: 4, label: "Voice & video", icon: "mic" },
];

// Parler and Gemini voices have no speed setting of their own (speed is applied afterwards),
// so they default to 0%; Edge voices sound best a little faster than normal.
const ownPace = (v) => typeof v === "string" && (v.startsWith("parler:") || v.startsWith("gemini:"));

// Rough Gemini voice cost for a script, in rupees. Google charges for the audio it returns:
// US$0.00225 per 10 s until 31 Dec 2026, US$0.0045 from 1 Jan 2027 (Flash TTS, paid tier).
// Text input costs almost nothing. One request per scene (two for a very long scene); the
// hook is spoken with the first scene and the outro with the last, as the render does.
const INR_PER_USD = 90; // approximate; the bill shows the real rupee amount
function geminiEstimate(script, now = new Date()) {
  const narr = script.scenes.map((s) => s.narration || "");
  if (narr.length) {
    narr[0] = `${script.hook || ""} ${narr[0]}`;
    narr[narr.length - 1] += ` ${script.outro || ""}`;
  }
  const requests = narr.reduce((n, t) => n + Math.max(1, Math.ceil(t.length / 1500)), 0);
  const seconds = narr.reduce((a, t) => a + words(t), 0) / WPS; // Gemini speaks at its own pace
  const usdPer10s = now < new Date("2027-01-01T00:00:00") ? 0.00225 : 0.0045;
  const inr = (seconds / 10) * usdPer10s * INR_PER_USD;
  return { requests, inr, inrGst: inr * 1.18 };
}
const rupees = (x) => (x < 1 ? `₹${x.toFixed(2)}` : `₹${Math.round(x)}`);

// Saved on the Mac (workspace/state.json) through store.js, not in the browser.
function load(key, fallback) {
  const v = getItem(key);
  if (v == null) return fallback;
  return fallback && typeof fallback === "object" && !Array.isArray(fallback) ? { ...fallback, ...v } : v;
}
function save(key, value) {
  setItem(key, value);
}
export function words(t) {
  return String(t || "").split(/\s+/).filter(Boolean).length;
}
function bytes(n) {
  if (n > 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n > 1e6) return `${Math.round(n / 1e6)} MB`;
  return `${Math.round(n / 1e3)} KB`;
}

// Without the other tools there is no side menu: the studio fills the page, and Models, Storage, the AI
// and the theme are on the Settings page (/settings). true brings back the side menu and the others (Movie recap,
// Chapters, Shorts v2-v5, Library); their pages still open from a link such as /shorts5/<id>.
const ALL_TOOLS = false;

export default function App() {
  const [voices, setVoices] = useState({});
  const [engines, setEngines] = useState([]);
  const [ollama, setOllama] = useState({ running: false, models: [] });
  const [whisper, setWhisper] = useState({ installed: false, model: false });
  const [movie, setMovie] = useState(() => load("recap.movie", null));
  const [srt, setSrt] = useState({ name: "", text: "" });
  const [meta, setMeta] = useState(() => load("recap.meta", EMPTY_META));
  const [cfg, setCfg] = useState(() => load("recap.cfg", DEFAULT_CFG));
  const [script, setScriptRaw] = useState(() => load("recap.script", { script: null }).script);
  // A saved later step without a script (e.g. after New project) falls back to step 1.
  const [step, setStep] = useState(() => { const s = load("recap.step", 1); return s > 2 && !load("recap.script", { script: null }).script ? 1 : s; });
  const [job, setJob] = useState(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [result, setResult] = useState(null);
  const [runId, setRunId] = useState("");
  const [runs, setRuns] = useState([]);
  const [storage, setStorage] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [modelsOpen, setModelsOpen] = useState(false);
  // Which tool is open: the recap steps, or YouTube chapters for a full video.
  const [mode, setModeRaw] = useState(toolOf);
  const setMode = (m) => go(toolPath(m));
  useEffect(() => onRoute(() => inStudio() && setModeRaw(toolOf())), []);
  useEffect(() => save("app.mode", mode), [mode]);
  const ask = (opts) => new Promise((resolve) => setDialog({ danger: true, ...opts, resolve }));
  const closeDialog = (answer) => {
    dialog?.resolve(answer);
    setDialog(null);
  };
  const undoStack = useRef([]);
  const [undoCount, setUndoCount] = useState(0);

  // Script edits go through here so they can be undone.
  const setScript = (next, { undoable = true } = {}) => {
    if (undoable && script) {
      undoStack.current = [...undoStack.current.slice(-39), script];
      setUndoCount(undoStack.current.length);
    }
    setScriptRaw(next);
  };
  const undo = () => {
    const prev = undoStack.current.pop();
    setUndoCount(undoStack.current.length);
    if (prev) setScriptRaw(prev);
  };

  useEffect(() => {
    let stop = false;
    (async () => {
      for (let i = 0; i < 10 && !stop; i++) {
        try {
          setVoices(await api.voices());
          setEngines(await fetch("/api/engines").then((r) => r.json()));
          setOllama(await fetch("/api/ollama/models").then((r) => r.json()));
          setWhisper(await fetch("/api/whisper").then((r) => r.json()));
          // The remembered movie may have been deleted or moved since last time.
          const saved = load("recap.movie", null);
          if (saved?.path) api.localMovie(saved.path).then(setMovie).catch(() => setMovie(null));
          return;
        } catch {
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
    })();
    return () => (stop = true);
  }, []);

  const refreshLibrary = () => {
    fetch("/api/runs").then((r) => r.json()).then(setRuns).catch(() => {});
    fetch("/api/storage").then((r) => r.json()).then(setStorage).catch(() => {});
  };
  useEffect(refreshLibrary, [busy]);

  useEffect(() => save("recap.meta", meta), [meta]);
  useEffect(() => save("recap.cfg", cfg), [cfg]);
  useEffect(() => save("recap.script", { script }), [script]);
  useEffect(() => save("recap.step", step), [step]);
  useEffect(() => save("recap.movie", movie), [movie]);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 3500);
    return () => clearTimeout(t);
  }, [notice]);

  const setM = (k) => (e) => setMeta({ ...meta, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  const setC = (k, num) => (e) =>
    setCfg({ ...cfg, [k]: e.target.type === "checkbox" ? e.target.checked : num ? Number(e.target.value) : e.target.value });

  async function runJob(label, url, body, onDone) {
    setError("");
    setBusy(label);
    setJob(null);
    try {
      const { jobId, already } = await api.post(url, body);
      if (already) setNotice("A render is already running. Showing its progress instead of starting another.");
      const r = await waitForJob(jobId, setJob);
      onDone(r);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  async function openRun(id) {
    setError("");
    try {
      const r = await fetch(`/api/runs/${encodeURIComponent(id)}`).then((x) => x.json());
      if (r.error) throw new Error(r.error);
      setScript(r.script);
      setResult(r.result);
      setRunId(id);
      if (r.config) {
        const { targetSeconds, ...rest } = r.config;
        setCfg((c) => ({ ...c, ...rest, ...(targetSeconds ? { targetMinutes: Math.round(targetSeconds / 30) / 2 } : {}) }));
      }
      if (r.movie) setMovie(await api.localMovie(r.movie.path));
      else setNotice("Script opened. Load the same movie in step 1 to re-render it.");
      setStep(4);
    } catch (e) {
      setError(e.message);
    }
  }

  async function deleteRun(r) {
    const ok = await ask({
      title: "Delete this video?",
      message: `"${r.title}" from ${r.id.slice(0, 10)}, with its Shorts parts and captions, will be removed from this computer. This can't be undone.`,
      confirm: "Delete video",
    });
    if (!ok) return;
    await fetch(`/api/runs/${encodeURIComponent(r.id)}`, { method: "DELETE" });
    if (r.id === runId) {
      setResult(null);
      setRunId("");
    }
    setNotice("Video deleted.");
    refreshLibrary();
  }

  async function clearStorage(kind, label) {
    const ok = await ask({
      title: `Delete all ${label}?`,
      message:
        kind === "uploads"
          ? "The copies of movies you uploaded are removed. Movies you picked by file path are not touched. This can't be undone."
          : kind === "videos"
            ? "Every finished video in the library, with its Shorts parts and captions, is removed. This can't be undone."
            : "Subtitles made with Whisper are removed. This can't be undone.",
      confirm: "Delete all",
    });
    if (!ok) return;
    await fetch(`/api/storage/${kind}`, { method: "DELETE" });
    if (kind === "videos") {
      setResult(null);
      setRunId("");
    }
    if (kind === "uploads" && movie?.path?.includes("/workspace/uploads/")) setMovie(null);
    if (kind === "subtitles" && srt.url) setSrt({ name: "", text: "" });
    setNotice(`Cleared ${label}.`);
    refreshLibrary();
  }

  async function newProject() {
    if (
      script &&
      !(await ask({
        title: "Start a new project?",
        message: "The current script and settings for this movie are cleared from the editor. Finished videos stay in the library.",
        confirm: "Start new",
        danger: false,
      }))
    )
      return;
    setScriptRaw(null);
    undoStack.current = [];
    setUndoCount(0);
    setMeta(EMPTY_META);
    setSrt({ name: "", text: "" });
    setMovie(null);
    setResult(null);
    setRunId("");
    setStep(1);
  }

  const transcribe = () =>
    runJob("transcribe", "/api/transcribe", { moviePath: movie.path, language: meta.language }, (r) =>
      setSrt({ name: r.name, text: r.srtText, url: r.url })
    );

  const generate = () =>
    runJob(
      "script",
      "/api/script",
      {
        ...meta,
        srtText: srt.text,
        targetMinutes: cfg.targetMinutes,
        style: cfg.style,
        langStyle: cfg.langStyle,
        movieDuration: movie?.duration,
        engine: cfg.engine,
        ollamaModel: cfg.ollamaModel,
      },
      (r) => {
        setScript(r.script);
        setResult(null);
        setRunId("");
        setStep(3);
      }
    );

  const onRendered = (r) => {
    setResult(r);
    setRunId(r.base.split("/").filter(Boolean).pop());
  };
  // After a reload (or in another tab), pick up a render that is still running on the server
  // instead of showing an idle page that invites a second, duplicate render.
  useEffect(() => {
    let stop = false;
    fetch("/api/render/active")
      .then((r) => r.json())
      .then(async ({ jobId }) => {
        if (!jobId || stop) return;
        setBusy("render");
        if (script) setStep(4); // the sidebar shows the progress either way
        try {
          onRendered(await waitForJob(jobId, (j) => !stop && setJob(j)));
        } catch (e) {
          if (!stop) setError(e.message);
        } finally {
          if (!stop) setBusy("");
        }
      })
      .catch(() => {});
    return () => {
      stop = true;
    };
  }, []);

  const render = () =>
    runJob(
      "render",
      "/api/render",
      { moviePath: movie.path, script, srtText: srt.text || "", config: { ...cfg, targetSeconds: Math.round(cfg.targetMinutes * 60) } },
      onRendered
    );

  const estSeconds = useMemo(() => {
    if (!script) return 0;
    const w = words(script.hook) + words(script.outro) + script.scenes.reduce((a, s) => a + words(s.narration), 0);
    const moments = script.scenes.reduce((a, s) => a + (Number(s.movieMoment?.seconds) || 0), 0);
    return w / wpsFor(cfg.langStyle) / (1 + (cfg.voiceSpeed ?? (ownPace(cfg.voice) ? 0 : 15)) / 100) + moments;
  }, [script, cfg.voiceSpeed, cfg.langStyle]);

  const speakerCount = script ? script.scenes.reduce((a, s) => a + (s.clips || []).filter((c) => c.speaker).length, 0) : 0;
  const momentCount = script ? script.scenes.filter((s) => Number(s.movieMoment?.seconds) > 0).length : 0;

  const canScript = (srt.text || (meta.useOnline && meta.title)) && !busy;
  const ai = {
    engine: cfg.engine,
    ollamaModel: cfg.ollamaModel,
    langStyle: cfg.langStyle,
    style: cfg.style,
    srtText: srt.text,
    movieDuration: movie?.duration,
  };
  const done = { 1: !!(movie && (srt.text || meta.useOnline)), 2: !!script, 3: !!script && (step === 4 || !!result), 4: !!result };
  const reachable = (id) => id <= 2 || !!script;
  // Which step a running job belongs to, so the sidebar can show its progress.
  const busyStep = { transcribe: 1, script: 2, polish: 3, speakers: 3, render: 4 }[busy];
  const nextStep = STEPS.find((s) => s.id > step && !done[s.id])?.id;
  const stepState = (id) =>
    id === step && mode === "recap" ? "current" : done[id] ? "done" : !reachable(id) ? "locked" : id === nextStep ? "next" : "todo";
  const STATE_TEXT = { current: "Open", done: "Done", next: "Up next", locked: "Needs a script", todo: "Not started" };

  return (
    <>
    <AppBar />
    <div className={`shell${ALL_TOOLS ? "" : " noside"}`}>
      {ALL_TOOLS && <aside className="side">
        {ALL_TOOLS && <>
        <button className="ghost newbtn" onClick={newProject} disabled={!!busy}>
          <Icon name="new" /> New project
        </button>

        <div className="sidehead navhead"><span>Movie recap</span></div>
        <nav className="steps" aria-label="Steps">
          {STEPS.map((s) => {
            const st = stepState(s.id);
            const working = busyStep === s.id && job;
            const pct = working ? Math.round((job.progress || 0) * 100) : 0;
            return (
              <button
                key={s.id}
                className={`stepbtn ${st}${working ? " working" : ""}`}
                disabled={!reachable(s.id)}
                onClick={() => {
                  setMode("recap");
                  setStep(s.id);
                }}
                aria-current={st === "current" && mode === "recap" ? "step" : undefined}
              >
                <span className="dot">
                  {st === "done" && !working ? <Icon name="check" size={13} /> : st === "locked" ? <Icon name="lock" size={12} /> : s.id}
                </span>
                <span className="steptext">
                  <span className="steplabel">{s.label}</span>
                  <span className="stepstate">{working ? `Working… ${pct}%` : STATE_TEXT[st]}</span>
                  {working && <span className="stepbar"><span style={{ width: `${pct}%` }} /></span>}
                </span>
                <Icon name={s.icon} className="stepicon" />
              </button>
            );
          })}
        </nav>

        <div className="sidehead navhead"><span>Studios</span></div>
        </>}
        <nav className="sidenav" aria-label="Studios">
          {[
            ["chapters", "list", "Chapters", "Chapters, thumbnails and transcript for a full video"],
            ["shorts", "phone", "Shorts v2", "A vertical Short from a talk, pitch or interview: cards, speaker framing, captions, name straps"],
            ["shorts3", "phone", "Shorts v3", "Shorts v2 plus: your Bold / Fresh / Insightful lines first (found in the subtitles, up to 20 s, with a flag top right), then the key-point scenes; every speaker named"],
            ["shorts4", "phone", "Shorts v4", "Shorts v4: starts as a copy of v3, with its own projects"],
            ["shorts5", "phone", "Shorts v5", "Shorts v5: a copy of v4, plus Graphic video (a talk turned into animated scenes: graphics only, corner inset or split screen)"],
            ["signals1", "phone", "Signals v1", "Signals v1: starts as a copy of v5 (Graphic video included), with its own projects"],
          ].filter(([m]) => ALL_TOOLS || m === "signals1").map(([m, ic, label, title]) => (
            <button key={m} className={`navitem${mode === m ? " on" : ""}`} onClick={() => setMode(ALL_TOOLS && mode === m ? "recap" : m)} title={title} aria-current={mode === m ? "page" : undefined}>
              <Icon name={ic} /> <span>{label}</span>
            </button>
          ))}
          <button className="navitem" onClick={() => setModelsOpen(true)} title="Download and manage the AI models">
            <Icon name="download" /> <span>Models</span>
          </button>
        </nav>

        {ALL_TOOLS && <>
        <div className="sidehead">
          <span>Library</span>
          <span className="count">{runs.length}</span>
        </div>
        <div className="library">
          {runs.length === 0 && <p className="empty">Finished videos appear here.</p>}
          {runs.map((r) => (
            <div key={r.id} className={`libitem${r.id === runId ? " on" : ""}`}>
              <button className="libopen" onClick={() => openRun(r.id)} disabled={!!busy} title="Open to edit and re-render">
                <b>{r.title}</b>
                <span>
                  {r.id.slice(5, 10)} {r.id.slice(11, 16).replace("-", ":")}
                  {r.voiceRate != null && ` · voice ${r.voiceRate >= 0 ? "+" : ""}${r.voiceRate}%`}
                </span>
              </button>
              <button className="iconbtn danger" onClick={() => deleteRun(r)} disabled={!!busy} title="Delete this video">
                <Icon name="trash" />
              </button>
            </div>
          ))}
        </div>

        </>}
        {storage && (
          <details className="storage">
            <summary><Icon name="disk" /> Storage · {bytes(storage.videos.bytes + storage.uploads.bytes + storage.subtitles.bytes)}</summary>
            {[
              ["videos", "finished videos", storage.videos],
              ["uploads", "uploaded movie copies", storage.uploads],
              ["subtitles", "made subtitles", storage.subtitles],
            ].map(([k, label, s]) => (
              <div key={k} className="storerow">
                <span>
                  {label[0].toUpperCase() + label.slice(1)}
                  <small>{s.count} · {bytes(s.bytes)}</small>
                </span>
                <button className="ghost sm" onClick={() => clearStorage(k, label)} disabled={!s.count || !!busy}>Clear</button>
              </div>
            ))}
          </details>
        )}
      </aside>}

      {dialog && <ConfirmDialog {...dialog} onClose={closeDialog} />}
      {modelsOpen && (
        <ModelsDialog
          onClose={() => {
            setModelsOpen(false);
            // A model may have been downloaded: refresh what the steps know about.
            fetch("/api/ollama/models").then((r) => r.json()).then(setOllama).catch(() => {});
            fetch("/api/whisper").then((r) => r.json()).then(setWhisper).catch(() => {});
          }}
        />
      )}
      <main className="main">
        {error && (
          <div className="toast err">
            <span>{error}</span>
            <button className="iconbtn" onClick={() => setError("")} title="Dismiss"><Icon name="x" /></button>
          </div>
        )}
        {notice && <div className="toast ok">{notice}</div>}

        {mode === "chapters" && (
          <Panel title="Chapters" sub="For a full video of your own: chapters with thumbnails and a transcript that follows along, ready to paste into YouTube.">
            <ChapterStudio cfg={cfg} setCfg={setCfg} engines={engines} ollama={ollama} whisper={whisper} setError={setError} setNotice={setNotice} />
          </Panel>
        )}

        {mode === "shorts" && (
          <Panel title="Shorts v2" sub="A vertical Short from a talk, pitch, panel or interview: cards before and after, the speaker kept in frame, big captions and a name strap. Saved on this Mac.">
            <ShortsStudio cfg={cfg} setCfg={setCfg} engines={engines} ollama={ollama} whisper={whisper} setError={setError} setNotice={setNotice} />
          </Panel>
        )}

        {mode === "shorts3" && (
          <Panel title="Shorts v3" sub="Like Shorts v2, plus: your Bold, Fresh and Insightful lines play first (found in the subtitles, up to 20 s, each with its flag top right), then the key-point scenes. Every speaker named and kept in frame. Saved on this Mac.">
            <ShortsStudio3 cfg={cfg} setCfg={setCfg} engines={engines} ollama={ollama} whisper={whisper} setError={setError} setNotice={setNotice} />
          </Panel>
        )}

        {mode === "shorts4" && (
          <Panel title="Shorts v4" sub="A copy of Shorts v3 (lines first, key-point scenes, every speaker named and kept in frame) with its own projects, for the new requirements. Saved on this Mac.">
            <ShortsStudio4 cfg={cfg} setCfg={setCfg} engines={engines} ollama={ollama} whisper={whisper} setError={setError} setNotice={setNotice} />
          </Panel>
        )}

        {mode === "shorts5" && (
          <Panel title="Shorts v5" sub="Everything in Shorts v4, plus Graphic video: the talk turned into animated scenes (graphics only, corner inset or split screen). Its own projects. Saved on this Mac.">
            <ShortsStudio5 cfg={cfg} setCfg={setCfg} engines={engines} ollama={ollama} whisper={whisper} setError={setError} setNotice={setNotice} />
          </Panel>
        )}

        {mode === "settings" && (
          <SettingsPage
            cfg={cfg}
            setCfg={setCfg}
            engines={engines}
            ollama={ollama}
            whisper={whisper}
            storage={storage}
            busy={busy}
            clearStorage={clearStorage}
            onModelsChanged={() => {
              fetch("/api/ollama/models").then((r) => r.json()).then(setOllama).catch(() => {});
              fetch("/api/whisper").then((r) => r.json()).then(setWhisper).catch(() => {});
            }}
          />
        )}

        {mode === "signals1" && (
          <Panel title="Studio" sub="Turn a talk, pitch, panel or interview into short videos. Add a video to start, or open one of your projects.">
            <SignalsStudio1 cfg={cfg} setCfg={setCfg} engines={engines} ollama={ollama} whisper={whisper} setError={setError} setNotice={setNotice} />
          </Panel>
        )}

        {mode === "recap" && step === 1 && (
          <Panel title="Movie & story" sub="Load the movie, then give the AI the story: subtitles, Wikipedia, or both.">
            <MovieSource movie={movie} setMovie={setMovie} meta={meta} setMeta={setMeta} setError={setError} />
            <div className="card">
              <h3>Subtitles</h3>
              <div className="grid2">
                <div className="field">
                  <label>Have a subtitles file?</label>
                  <label className="btn ghost">
                    <Icon name="folder" /> Choose .srt, .vtt or .txt…
                    <input type="file" accept=".srt,.vtt,.txt,text/vtt,text/plain" hidden onChange={async (e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (!f) return;
                      try {
                        setError("");
                        setSrt({ name: f.name, text: toSrt(f.name, await f.text()) });
                      } catch (err) {
                        setError(err.message);
                      }
                    }} />
                  </label>
                  <p className="hint">Gives exact scene times so clips match the narration. English or Tamil. A .txt needs a time on each line.</p>
                </div>
                <div className="field">
                  <label>No subtitles? Make them from the audio</label>
                  <button className="ghost" onClick={transcribe} disabled={!movie || !!busy || !whisper.installed || !whisper.model}>
                    <Icon name="wand" /> {busy === "transcribe" ? "Making subtitles…" : "Make subtitles with Whisper"}
                  </button>
                  <p className="hint">
                    {!movie ? "Load the movie first." : !whisper.installed || !whisper.model ? "Whisper isn't set up yet." : "Runs on this Mac, about 10-20 min for a full movie."}
                  </p>
                </div>
              </div>
              {srt.name && (
                <div className="pill ok">
                  <Icon name="check" /> {srt.name} · {srt.text.split("-->").length - 1} lines
                  {srt.url && <> · <a href={srt.url} download>download</a></>}
                  <button className="iconbtn" onClick={() => setSrt({ name: "", text: "" })} title="Remove"><Icon name="x" /></button>
                </div>
              )}
              {busy === "transcribe" && job && <JobStatus job={job} />}
            </div>
            <fieldset className="card lock" disabled={busy === "script"}>
              <h3>Story details</h3>
              {busy === "script" && <p className="hint locknote"><Icon name="lock" size={13} /> Locked while the script is being written.</p>}
              <div className="grid3">
                <div className="field">
                  <label>Movie title</label>
                  <input value={meta.title} onChange={setM("title")} placeholder="e.g. Vikram Vedha" />
                </div>
                <div className="field">
                  <label>Year</label>
                  <input value={meta.year} onChange={setM("year")} placeholder="2017" />
                </div>
                <div className="field">
                  <label>Original language</label>
<LanguagePicker value={meta.language} onChange={(language) => setMeta({ ...meta, language })} />
                </div>
              </div>
              <label className="check">
                <input type="checkbox" checked={meta.useOnline} onChange={setM("useOnline")} />
                Also get the full story online (Wikipedia), so the ending and plot are correct
              </label>
              <div className="field">
                <label>Extra instructions (optional)</label>
                <textarea rows={2} value={meta.notes} onChange={setM("notes")} placeholder="e.g. Focus on the villain's backstory; explain the interval twist clearly" />
              </div>
            </fieldset>
            <StepNav next={() => setStep(2)} nextLabel="Next: write script" />
          </Panel>
        )}

        {mode === "recap" && step === 2 && (
          <Panel title="Write the script" sub="Pick the length and style, then let the AI write the scenes.">
            <fieldset className="card lock" disabled={busy === "script"}>
              <div className="grid3">
                <div className="field">
                  <label>Recap length <b>{cfg.targetMinutes} min</b></label>
                  <input type="range" min={1} max={15} step={0.5} value={cfg.targetMinutes} onChange={setC("targetMinutes", true)} />
                </div>
                <div className="field">
                  <label>Language style</label>
                  <div className="seg">
                    <button className={cfg.langStyle === "tanglish" ? "on" : ""} onClick={() => setCfg({ ...cfg, langStyle: "tanglish" })}>Tanglish</button>
                    <button className={cfg.langStyle === "tamil" ? "on" : ""} onClick={() => setCfg({ ...cfg, langStyle: "tamil" })}>Pure Tamil</button>
                    <button className={cfg.langStyle === "english" ? "on" : ""} onClick={() => setCfg({ ...cfg, langStyle: "english" })}>English</button>
                  </div>
                </div>
                <div className="field">
                  <label>Tone</label>
                  <select value={cfg.style} onChange={setC("style")}>
                    <optgroup label="Movie recap">
                      {TONES.filter(([v]) => !v.startsWith("conversation")).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </optgroup>
                    <optgroup label="Conversation (talks, events)">
                      {TONES.filter(([v]) => v.startsWith("conversation")).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </optgroup>
                    {!TONES.some(([v]) => v === cfg.style) && <option value={cfg.style}>{cfg.style}</option>}
                  </select>
                </div>
              </div>
              <p className="hint">
                {cfg.langStyle === "tanglish"
                  ? "Tanglish: Tamil sentences with everyday English words (hero, police, twist, climax), like most Tamil recap channels."
                  : cfg.langStyle === "english"
                    ? "English: the whole recap in simple spoken English. Pick an English voice in step 4."
                    : "Pure Tamil: Tamil words only."}
                {TONE_NOTES[cfg.style] && <><br />{TONE_NOTES[cfg.style]}</>}
              </p>
              {busy === "script" && <p className="hint locknote"><Icon name="lock" size={13} /> Locked while the script is being written.</p>}
            </fieldset>
            <div className="card">
              <h3>Who writes it</h3>
              <fieldset className="lock" disabled={busy === "script"}>
                <EnginePicker cfg={cfg} setCfg={setCfg} engines={engines} ollama={ollama} meta={meta} />
              </fieldset>
              {cfg.engine !== "chat" ? (
                <>
                  <div className="actions">
                    <button onClick={generate} disabled={!canScript}>
                      <Icon name="sparkle" /> {busy === "script" ? "Writing script…" : script ? "Write a new script" : cfg.langStyle === "english" ? "Write English script" : "Write Tamil script"}
                    </button>
                    {!srt.text && !meta.useOnline && <span className="hint warn">Add subtitles or turn on the online story in step 1.</span>}
                    {script && !busy && <span className="hint">This replaces the current script (you can undo in the editor).</span>}
                  </div>
                  {busy === "script" && job && <JobStatus job={job} />}
                </>
              ) : (
                <ChatScript
                  body={{ ...meta, srtText: srt.text, targetMinutes: cfg.targetMinutes, style: cfg.style, langStyle: cfg.langStyle, movieDuration: movie?.duration }}
                  ready={!!canScript}
                  movieDuration={movie?.duration}
                  setError={setError}
                  onScript={(s) => {
                    setScript(s);
                    setResult(null);
                    setStep(3);
                  }}
                />
              )}
            </div>
            <StepNav back={() => setStep(1)} next={script ? () => setStep(3) : null} nextLabel="Next: edit scenes" />
          </Panel>
        )}

        {mode === "recap" && step === 3 && script && (
          <Panel title="Edit scenes" sub="Rewrite any scene with AI, add or remove scenes, and fix the flow before making the video.">
            <ScriptEditor
              script={script}
              setScript={setScript}
              undo={undo}
              canUndo={undoCount > 0}
              estSeconds={estSeconds}
              target={cfg.targetMinutes * 60}
              speed={cfg.voiceSpeed ?? (ownPace(cfg.voice) ? 0 : 15)}
              wps={wpsFor(cfg.langStyle)}
              movieDuration={movie?.duration}
              ai={ai}
              busy={busy}
              runJob={runJob}
              job={job}
              setError={setError}
            />
            <ScriptCheck script={script} setScript={setScript} srtText={srt.text || ""} movieDuration={movie?.duration} style={cfg.style} />
            <StepNav back={() => setStep(2)} next={() => setStep(4)} nextLabel="Next: voice & video" />
          </Panel>
        )}

        {mode === "recap" && step === 4 && script && (
          <Panel title="Voice & video" sub="Choose the voice and format, then render. Change anything and render again as often as you like.">
            <div className="card">
              <h3>Voice</h3>
              <VoiceControls cfg={cfg} setCfg={setCfg} voices={voices} script={script} busy={busy} setError={setError} />
            </div>
            <div className="card">
              <h3>Video</h3>
              <div className="grid3">
                <div className="field">
                  <label>Format</label>
                  <div className="seg">
                    <button className={cfg.aspect === "16:9" ? "on" : ""} onClick={() => setCfg({ ...cfg, aspect: "16:9", fit: "pad" })}>16:9 YouTube</button>
                    <button className={cfg.aspect === "9:16" ? "on" : ""} onClick={() => setCfg({ ...cfg, aspect: "9:16", fit: "blur" })}>9:16 Shorts</button>
                  </div>
                </div>
                <div className="field">
                  <label>Fill frame</label>
                  <select value={cfg.fit} onChange={setC("fit")}>
                    {cfg.aspect === "9:16" ? (
                      <>
                        <option value="blur">Blurred background</option>
                        <option value="crop">Crop to fill</option>
                        <option value="speaker">Follow the speaker</option>
                      </>
                    ) : (
                      <>
                        <option value="pad">Letterbox</option>
                        <option value="crop">Crop to fill</option>
                      </>
                    )}
                  </select>
                  {cfg.aspect === "9:16" && cfg.fit === "speaker" && (
                    <span className="hint">Keeps the person who is talking in frame, by finding faces in each clip. Shots with nobody clear to follow use the blurred background.</span>
                  )}
                </div>
                <div className="field">
                  <label>Resolution</label>
                  <select value={cfg.resolution} onChange={setC("resolution", true)}>
                    <option value={1080}>1080p</option>
                    <option value={720}>720p (faster)</option>
                  </select>
                </div>
                <div className="field">
                  <label>Split into Shorts parts</label>
                  <select value={cfg.shortsSplitSeconds} onChange={setC("shortsSplitSeconds", true)}>
                    <option value={0}>No, one video</option>
                    <option value={60}>≤ 60 s parts</option>
                    <option value={90}>≤ 90 s parts</option>
                    <option value={175}>≤ 3 min parts</option>
                  </select>
                </div>
                <div className="field">
                  <label>Movie sound under voice <b>{Math.round(cfg.bgVolume * 100)}%</b></label>
                  <input type="range" min={0} max={0.5} step={0.01} value={cfg.bgVolume} onChange={setC("bgVolume", true)} />
                </div>
                <div className="field">
                  <label>Movie moments fade in <b>{cfg.momentFade ?? 0.8} s</b></label>
                  <input type="range" min={0.2} max={2} step={0.1} value={cfg.momentFade ?? 0.8} onChange={setC("momentFade", true)} />
                  <span className="hint">{momentCount ? `${momentCount} scene${momentCount > 1 ? "s" : ""} let the movie speak. Set them in Edit scenes.` : "Let the movie speak after a scene: set it under that scene in Edit scenes."}</span>
                </div>
                <div className="field">
                  <label>Length</label>
                  <label className="check tight">
                    <input type="checkbox" checked={cfg.matchLength} onChange={setC("matchLength")} />
                    Speed up voice if longer than {cfg.targetMinutes} min
                  </label>
                </div>
                <div className="field">
                  <label>Name tags</label>
                  <label className="check tight">
                    <input type="checkbox" checked={!!cfg.nameTags} onChange={setC("nameTags")} />
                    Show who's speaking (name and company)
                  </label>
                  <label className="check tight">
                    <input type="checkbox" checked={cfg.characterCards !== false} onChange={(e) => setCfg((c) => ({ ...c, characterCards: e.target.checked }))} />
                    Character name cards (movies: the first time a main character appears)
                  </label>
                  <span className="hint">
                    {speakerCount
                      ? `${speakerCount} clips have a speaker name. A tag shows for a few seconds when a new person starts talking.`
                      : "Uses the speaker names in Edit scenes (Find who's speaking). No names yet, so no tags."}
                  </span>
                </div>
              </div>
              {cfg.targetMinutes > 3 && cfg.aspect === "9:16" && !cfg.shortsSplitSeconds && (
                <p className="hint warn">Shorts can be at most 3 minutes. Pick a split option to post this as a Shorts series.</p>
              )}
            </div>
            <div className="renderbar">
              <div>
                <b>{script.movie_title || meta.title || "Recap"}</b>
                <span className="muted"> · {script.scenes.length} scenes · about {fmt(estSeconds)}</span>
                {cfg.voice?.startsWith("gemini:") && (() => {
                  const g = geminiEstimate(script);
                  return (
                    <div className="cost">
                      <span>
                        Gemini voice: about <b>{rupees(g.inr)}</b> ({rupees(g.inrGst)} with 18% GST) on a paid key, ₹0 on a free key
                        {" · "}{g.requests} request{g.requests === 1 ? "" : "s"}
                      </span>
                      {g.requests > 10 && (
                        <span className="warn">
                          Free keys allow 10 requests a day, so this needs a paid key or {Math.ceil(g.requests / 10)} days.
                          Voiced scenes are saved: rendering again later only requests the rest.
                        </span>
                      )}
                      <span className="faint">Estimate for a first render at about ₹{INR_PER_USD}/US$. Re-renders reuse saved scenes and cost nothing; each preview is one request.</span>
                    </div>
                  );
                })()}
                {!movie && <div className="hint warn">Load the movie file in step 1 first.</div>}
              </div>
              <button className="big" onClick={render} disabled={!movie || !!busy}>
                <Icon name="play" /> {busy === "render" ? "Rendering…" : result ? "Render again" : "Render video"}
              </button>
            </div>
            {busy === "render" && job && <JobStatus job={job} />}
            {result && <Results result={result} />}
            <StepNav back={() => setStep(3)} />
          </Panel>
        )}

        {mode === "recap" && (
          <footer className="foot">
            Runs on this Mac: script by your chosen AI, subtitles by Whisper, Tamil voice by Microsoft Edge, video by ffmpeg.
            Movie footage is copyrighted; YouTube may claim recaps with long clips.
          </footer>
        )}
      </main>
    </div>
    </>
  );
}

function ConfirmDialog({ title, message, confirm = "OK", danger, onClose }) {
  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose(false)}>
      <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dlg-title">
        <div className={`dlgicon${danger ? " danger" : ""}`}><Icon name={danger ? "trash" : "new"} size={20} /></div>
        <h2 id="dlg-title">{title}</h2>
        <p>{message}</p>
        <div className="dlgactions">
          <button className="ghost" onClick={() => onClose(false)}>Cancel</button>
          <button className={danger ? "dangerbtn" : ""} onClick={() => onClose(true)} autoFocus>{confirm}</button>
        </div>
      </div>
    </div>
  );
}

const gb = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);

// Paste a Hugging Face token (needed for the gated Parler model). Saved by huggingface_hub's own
// login on this Mac; the page never gets it back.
function HfTokenBox({ onSaved }) {
  const [tok, setTok] = useState("");
  const [show, setShow] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  async function save(e) {
    e.preventDefault();
    setSaving(true);
    setMsg("");
    try {
      await api.post("/api/parler/token", { token: tok });
      setTok("");
      onSaved?.();
    } catch (err) {
      setMsg(err.message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="hfbox">
      <ol className="hfhow">
        <li>
          Open <a href="https://huggingface.co/settings/tokens/new?tokenType=read" target="_blank" rel="noreferrer">huggingface.co › Access Tokens</a>{" "}
          (sign up free if needed), click Create new token, set <b>Token type: Read</b> (not Fine-grained), create and copy it.
        </li>
        <li>Paste it here and click Save. Signing in on the website alone isn't enough.</li>
      </ol>
      <form className="keyrow" onSubmit={save}>
        <label className="keyfield">
          <Icon name="lock" size={15} />
          <input
            type={show ? "text" : "password"}
            autoComplete="off"
            spellCheck={false}
            placeholder="hf_…  paste your token"
            value={tok}
            onChange={(e) => setTok(e.target.value)}
            aria-label="Hugging Face token"
          />
          <button type="button" className="keyshow" onClick={() => setShow(!show)}>{show ? "Hide" : "Show"}</button>
        </label>
        <button type="submit" disabled={saving || !tok.trim()}>{saving ? "Checking…" : "Save"}</button>
      </form>
      {msg && <p className="merr">{msg}</p>}
    </div>
  );
}

// The Models list in a dialog (the side menu's Models, shown only with ALL_TOOLS).
function ModelsDialog({ onClose }) {
  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog models" role="dialog" aria-modal="true" aria-labelledby="models-title">
        <ModelsList onClose={onClose} />
      </div>
    </div>
  );
}

// Every model the app uses: on this Mac or not, where it comes from, and download with progress.
// onClose: shown in a dialog (with a close button); without it, on the Settings page.
function ModelsList({ onClose, onChanged }) {
  const [list, setList] = useState(null);
  const [err, setErr] = useState("");
  const [waitingHf, setWaitingHf] = useState(false);
  const load = (fresh) =>
    fetch(`/api/models${fresh ? "?fresh=1" : ""}`).then((r) => r.json()).then(setList).catch((e) => setErr(e.message));
  // After the token is saved or the terms page is opened, re-check every few seconds.
  const hfStep = list?.find((m) => m.setup)?.setup;
  useEffect(() => {
    if (!waitingHf) return;
    if (hfStep !== "signin" && hfStep !== "terms") return setWaitingHf(false);
    const t = setInterval(() => load(true), 4000);
    return () => clearInterval(t);
  }, [waitingHf, hfStep]);
  useEffect(() => {
    load();
  }, []);
  const running = !!list?.some((m) => m.download?.running);
  // A download finished: the tools are told what is on this Mac now.
  const have = list?.filter((m) => m.present).length ?? 0;
  useEffect(() => {
    if (list) onChanged?.();
  }, [have]);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(load, 1500);
    return () => clearInterval(t);
  }, [running]);
  async function download(id) {
    setErr("");
    try {
      await api.post(`/api/models/${encodeURIComponent(id)}/download`, {});
      load();
    } catch (e) {
      setErr(e.message);
    }
  }
  return (
    <>
        <div className="modelshead">
          <div>
            <h2 id="models-title">Models</h2>
            <p>{list ? `${have} of ${list.length} on this Mac` : "Checking…"}</p>
          </div>
          {onClose && <button className="iconbtn" onClick={onClose} aria-label="Close"><Icon name="x" /></button>}
        </div>
        <ul className="modellist">
          {(list || []).map((m) => {
            const d = m.download;
            const pct = d ? Math.round((d.progress || 0) * 100) : 0;
            return (
              <li key={m.id} className={m.present ? "have" : ""}>
                <div className="minfo">
                  <div className="mtitle">
                    <b>{m.name}</b>
                    <span className={`badge ${m.present ? "ok" : "no"}`}>
                      {m.present ? <><Icon name="check" size={11} /> On this Mac</> : "Not downloaded"}
                    </span>
                  </div>
                  <span className="mpurpose">{m.purpose}</span>
                  <span className="mmeta">
                    {gb(m.size)} · {m.where} ·{" "}
                    <a href={m.link} target="_blank" rel="noreferrer">source ↗</a>
                  </span>
                  {d?.running && (
                    <div className="mprog">
                      <span className="stepbar"><span style={{ width: `${pct}%` }} /></span>
                      <span>{pct}%{d.bytes ? ` · ${gb(d.bytes)}${d.total ? ` of ${gb(d.total)}` : ""}` : ""}</span>
                    </div>
                  )}
                  {d?.error && <span className="merr">Download failed: {d.error}</span>}
                  {!m.present && !d?.running && m.blocked && <span className="mnote">{m.blocked}</span>}
                  {m.note && <span className="mnote">{m.note}</span>}
                  {!m.present && m.setup === "signin" && <HfTokenBox onSaved={() => { setWaitingHf(true); load(true); }} />}
                  {!m.present && m.setup === "terms" && m.tokenWarn && (
                    <div className="mwarn">
                      <b>This token can't download gated models.</b> It's a fine-grained token without read access. Create a{" "}
                      <b>Read</b> token instead (Token type: Read) and paste it here. You still need to accept the terms.
                      <HfTokenBox onSaved={() => { setWaitingHf(true); load(true); }} />
                    </div>
                  )}
                </div>
                {!m.present && m.setup === "signin" ? null : !m.present && m.setup === "terms" ? (
                  <span className="mact">
                    <a
                      className="btn"
                      href={m.link}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => {
                        // Open it in the Mac's own browser (signed in to Hugging Face); fall back to a new tab.
                        e.preventDefault();
                        setWaitingHf(true);
                        api.post("/api/parler/open-terms", {}).catch(() => window.open(m.link, "_blank", "noreferrer"));
                      }}
                    >
                      Accept terms
                    </a>
                    <button className="ghost" onClick={() => load(true)}>Check again</button>
                  </span>
                ) : !m.present && (
                  <button onClick={() => download(m.id)} disabled={!!d?.running || !!m.blocked}>
                    {d?.running ? `${pct}%` : d?.error ? "Retry" : "Download"}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        {err && <p className="merr">{err}</p>}
        <p className="mfoot">Downloads keep going if you leave this page. Models are shared with other apps that use the same folders.</p>
    </>
  );
}

// The script checked against the movie and its subtitles: times past the end, the credits,
// footage shown twice, movie moments off the subtitle lines, name cards. Fixes are applied on a click.
function ScriptCheck({ script, setScript, srtText, movieDuration, style }) {
  const [res, setRes] = useState(null);
  const [err, setErr] = useState("");
  const check = () =>
    api
      .post("/api/script/check", { script, srtText, movieDuration, style })
      .then((r) => (setRes(r), setErr("")))
      .catch((e) => setErr(e.message));
  const fixes = res?.notes.filter((n) => n.level === "fix").length || 0;
  return (
    <section className="card">
      <div className="row tightrow">
        <button className="ghost sm" onClick={check}>Check times and cards</button>
        {res && <span className="hint">{res.notes.length ? `${res.notes.length} note(s)` : "Every time checks out against the movie and its subtitles."}</span>}
        {fixes > 0 && (
          <button className="sm" onClick={() => (setScript(res.script), setRes(null))}>
            Apply {fixes} fix{fixes === 1 ? "" : "es"}
          </button>
        )}
      </div>
      {err && <p className="hint">{err}</p>}
      {res?.notes.length > 0 && (
        <ul className="hint">
          {res.notes.map((n, k) => (
            <li key={k}>
              {n.level === "warn" ? "⚠ " : "✓ "}Scene {n.scene}: {n.text}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const SETTINGS_SECTIONS = [
  { id: "general", icon: "monitor", label: "General", sub: "Appearance" },
  { id: "ai", icon: "sparkle", label: "AI assistant", sub: "Who picks the moments" },
  { id: "models", icon: "download", label: "Models", sub: "Speech and AI on this Mac" },
  { id: "storage", icon: "disk", label: "Storage", sub: "Space used by the app" },
];

// One place for what applies to every project: the theme, the AI, the models on this Mac and storage.
function SettingsPage({ cfg, setCfg, engines, ollama, whisper, storage, busy, clearStorage, onModelsChanged }) {
  const [tab, setTab] = useState(() => {
    try {
      const t = sessionStorage.getItem(SETTINGS_TAB);
      sessionStorage.removeItem(SETTINGS_TAB);
      if (SETTINGS_SECTIONS.some((x) => x.id === t)) return t;
    } catch {
      /* no sessionStorage */
    }
    return "general";
  });
  const total = storage ? storage.videos.bytes + storage.uploads.bytes + storage.subtitles.bytes : 0;
  return (
    <section className="panel settings">
      <header className="panelhead">
        <h1>Settings</h1>
        <p>These apply to every project. Changes are saved straight away.</p>
      </header>
      <div className="setgrid">
        <nav className="setnav" aria-label="Settings sections" role="tablist">
          {SETTINGS_SECTIONS.map((x) => (
            <button key={x.id} role="tab" aria-selected={tab === x.id} className={tab === x.id ? "on" : ""} onClick={() => setTab(x.id)}>
              <Icon name={x.icon} size={17} />
              <span>
                <b>{x.label}</b>
                <small>{x.sub}</small>
              </span>
            </button>
          ))}
        </nav>
        <div className="setbody">
          {tab === "general" && (
            <div className="setcard">
              <h2>Appearance</h2>
              <p className="hint">How the app looks on this computer.</p>
              <ThemeSwitch />
            </div>
          )}

          {tab === "ai" && (
            <>
              <div className="setcard">
                <h2>AI assistant</h2>
                <p className="hint">Picks the best moments, writes titles and plans graphics. Local Gemma runs on this Mac for free; the others use your own account.</p>
                <EnginePicker cfg={cfg} setCfg={setCfg} engines={engines} ollama={ollama} meta={{}} exclude={["chat"]} />
              </div>
              <div className="setcard">
                <h2>Subtitles</h2>
                <p className="hint">Whisper writes the transcript of a video, with times, on this Mac.</p>
                {whisper.installed && whisper.model ? (
                  <span className="pill ok"><Icon name="check" /> Ready</span>
                ) : (
                  <div className="row tightrow">
                    <span className="pill">Not set up yet</span>
                    <button className="ghost sm" onClick={() => setTab("models")}>Open Models</button>
                  </div>
                )}
              </div>
            </>
          )}

          {tab === "models" && (
            <div className="setcard models">
              <ModelsList onChanged={onModelsChanged} />
            </div>
          )}

          {tab === "storage" && (
            <div className="setcard">
              <h2>Storage</h2>
              <p className="hint">{storage ? `The app uses ${bytes(total)} on this Mac.` : "Checking…"} Clearing can't be undone.</p>
              {storage && (
                <ul className="storelist">
                  {[
                    ["videos", "finished videos", storage.videos],
                    ["uploads", "uploaded movie copies", storage.uploads],
                    ["subtitles", "made subtitles", storage.subtitles],
                  ].map(([k, label, x]) => (
                    <li key={k}>
                      <span>
                        <b>{label[0].toUpperCase() + label.slice(1)}</b>
                        <small>{x.count} file{x.count === 1 ? "" : "s"} · {bytes(x.bytes)}</small>
                      </span>
                      <button className="ghost sm" onClick={() => clearStorage(k, label)} disabled={!x.count || !!busy}>Clear</button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

// In the studio: which AI is in use, and a link to change it in Settings.
export function AiChip({ cfg, engines, ollama }) {
  const label =
    cfg.engine === "ollama"
      ? `Local Gemma${cfg.ollamaModel ? ` · ${cfg.ollamaModel}` : ""}`
      : cfg.engine === "api"
        ? "Claude API"
        : engines.find((e) => e.id === cfg.engine)?.label || cfg.engine;
  const warn = cfg.engine === "ollama" && !ollama.running ? "Ollama isn't running" : "";
  return (
    <div className={`aichip${warn ? " warn" : ""}`}>
      <Icon name="sparkle" size={14} />
      <span>
        AI: <b>{label}</b>
        {warn && <em> · {warn}</em>}
      </span>
      <button type="button" className="linkbtn" onClick={() => openSettings("ai")}>Change</button>
    </div>
  );
}

function Panel({ title, sub, children }) {
  return (
    <section className="panel">
      <header className="panelhead">
        <h1>{title}</h1>
        <p>{sub}</p>
      </header>
      {children}
    </section>
  );
}

function StepNav({ back, next, nextLabel = "Next" }) {
  return (
    <div className="stepnav">
      {back ? <button className="ghost" onClick={back}>Back</button> : <span />}
      {next && <button onClick={next}>{nextLabel}</button>}
    </div>
  );
}

export function MovieSource({ movie, setMovie, meta, setMeta, setError, heading = "Movie file", what = "movie" }) {
  const [localPath, setLocalPath] = useState("");
  const [uploadPct, setUploadPct] = useState(null);

  async function pickMovieFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError("");
    setUploadPct(0);
    try {
      const known = await api.post("/api/movie/find", { name: file.name, size: file.size });
      setMovie(known.found ? known : await api.uploadMovie(file, setUploadPct));
      if (!meta.title) setMeta({ ...meta, title: file.name.replace(/\.[^.]+$/, "").replace(/[._]+/g, " ") });
    } catch (err) {
      setError(err.message);
    } finally {
      setUploadPct(null);
    }
  }
  const [link, setLink] = useState("");
  const [dl, setDl] = useState(null); // download job while it runs
  async function useLink() {
    setError("");
    setDl({ progress: 0, step: "Connecting…" });
    try {
      const { jobId } = await api.post("/api/movie/url", { url: link.trim() });
      const m = await waitForJob(jobId, setDl);
      setMovie(m);
      setLink("");
      if (!meta.title) setMeta({ ...meta, title: m.name.replace(/^\d+_/, "").replace(/\.[^.]+$/, "").replace(/[._]+/g, " ") });
    } catch (err) {
      setError(err.message);
    } finally {
      setDl(null);
    }
  }
  const [picking, setPicking] = useState(false);
  async function choose() {
    setError("");
    setPicking(true);
    try {
      const m = await api.post("/api/choose", { kind: "movie" });
      if (m.cancelled) return;
      setMovie(m);
      if (!meta.title) setMeta({ ...meta, title: m.name.replace(/\.[^.]+$/, "").replace(/[._]+/g, " ") });
    } catch (err) {
      setError(err.message);
    } finally {
      setPicking(false);
    }
  }
  async function useLocal() {
    setError("");
    try {
      setMovie(await api.localMovie(localPath.trim().replace(/^['"]|['"]$/g, "")));
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="card">
      <h3>{heading}</h3>
      {movie ? (
        <div className="moviebox">
          <Icon name="film" size={22} />
          <div>
            <b>{movie.name}</b>
            <span>{fmt(movie.duration)} · {movie.width}×{movie.height}{!movie.hasAudio && " · no audio track"}</span>
          </div>
          <button className="ghost sm" onClick={() => setMovie(null)}>Change</button>
        </div>
      ) : (
        <>
          <div className="pickrow">
            <label className={`btn big${uploadPct != null ? " disabled" : ""}`}>
              <Icon name="folder" /> {uploadPct != null ? `Loading ${what}…` : `Choose ${what} file…`}
              <input type="file" accept="video/*,.mkv" onChange={pickMovieFile} disabled={uploadPct != null} hidden />
            </label>
            <span className="hint">The app keeps its own copy. The same {what} is only copied once.</span>
          </div>
          {uploadPct != null && <Progress value={uploadPct} label={`Copying into the app ${Math.round(uploadPct * 100)}%`} />}
          <div className="field linkrow">
            <label>Or paste a video link</label>
            <div className="row">
              <input
                placeholder="https://…/movie.mp4, or a Google Drive / Dropbox share link"
                value={link}
                onChange={(e) => setLink(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && link.trim() && !dl && useLink()}
                disabled={!!dl}
              />
              <button onClick={useLink} disabled={!link.trim() || !!dl || uploadPct != null}>
                <Icon name="download" /> {dl ? "Downloading…" : "Download"}
              </button>
            </div>
            {dl ? (
              <Progress value={dl.progress || 0} label={dl.step} />
            ) : (
              <span className="hint">The app downloads the {what} and keeps a copy. The same link is only downloaded once. Web pages like YouTube don't work.</span>
            )}
          </div>
          <details className="more">
            <summary>Other ways: use the file where it is (no copy)</summary>
            <div className="grid2">
              <div className="field">
                <label>File path</label>
                <div className="row">
                  <input placeholder="/Users/you/Movies/movie.mkv" value={localPath} onChange={(e) => setLocalPath(e.target.value)} />
                  <button onClick={useLocal} disabled={!localPath}>Use</button>
                </div>
              </div>
              <div className="field">
                <label>Pick with Finder</label>
                <button className="ghost" onClick={choose} disabled={picking}>
                  <Icon name="folder" /> {picking ? "Choose in the Finder window…" : "Open Finder…"}
                </button>
              </div>
            </div>
          </details>
        </>
      )}
    </div>
  );
}

// Paste an API key for a CLI that has no free sign-in (Gemini). The key goes to the local
// server only; the page never gets it back.
function KeyBox({ engine, status, onSaved }) {
  const [key, setKey] = useState("");
  const [show, setShow] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  async function save(value) {
    setSaving(true);
    setMsg("");
    try {
      await api.post("/api/ai/key", { engine, key: value });
      setKey("");
      await onSaved();
      setMsg(value ? "Saved. Gemini is ready." : "Key removed.");
    } catch (e) {
      setMsg(e.message);
    } finally {
      setSaving(false);
    }
  }
  if (status.signedIn) {
    return (
      <div className="signin">
        <div>
          <b><Icon name="check" size={13} /> Gemini API key: {status.detail}</b>
          <span>{msg || "Stored on this Mac only, in the app's workspace folder (not in git)."}</span>
        </div>
        {status.savedKey && (
          <button className="ghost" onClick={() => save("")} disabled={saving}>Remove key</button>
        )}
      </div>
    );
  }
  return (
    <div className="keybox">
      <div className="keyhead">
        <div>
          <b>Gemini needs an API key</b>
          <span>Used for the Gemini script writer and Gemini voices. A free key from Google AI Studio works.</span>
        </div>
        <a className="btn ghost" href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
          <Icon name="sparkle" size={14} /> Get a free key
        </a>
      </div>
      <form className="keyrow" onSubmit={(e) => { e.preventDefault(); if (key.trim()) save(key); }}>
        <label className="keyfield">
          <Icon name="lock" size={15} />
          <input
            type={show ? "text" : "password"}
            autoComplete="off"
            spellCheck={false}
            placeholder="AIza…  paste your key here"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            aria-label="Gemini API key"
          />
          <button type="button" className="keyshow" onClick={() => setShow(!show)}>{show ? "Hide" : "Show"}</button>
        </label>
        <button type="submit" disabled={saving || !key.trim()}>{saving ? "Saving…" : "Save key"}</button>
      </form>
      <p className={`hint${msg ? " warn" : ""}`}>{msg || "Saved only on this Mac, in the app's workspace folder. It is never shown again or added to git."}</p>
    </div>
  );
}

export function EnginePicker({ cfg, setCfg, engines, ollama, meta, exclude = [] }) {
  const [auth, setAuth] = useState({});
  const [waiting, setWaiting] = useState("");
  const [signErr, setSignErr] = useState({}); // sign-in errors per engine, shown in its box
  const loadAuth = () => fetch("/api/ai/status").then((r) => r.json()).then(setAuth).catch(() => {});
  useEffect(() => {
    loadAuth();
  }, []);
  // After "Sign in", check every few seconds until the tool reports signed in.
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(async () => {
      const a = await fetch("/api/ai/status").then((r) => r.json()).catch(() => null);
      if (!a) return;
      setAuth(a);
      if (a[waiting]?.signedIn) setWaiting("");
    }, 4000);
    const stop = setTimeout(() => setWaiting(""), 5 * 60 * 1000);
    return () => {
      clearInterval(t);
      clearTimeout(stop);
    };
  }, [waiting]);
  async function signIn(id) {
    setSignErr((m) => ({ ...m, [id]: "" }));
    try {
      await api.post("/api/ai/login", { engine: id });
      setWaiting(id);
    } catch (e) {
      setSignErr((m) => ({ ...m, [id]: e.message || "Couldn't start the sign-in." }));
    }
  }
  const cliSub = (e) => {
    if (!e.installed) return "Not installed";
    const a = auth[e.id];
    if (!a) return "Checking…";
    if (a.signedIn) return "Signed in";
    return a.noLogin ? "Needs API key" : "Not signed in";
  };
  const options = [
    { id: "ollama", label: "Local Gemma", sub: "On this Mac, no login", ok: ollama.running },
    ...engines.map((e) => ({ id: e.id, label: e.label, sub: cliSub(e), ok: e.installed, signed: auth[e.id]?.signedIn })),
    { id: "chat", label: "Copy / paste", sub: "Any chat website", ok: true },
    { id: "api", label: "Claude API", sub: "API key", ok: true },
  ].filter((o) => !exclude.includes(o.id));
  return (
    <>
      <div className="engines">
        {options.map((o) => (
          <button
            key={o.id}
            className={`engine${cfg.engine === o.id ? " on" : ""}`}
            disabled={!o.ok && o.id !== "ollama"}
            onClick={() => setCfg({ ...cfg, engine: o.id })}
          >
            <b>{o.label}</b>
            <span className={o.signed ? "okt" : ""}>{o.signed && <Icon name="check" size={12} />} {o.sub}</span>
          </button>
        ))}
      </div>
      {(() => {
        const a = auth[cfg.engine];
        if (!a || !a.installed) return null;
        if (a.keyEntry) return <KeyBox engine={cfg.engine} status={a} onSaved={loadAuth} />;
        if (a.signedIn) return null;
        if (a.noLogin) return <p className="hint warn">{a.detail}. Pick Grok, Claude or Local Gemma instead.</p>;
        return (
          <div className="signin">
            <div>
              <b>{options.find((o) => o.id === cfg.engine)?.label} isn't signed in</b>
              <span>
                {waiting === cfg.engine
                  ? "A Terminal window opened. Finish signing in in the browser page; this updates by itself."
                  : "Opens a Terminal window and your browser to sign in with your own account. The app never sees your password."}
              </span>
              {signErr[cfg.engine] && (
                <span className="signerr" role="alert">
                  <Icon name="x" size={13} /> {signErr[cfg.engine]}
                </span>
              )}
            </div>
            <button onClick={() => signIn(cfg.engine)} disabled={waiting === cfg.engine}>
              {waiting === cfg.engine ? "Waiting for sign-in…" : signErr[cfg.engine] ? "Try again" : "Sign in"}
            </button>
          </div>
        );
      })()}
      {cfg.engine === "ollama" &&
        (!ollama.running ? (
          <p className="hint warn">Ollama isn't running. Open the Ollama app, then reload this page.</p>
        ) : (
          <div className="field narrow">
            <label>Local model</label>
            <select value={cfg.ollamaModel} onChange={(e) => setCfg({ ...cfg, ollamaModel: e.target.value })}>
              {!ollama.models.some((m) => m.name === cfg.ollamaModel) && (
                <option value={cfg.ollamaModel}>{cfg.ollamaModel} (not downloaded)</option>
              )}
              {ollama.models.map((m) => (
                <option key={m.name} value={m.name}>{m.name} · {(m.size / 1e9).toFixed(1)} GB</option>
              ))}
            </select>
            <p className="hint">About 5-10 minutes for a full movie.{meta.useOnline && " The story is fetched from Wikipedia first."}</p>
          </div>
        ))}
      {cfg.engine === "chat" && <p className="hint">Scene rewrites in the editor use the local model when this is selected.</p>}
    </>
  );
}

const CHATS = [
  ["Claude", "https://claude.ai/new"],
  ["Gemini", "https://gemini.google.com/app"],
  ["Grok", "https://grok.com/"],
];

function ChatScript({ body, ready, movieDuration, setError, onScript }) {
  const [prompt, setPrompt] = useState("");
  const [copied, setCopied] = useState(false);
  const [reply, setReply] = useState("");

  async function makePrompt() {
    setError("");
    try {
      const { prompt: p } = await api.post("/api/script/prompt", body);
      setPrompt(p);
      try {
        await navigator.clipboard.writeText(p);
        setCopied(true);
      } catch {
        setCopied(false);
      }
    } catch (err) {
      setError(err.message);
    }
  }
  function download() {
    const url = URL.createObjectURL(new Blob([prompt], { type: "text/plain;charset=utf-8" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: "tamil-recap-prompt.txt" });
    a.click();
    URL.revokeObjectURL(url);
  }
  async function loadReply() {
    setError("");
    try {
      onScript(await api.post("/api/script/import", { text: reply, movieDuration }));
    } catch (err) {
      setError(err.message);
    }
  }
  const kb = Math.round(new Blob([prompt]).size / 1024);
  return (
    <div className="chat">
      <div className="chatstep">
        <span className="dot">1</span>
        <div>
          <b>Copy the prompt</b>
          <div className="row">
            <button onClick={makePrompt} disabled={!ready}>Copy prompt</button>
            {prompt && <button className="ghost" onClick={download}>Download .txt</button>}
            {prompt && <span className="hint">{copied ? "Copied" : "Clipboard blocked: download it"} · {kb} KB{kb > 60 && " · attach the file instead of pasting"}</span>}
          </div>
        </div>
      </div>
      <div className="chatstep">
        <span className="dot">2</span>
        <div>
          <b>Paste it into a chat and wait for the full answer</b>
          <div className="row">
            {CHATS.map(([name, url]) => (
              <a key={name} className="btn ghost" href={url} target="_blank" rel="noreferrer">Open {name}</a>
            ))}
          </div>
        </div>
      </div>
      <div className="chatstep">
        <span className="dot">3</span>
        <div>
          <b>Paste the whole reply here</b>
          <textarea rows={4} value={reply} onChange={(e) => setReply(e.target.value)} placeholder='```json { "movie_title": ... } ```' />
          <button onClick={loadReply} disabled={!reply.trim()}>Load script</button>
        </div>
      </div>
    </div>
  );
}

export function Progress({ value, label }) {
  const pct = Math.max(0, Math.min(100, Math.round(value * 100)));
  return (
    <div className="progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
      <div className="progresshead">
        <span>{label}</span>
        <b>{pct}%</b>
      </div>
      <div className="bar"><div style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

export function JobStatus({ job }) {
  return (
    <div className="job">
      <Progress value={job.progress || 0} label={job.step} />
      <details>
        <summary>Details</summary>
        <pre>{job.log.join("\n")}</pre>
      </details>
    </div>
  );
}

function VoiceControls({ cfg, setCfg, voices, script, busy, setError }) {
  const [sample, setSample] = useState("");
  const [loading, setLoading] = useState(false);
  // Edge voices sound best a little faster than normal; Parler sounds best at its own pace.
  const speed = cfg.voiceSpeed ?? (ownPace(cfg.voice) ? 0 : 15);

  async function listen() {
    setLoading(true);
    setError("");
    try {
      const text = script.hook || script.scenes?.[0]?.narration || "";
      const r = await fetch("/api/voice/sample", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, voice: cfg.voice, speed }),
      });
      if (!r.ok) throw new Error((await r.json()).error || "Voice sample failed");
      if (sample) URL.revokeObjectURL(sample);
      setSample(URL.createObjectURL(await r.blob()));
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  const parler = cfg.voice?.startsWith("parler:");
  const gemini = cfg.voice?.startsWith("gemini:");
  const list = Object.entries(voices);
  return (
    <>
    <div className="grid3">
      <div className="field">
        <label>Voice</label>
        <select
          value={cfg.voice}
          onChange={(e) => {
            const v = e.target.value;
            // Switching to or from an Edge voice resets the speed to what suits that kind of voice.
            const kindChanged = ownPace(v) !== ownPace(cfg.voice);
            setCfg({ ...cfg, voice: v, ...(kindChanged ? { voiceSpeed: ownPace(v) ? 0 : 15 } : {}) });
          }}
        >
          <optgroup label="Realistic · on this Mac (Parler, slower)">
            {list.filter(([id]) => id.startsWith("parler:")).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </optgroup>
          <optgroup label="Gemini · online, natural (needs API key)">
            {list.filter(([id]) => id.startsWith("gemini:")).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </optgroup>
          <optgroup label="Microsoft Edge · online, instant">
            {list.filter(([id]) => !id.startsWith("parler:") && !id.startsWith("gemini:")).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </optgroup>
        </select>
      </div>
      <div className="field">
        <label>Speed <b>{speed >= 0 ? "+" : ""}{speed}%</b></label>
        <input type="range" min={-10} max={50} step={5} value={speed} onChange={(e) => setCfg({ ...cfg, voiceSpeed: Number(e.target.value) })} />
      </div>
      <div className="field">
        <label>Preview</label>
        <button className="ghost" onClick={listen} disabled={loading || !!busy}>
          <Icon name="play" /> {loading ? "Making sample…" : "Listen to the opening"}
        </button>
        {sample && <audio src={sample} controls autoPlay />}
        {parler && loading && <p className="hint">The first sample loads the voice model, about a minute.</p>}
      </div>
    </div>
    {parler && <ParlerSetup />}
    {gemini && <GeminiVoiceSetup />}
    </>
  );
}

// Gemini voices use the same API key as the Gemini script writer. Shows the key box until
// one is saved, then a short note on what the voice sends to Google.
function GeminiVoiceSetup() {
  const [status, setStatus] = useState(null);
  const load = () => fetch("/api/ai/status").then((r) => r.json()).then((a) => setStatus(a["gemini-cli"])).catch(() => {});
  useEffect(() => {
    load();
  }, []);
  if (!status) return null;
  return (
    <>
      <KeyBox engine="gemini-cli" status={status} onSaved={load} />
      <p className="hint">
        Gemini voices send the narration text to Google to be spoken. Each scene is voiced once and kept, so
        re-rendering or changing the speed doesn't call Google again. Free keys work; Google may use free-tier
        requests to improve its products.
      </p>
    </>
  );
}

// Step-by-step setup for the realistic Parler voices: Hugging Face sign-in, accept the
// model's terms, download the model once. Re-checks by itself while a step is in progress.
function ParlerSetup() {
  const [st, setSt] = useState(null);
  const [err, setErr] = useState("");
  const [watch, setWatch] = useState(false);
  const load = (fresh) =>
    fetch(`/api/parler/status${fresh ? "?fresh=1" : ""}`).then((r) => r.json()).then(setSt).catch(() => {});
  useEffect(() => {
    load(true);
  }, []);
  const downloading = !!st?.download?.running;
  useEffect(() => {
    if (!watch && !downloading) return;
    const t = setInterval(() => load(!downloading), 4000);
    return () => clearInterval(t);
  }, [watch, downloading]);
  useEffect(() => {
    if (st?.step === "ready") setWatch(false);
  }, [st?.step]);

  async function post(url) {
    setErr("");
    try {
      await api.post(url, {});
      setWatch(true);
      load(true);
    } catch (e) {
      setErr(e.message);
    }
  }
  if (!st) return null;
  if (st.step === "ready") {
    return (
      <p className="hint okt parlerready">
        <Icon name="check" size={13} /> Realistic voice is ready. It runs on this Mac: about 1-3x real time on Apple Silicon, so an 8-minute recap
        takes roughly 10-25 minutes to voice. Changing the speed later reuses the same audio.
      </p>
    );
  }
  const order = ["env", "signin", "terms", "download"];
  const at = order.indexOf(st.step);
  const state = (i) => (i < at ? "done" : i === at ? "current" : "todo");
  const dl = st.download;
  const steps = [
    {
      title: "Sign in to Hugging Face",
      body: <HfTokenBox onSaved={() => { setWatch(true); load(true); }} />,
      action: null,
    },
    {
      title: "Accept the model's terms",
      body: st.tokenWarn ? (
        <div className="mwarn">
          <b>This token can't download gated models.</b> It's fine-grained without read access. Paste a <b>Read</b> token instead,
          and accept the terms as {st.account}.
          <HfTokenBox onSaved={() => { setWatch(true); load(true); }} />
        </div>
      ) : `On the model page, signed in to huggingface.co as ${st.account || "the same account"}, click "Agree and access repository". Then check again.`,
      action: (
        <span className="pact">
          <a className="btn ghost" href={st.page} target="_blank" rel="noreferrer" onClick={() => setWatch(true)}>Open model page</a>
          <button className="ghost" onClick={() => load(true)}>Check again</button>
        </span>
      ),
    },
    {
      title: "Download the voice model (3.75 GB, once)",
      body: dl?.error
        ? `Download failed: ${dl.error}`
        : downloading
          ? `Downloading… ${Math.round((dl.progress || 0) * 100)}% (${(dl.bytes / 1e9).toFixed(2)} GB)`
          : "Saved in your Hugging Face cache, used offline afterwards.",
      action: <button onClick={() => post("/api/parler/download")} disabled={downloading}>{downloading ? "Downloading…" : dl?.error ? "Retry" : "Download"}</button>,
      bar: downloading ? dl.progress : null,
    },
  ];
  return (
    <div className="parler">
      <div className="parlerhead">
        <b>Set up the realistic voices</b>
        <span>Indic Parler-TTS by AI4Bharat, free and local. Until it's set up, use an Edge voice.</span>
      </div>
      {st.step === "env" ? (
        <p className="hint warn">{st.detail}</p>
      ) : (
        <ol className="psteps">
          {steps.map((s, i) => (
            <li key={s.title} className={state(i + 1)}>
              <span className="dot">{state(i + 1) === "done" ? <Icon name="check" size={12} /> : i + 1}</span>
              <div>
                <b>{s.title}</b>
                {state(i + 1) === "current" && (
                  <>
                    {typeof s.body === "string" ? <span>{s.body}</span> : s.body}
                    {s.bar != null && <span className="stepbar"><span style={{ width: `${Math.round(s.bar * 100)}%` }} /></span>}
                  </>
                )}
              </div>
              {state(i + 1) === "current" && s.action}
            </li>
          ))}
        </ol>
      )}
      {err && <p className="hint warn">{err}</p>}
    </div>
  );
}

function Results({ result }) {
  const [main, ...parts] = result.outputs;
  return (
    <div className="card results">
      <div className="reshead">
        <h3>Your video</h3>
        <span className="hint">
          {result.voiceRate != null && <>Voice {result.voiceRate >= 0 ? "+" : ""}{result.voiceRate}% · </>}
          <a href={result.base + result.youtube} target="_blank" rel="noreferrer">YouTube title & description</a>
        </span>
      </div>
      <Output o={main} base={result.base} big />
      {parts.length > 0 && (
        <>
          <h3>Shorts parts</h3>
          <div className="parts">
            {parts.map((o) => <Output key={o.name} o={o} base={result.base} />)}
          </div>
        </>
      )}
    </div>
  );
}

function Output({ o, base, big, videoRef }) {
  return (
    <div className={big ? "out big" : "out"}>
      <video ref={videoRef} src={base + o.name} controls preload="metadata" />
      <div className="out-meta">
        <div><b>{o.label}</b>{o.duration ? ` · ${fmt(o.duration)}` : ""}</div>
        <div className="row">
          <a className="btn sm" href={base + o.name} download><Icon name="download" /> Video</a>
          <a className="btn ghost sm" href={base + o.captions} download>Captions .srt</a>
        </div>
      </div>
    </div>
  );
}
