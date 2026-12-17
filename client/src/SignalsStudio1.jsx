import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, fmt, waitForJob } from "./api.js";
import Icon from "./Icon.jsx";
import { useOpenId } from "./route.js";
import { EnginePicker, JobStatus, MovieSource } from "./App.jsx";
import { toSrt } from "./subs.js";
import { CardEditor, TemplateGallery, cardFromTemplate } from "./CardCanvas.jsx";
import { SignalsGraphicVideo1 } from "./SignalsGraphicVideo1.jsx";

// The canvas card editor (CardCanvas.jsx) is switched off for now: start/end cards use the
// simple form below. Set this and CANVAS_CARDS in server/card-templates.js to true to bring
// the canvas, its designs and saved templates back.
const CANVAS_CARDS = false;

// Shorts v2: a vertical Short cut from a full video (talk, pitch, panel, interview).
//   [cards before] → [clips from the video] → [cards after]
// Each clip keeps its own sound or gets a voice-over; captions and a BBC-style name strap
// go on top. Everything is saved on the Mac (workspace/shorts/<id>/), not in the browser:
// the only thing the page remembers is which project is open, in the address (/signals/<id>).

const LANGS = [
  ["", "Detect automatically"],
  ["en", "English"],
  ["ta", "Tamil"],
  ["hi", "Hindi"],
  ["te", "Telugu"],
  ["ml", "Malayalam"],
  ["kn", "Kannada"],
];
const LENGTHS = [20, 30, 45, 50, 60, 90];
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

const MAX_SCENES = 10;

// Several videos in one project: they sit one after another on one timeline (never joined into
// one file: each clip is cut from its own video at render), and each
// time on it belongs to one of them (p.sources: id, title, offset, duration).
const Videos = createContext([]);
const videoIndex = (list, t) => {
  if (!list.length || !Number.isFinite(Number(t))) return -1;
  const i = list.findIndex((v) => t >= v.offset && t < v.offset + v.duration);
  return i >= 0 ? i : list.length - 1;
};
const shortTitle = (t, n = 28) => (String(t || "").length > n ? `${String(t).slice(0, n - 1)}…` : String(t || ""));
// "V2 · Payments panel": which video a line or clip is from (nothing with one video)
function VideoTag({ id: vid, t }) {
  const list = useContext(Videos);
  if (list.length < 2) return null;
  const i = vid ? list.findIndex((v) => v.id === vid) : videoIndex(list, t);
  if (i < 0) return null;
  return <span className="s4chip vidtag" title={list[i].title}>V{i + 1} · {shortTitle(list[i].title)}</span>;
}

export function SignalsStudio1({ cfg, setCfg, engines, ollama, whisper, setError, setNotice }) {
  const [projects, setProjects] = useState([]);
  const [openId, setOpenId] = useOpenId("signals1");
  const refresh = () => api.get("/api/signals1").then(setProjects).catch(() => {});
  useEffect(() => {
    refresh();
  }, [openId]);

  async function create(m) {
    if (!m) return;
    try {
      const p = await api.post("/api/signals1", { path: m.path, name: m.name });
      setOpenId(p.id);
    } catch (e) {
      setError(e.message);
    }
  }
  async function remove(p) {
    if (!confirm(`Delete the Shorts project “${p.title}” and its rendered Shorts? The source video is kept.`)) return;
    await api.del(`/api/signals1/${p.id}`).catch((e) => setError(e.message));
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
          <p className="hint">Add a talk, pitch, panel or interview above, or start from a forum's sessions (several sessions make one project). Inside a project you can add more videos.</p>
        ) : (
          <ul className="chprojects">
            {projects.map((p) => (
              <li key={p.id}>
                <button className="chproj" onClick={() => setOpenId(p.id)}>
                  <b>{p.title}</b>
                  <span>
                    {p.videos > 1 ? `${p.videos} videos · ` : ""}{fmt(p.duration)} · {p.clips ? `${p.clips} clip${p.clips > 1 ? "s" : ""}` : "no clips yet"}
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
  const [tab, setTab] = useState(null); // v4: the page's step: source / moments / style / make
  const [linesInfo, setLinesInfo] = useState({ seconds: 0, ranges: [] }); // v3: what the lines first use
  const [lang, setLang] = useState("");
  const [focus, setFocus] = useState("");
  const [topicIds, setTopicIds] = useState([]); // chosen topics to cut from (none = the whole video)
  const [title, setTitle] = useState("");
  const [voices, setVoices] = useState({});
  const [cues, setCues] = useState([]); // transcript lines [start, end, text]: what each clip says
  useEffect(() => {
    if (!p?.transcript) return setCues([]);
    api.get(`/api/signals1/${id}/cues`).then(setCues).catch(() => setCues([]));
  }, [id, p?.transcript?.name, p?.transcript?.lines, (p?.sources || []).map((v) => `${v.id}@${v.offset}`).join()]);
  const [templates, setTemplates] = useState([]);
  const loadTemplates = () => api.get("/api/shorts-templates").then(setTemplates).catch(() => {});
  const videoRef = useRef(null);
  const saveTimer = useRef(null);
  const latest = useRef(null);
  const stopAt = useRef(null);
  const [vid, setVid] = useState(0); // several videos: which one the player shows
  const vidOff = useRef(0); // where it starts on the timeline
  const pendingSeek = useRef(null); // a jump into another video, made once it has loaded
  const queue = useRef([]); // v3: the next parts of a scene cut into parts

  async function load() {
    try {
      const x = await api.get(`/api/signals1/${id}`);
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
      if (x?.job) follow({ "shorts-draft": "draft", "shorts-render": "render", "shorts-check": "check", "shorts-event": "event", "shorts-sources": "sources" }[x.job.kind] || "transcribe", Promise.resolve({ jobId: x.job.id }));
    });
    return () => {
      // left with Back or a link just after a change: save it now
      if (saveTimer.current && latest.current) api.put(`/api/signals1/${id}/short`, { short: latest.current }).catch(() => {});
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
        const x = await api.put(`/api/signals1/${id}/short`, { short: latest.current });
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
      const x = await api.put(`/api/signals1/${id}/short`, { short: latest.current || short });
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
      // v4: a job the creator stopped is a notice, not an error
      if (/^Stopped/.test(e.message)) setNotice("Stopped. Nothing was saved; your clips are as they were.");
      else setError(e.message);
      return false;
    } finally {
      setBusy("");
      setJob(null);
      setStopping(false);
    }
  }
  const runJob = async (kind, url, body) => {
    await flush();
    return follow(kind, api.post(url, body));
  };
  // a job started by another kind of request (PUT, DELETE)
  const runReq = async (kind, request) => {
    await flush();
    return follow(kind, request());
  };

  async function pickSubs(f) {
    try {
      setError("");
      const text = toSrt(f.name, await f.text());
      setP(await api.put(`/api/signals1/${id}/transcript`, { name: f.name, text }));
    } catch (e) {
      setError(e.message);
    }
  }
  async function draft() {
    if (short.segments.length && !confirm("Replace the current clips and card text with the AI's picks? Logos and pictures you added are kept.")) return;
    const ok = await runJob("draft", `/api/signals1/${id}/draft`, { engine: cfg.engine, ollamaModel: cfg.ollamaModel, seconds, focus, mode, cuts: !!look.pickCuts, topicIds: topicIds.filter((t) => p.topics?.some((x) => x.id === t)) });
    if (!ok) return;
    // v4: straight after the pick, find who speaks in each clip, so every clip's picture shows
    // the speaking person (as the Short will frame them)
    const seen = await runJob("check", `/api/signals1/${id}/check-speakers`, { engine: cfg.engine, ollamaModel: cfg.ollamaModel });
    setNotice(seen ? "The AI picked the moments and found who speaks in each. Check each clip, then make the Short." : "The AI picked the moments. Click Find who's speaking to see each speaker in the pictures.");
  }
  // v4: stop the render that is running (its programs end, nothing is saved)
  const [stopping, setStopping] = useState(false);
  async function stopRender() {
    if (!job?.id || !confirm("Stop making this Short? Nothing is saved; your clips stay as they are.")) return;
    setStopping(true);
    try {
      await api.post(`/api/jobs/${job.id}/stop`, {});
    } catch (e) {
      setError(e.message);
    }
  }
  // v4: before each render the AI checks every scene's start and end (by meaning) and the
  // caption spellings; its suggestions are shown to apply or skip. Clips checked already (no
  // change since) aren't checked again.
  const [preFix, setPreFix] = useState(null);
  const checked = useRef("");
  const sig = (sh) => JSON.stringify((sh?.segments || []).map((s) => [s.id, s.start, s.end, s.captionText || "", s.audio]));
  async function render() {
    setTab("make");
    await flush();
    const sh = latest.current || short;
    if (p.transcript && sh.segments.some((s) => s.audio !== "voice") && checked.current !== sig(sh)) {
      setError("");
      setBusy("check-edges");
      setJob({ step: "Starting", progress: 0, log: [] });
      try {
        const { jobId } = await api.post(`/api/signals1/${id}/fix-edges`, { engine: cfg.engine, ollamaModel: cfg.ollamaModel });
        const fix = await waitForJob(jobId, setJob);
        checked.current = sig(sh);
        if (fix?.proposals?.length) return setPreFix(fix);
      } catch (e) {
        if (/^Stopped/.test(e.message)) return setNotice("Stopped. Nothing was changed.");
        setNotice(`Couldn't check the starts and ends (${e.message}). Making the Short as it is.`);
      } finally {
        setBusy("");
        setJob(null);
        setStopping(false);
      }
    }
    await makeShort();
  }
  async function makeShort() {
    const ok = await runJob("render", `/api/signals1/${id}/render`, { engine: cfg.engine, ollamaModel: cfg.ollamaModel });
    if (ok) setNotice(look.makeAspects?.length > 1 ? `Your ${look.makeAspects.length} videos are ready below.` : "Your Short is ready below.");
  }
  async function applyPreFix(ids) {
    const pick = new Map(preFix.proposals.filter((x) => ids.has(x.id)).map((x) => [x.id, x]));
    setPreFix(null);
    const cur = latest.current || short;
    const next = { ...cur, segments: cur.segments.map((s) => (pick.has(s.id) ? withEdgeFix(s, pick.get(s.id)) : s)) };
    clearTimeout(saveTimer.current);
    setShortRaw((latest.current = next));
    try {
      setP(await api.put(`/api/signals1/${id}/short`, { short: next }));
      setSaved("saved");
      checked.current = sig(next);
    } catch (e) {
      setSaved("error");
      return setError(e.message);
    }
    await makeShort();
  }
  async function removeProject() {
    const n = p.renders?.length || 0;
    if (!confirm(`Delete the project “${p.title}”${n ? ` and its ${n} finished Short${n === 1 ? "" : "s"}` : ""}? This can't be undone. The source video is kept.`)) return;
    clearTimeout(saveTimer.current);
    saveTimer.current = null; // nothing left to save
    try {
      await api.del(`/api/signals1/${id}`);
      onGone();
    } catch (e) {
      setError(e.message);
    }
  }
  async function rename() {
    if (title.trim() && title !== p.title) setP(await api.patch(`/api/signals1/${id}`, { title }).catch((e) => (setError(e.message), p)));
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
      return (await api.post(`/api/signals1/${id}/asset`, { name: file.name, data })).path;
    } catch (e) {
      setError(e.message);
      return "";
    }
  }
  async function removeRender(r) {
    if (!confirm("Delete this Short?")) return;
    setP(await api.del(`/api/signals1/${id}/renders/${r.id}`).catch((e) => (setError(e.message), p)));
  }

  // Player helpers: jump to a time, or play one clip and stop at its end. Times are on the
  // project's timeline; with several videos the player shows the one the time is in (its own
  // file, switched when needed) and the time in it.
  const vids = p?.sources || [];
  const shownVid = Math.min(vid, Math.max(0, vids.length - 1));
  vidOff.current = vids[shownVid]?.offset || 0;
  const now = () => (videoRef.current?.currentTime || 0) + vidOff.current;
  function seek(t, play = false) {
    const v = videoRef.current;
    if (!v) return;
    const i = Math.max(0, videoIndex(vids, t));
    const local = Math.max(0, t - (vids[i]?.offset || 0));
    if (vids.length > 1 && i !== shownVid) {
      // the other video loads first; the jump happens once it has (onLoadedMetadata)
      pendingSeek.current = { local, play };
      setVid(i);
      return;
    }
    v.currentTime = local;
    if (play) v.play().catch(() => {});
  }
  function onVideoLoaded() {
    const v = videoRef.current;
    const go = pendingSeek.current;
    if (!v || !go) return;
    pendingSeek.current = null;
    v.currentTime = go.local;
    if (go.play) v.play().catch(() => {});
  }
  function playClip(s) {
    const parts = s.parts?.length >= 2 ? s.parts : [s];
    queue.current = parts.slice(1);
    stopAt.current = parts[0].end;
    seek(parts[0].start, true);
  }
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const tick = () => {
      if (stopAt.current != null && v.currentTime + vidOff.current >= stopAt.current) {
        const next = queue.current.shift();
        if (next) {
          seek(next.start, true);
          stopAt.current = next.end;
        } else {
          v.pause();
          stopAt.current = null;
        }
      }
    };
    v.addEventListener("timeupdate", tick);
    return () => v.removeEventListener("timeupdate", tick);
  }, [p?.id]);

  const total = useMemo(() => {
    if (!short) return 0;
    const cards = [...(short.look?.introCards !== false ? short.intro : []), ...(short.look?.outroCards !== false ? short.outro : [])].reduce((a, c) => a + c.seconds, 0);
    return cards + short.segments.reduce((a, s) => a + plen(s), 0) + linesInfo.seconds;
  }, [short, linesInfo]);

  if (!p || !short) return <p className="hint">Loading…</p>;
  const curTab = tab || (!p.transcript ? "source" : "moments");
  const whisperOk = whisper.installed && whisper.model;
  const look = short.look;
  const setLook = (k, v) => setShort({ ...short, look: { ...look, [k]: v } });
  // Moments: the kind of Short and its length are kept with the Style (and so in your defaults)
  const mode = look.pickMode || "insights"; // "insights": bold, fresh statements; "summary": the key points in order
  const seconds = look.pickSeconds || 45;
  const setMode = (m) => setShort({ ...short, look: { ...look, pickMode: m, ...(m === "summary" && seconds < 60 ? { pickSeconds: 60 } : {}) } });
  const setSeconds = (n) => setLook("pickSeconds", n);
  const assetUrl = (a) => (!a ? "" : a.startsWith("tpl/") ? `/shorts-tpl/${a.slice(4)}` : `${p.base}${a}`);
  // the timeline changes when videos are added, moved or removed: frames asked for again then
  const vkey = encodeURIComponent((p.sources || []).map((v) => v.id).join("."));
  const frameUrl = (t) => `/api/signals1/${id}/frame?t=${(Number(t) || 0).toFixed(1)}&v=${vkey}`;
  // Use a design: its pictures are copied into this project first.
  const applyTemplate = async (t, prev) => {
    try {
      return await api.post(`/api/signals1/${id}/apply-template`, { card: cardFromTemplate(t, prev) });
    } catch (e) {
      setError(e.message);
    }
  };
  const tplActions = {
    onSave: async (card, name, kind) => {
      try {
        await flush();
        await api.post("/api/signals1-templates", { projectId: id, name, kind, card });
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
  const previewCard = (c) => api.post(`/api/signals1/${id}/card-preview`, { card: c, look }).then((r) => `${p.base}${r.path}?v=${r.at}`);
  // v3: a still of the name strap in the chosen style, on a frame of this video
  const previewStrap = (lk) => api.post(`/api/signals1/${id}/strap-preview`, { look: lk }).then((r) => ({ url: `${p.base}${r.path}?v=${r.at}`, speaker: r.speaker }));
  const cardProps = { now, upload, assetUrl, frameUrl, templates, tplActions, applyTemplate, checkRender: previewCard };

  // a Short needs a clip, or a shown line that was found in the subtitles (lines alone are enough)
  const canMake = short.segments.length > 0 || ((short.quotes || []).some((q) => q.text && !q.off) && linesInfo.ranges?.length > 0);
  const tabs = [
    ["source", "Source", p.transcript ? "transcript ready" : "add the transcript"],
    ["moments", "Moments", `${linesInfo.ranges?.length ? `${linesInfo.ranges.length} line${linesInfo.ranges.length === 1 ? "" : "s"} · ` : ""}${short.segments.length} clip${short.segments.length === 1 ? "" : "s"} · ${fmt(total)}`],
    ["style", "Style", `${look.aspect || "9:16"} · captions ${look.captions ? "on" : "off"}`],
    ["make", "Make", p.renders?.length ? `${p.renders.length} Short${p.renders.length === 1 ? "" : "s"} made` : "not made yet"],
    ["graphic", "Graphic video", "talk → animated scenes"],
  ];
  return (
    <Videos.Provider value={p.sources || []}>
    <div className="s4">
      <div className="chtop">
        <button className="ghost sm" onClick={async () => { await flush().catch(() => {}); onClose(); }}>← All projects</button>
        <input className="chname" value={title} onChange={(e) => setTitle(e.target.value)} onBlur={rename} onKeyDown={(e) => e.key === "Enter" && e.target.blur()} />
        <span className="muted">{p.sources?.length > 1 ? `${p.sources.length} videos · ` : ""}{fmt(p.duration)} · {p.width}×{p.height}</span>
        <span className={`savestate ${saved}`}>{saved === "saving" ? "Saving…" : saved === "error" ? "Not saved" : "Saved on this Mac"}</span>
        <span className="grow" />
        <button className="iconbtn danger" onClick={removeProject} disabled={!!busy} title="Delete this project" aria-label="Delete this project"><Icon name="trash" /></button>
        <button className="s4make" onClick={render} disabled={!!busy || !canMake || !p.videoOk} title={!p.videoOk ? "The video file is missing" : canMake ? "Check the starts, ends and captions, then make the Short" : "Add a clip, or show a line that is found in the subtitles, first"}>
          <Icon name="play" /> {busy === "check-edges" ? "Checking…" : busy === "render" ? "Making…" : p.renders?.length ? "Make again" : "Make the Short"}
        </button>
      </div>
      <nav className="s4tabs" role="tablist">
        {tabs.map(([v, l, sub], i) => (
          <button key={v} role="tab" aria-selected={curTab === v} className={curTab === v ? "on" : ""} onClick={() => setTab(v)}>
            <span className="s4n">{i + 1}</span>
            <span className="s4l"><b>{l}</b><small>{sub}</small></span>
          </button>
        ))}
      </nav>
      {!p.videoOk && <p className="hint warn">The video file has moved or been deleted ({p.videoPath}). Add it again to keep editing.</p>}

      <div className="s4pane" hidden={curTab !== "source"}>
      <VideosCard p={p} id={id} setP={setP} busy={busy} job={job} run={runReq} setError={setError} />
      <EventCard p={p} id={id} setP={setP} busy={busy} job={job} runJob={runJob} setError={setError} />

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
          <button className="ghost sm" onClick={() => runJob("transcribe", `/api/signals1/${id}/transcribe`, { language: lang })} disabled={!!busy || !whisperOk || !p.videoOk}>
            <Icon name="wand" /> {busy === "transcribe" ? "Making transcript…" : p.transcript ? "Make again with Whisper" : "Make with Whisper"}
          </button>
        </div>
        {busy === "transcribe" && job && <JobStatus job={job} />}
      </section>
      {p.transcript && (
        <div className="s4next">
          <button className="sm" onClick={() => setTab("moments")}>Next: pick the moments →</button>
        </div>
      )}
      </div>


      <div className="shgrid" hidden={curTab !== "moments" && curTab !== "style"}>
        <div className="shplayer">
          {vids.length > 1 && (
            <div className="seg sm vidpick" role="group" aria-label="Video in the player">
              {vids.map((v, i) => (
                <button key={v.id} className={i === shownVid ? "on" : ""} onClick={() => seek(v.offset)} title={`${v.title} · starts at ${mmss(v.offset)} on the timeline`}>
                  V{i + 1} · {shortTitle(v.title, 18)}
                </button>
              ))}
            </div>
          )}
          <div className="player">
            <video ref={videoRef} src={`/api/signals1/${id}/video?src=${vids[shownVid]?.id || ""}&v=${vkey}`} controls preload="metadata" onLoadedMetadata={onVideoLoaded} />
          </div>
          <p className="hint">Scrub here to find moments; use <b>⤓ now</b> next to a time to take the player's position.</p>
          <div className="card shtotal">
            <b>{fmt(total)}</b> <span className="muted">about, before voice-overs · {short.intro.length} card{short.intro.length === 1 ? "" : "s"} before · {short.segments.length} clip{short.segments.length === 1 ? "" : "s"} · {short.outro.length} after</span>
          </div>
        </div>

        <div className="shedit">
          <div className="s4group" hidden={curTab !== "moments"}>
          <details className="card chstep s4pick" open={!short.segments.length || busy === "draft" || busy === "check" || busy === "topics"}>
            <summary className="chstephead">
              <h3><Icon name="sparkle" /> {short.segments.length ? "Pick again with AI" : "Pick the moments with AI"}</h3>
              <span className="hint">
                {mode === "summary" ? "The AI picks the best line for each key point, in order: a highlight summary" : "The AI picks the boldest, freshest, most insightful statements, strongest first"}
                {topicIds.length ? ` from the ${topicIds.length === 1 ? "chosen topic" : `${topicIds.length} chosen topics`}.` : " from the whole video."} You can also add clips by hand below.
              </span>
            </summary>
            <Topics
              topics={p.topics || []}
              chosen={topicIds}
              setChosen={setTopicIds}
              busy={busy}
              canRun={!!p.transcript}
              find={() => runJob("topics", `/api/signals1/${id}/topics`, { engine: cfg.engine, ollamaModel: cfg.ollamaModel })}
              play={(t) => seek(t.start, true)}
            />
            {busy === "topics" && job && <JobStatus job={job} />}
            <div className="seg sm shmode">
              <button className={mode !== "summary" ? "on" : ""} onClick={() => setMode("insights")} disabled={!!busy} title="Bold, fresh, insightful statements that work on their own">Bold insights</button>
              <button className={mode === "summary" ? "on" : ""} onClick={() => setMode("summary")} disabled={!!busy} title="The key points in order, as a highlight reel">Summarize</button>
            </div>
            <EnginePicker cfg={cfg} setCfg={setCfg} engines={engines} ollama={ollama} meta={{}} exclude={["chat"]} />
            <div className="row wrap chgo">
              <select value={seconds} onChange={(e) => setSeconds(Number(e.target.value))} disabled={!!busy} title="How long the Short should be">
                {(mode === "summary" ? [...LENGTHS, 120, 180] : LENGTHS).map((n) => <option key={n} value={n}>About {n >= 120 ? `${n / 60} min` : `${n} s`}</option>)}
              </select>
              <select value={look.sceneMax || 12} onChange={(e) => setLook("sceneMax", Number(e.target.value))} disabled={!!busy} title="The longest a scene may be: the AI picks shorter moments, and cuts longer ones at a sentence">
                {[6, 8, 10, 12, 15, 20, 25].map((n) => <option key={n} value={n}>Scenes up to {n} s</option>)}
              </select>
              <label className="check tight qcutpick" title="Let the AI cut out filler inside a scene (it joins 2-3 parts of the same answer). Off: each scene is one unbroken piece.">
                <input type="checkbox" checked={!!look.pickCuts} onChange={(e) => setLook("pickCuts", e.target.checked)} disabled={!!busy} /> Cuts inside scenes
              </label>
              <input className="grow" value={focus} onChange={(e) => setFocus(e.target.value)} disabled={!!busy} placeholder="Optional: what it should be about (e.g. the Mulai pitch, the fraud numbers)" />
              <button className="sm" onClick={draft} disabled={!!busy || !p.transcript}>
                <Icon name="sparkle" /> {busy === "draft" ? "Finding moments…" : short.segments.length ? "Pick again" : mode === "summary" ? (topicIds.length ? "Summarize the topic" + (topicIds.length > 1 ? "s" : "") : "Summarize the video") : "Find bold insights"}
              </button>
            </div>
            {linesInfo.seconds > 0 && (
              <p className="hint">
                The length includes your lines first ({linesInfo.seconds.toFixed(1)} s): Pick fills about {Math.max(10, Math.round(seconds - linesInfo.seconds))} s with scenes, and never reuses a moment a line already plays.
              </p>
            )}
            {(busy === "draft" || busy === "check") && job && <JobStatus job={job} />}
          </details>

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
            frameUrl={frameUrl}
            linesInfo={linesInfo}
          />
          <QuoteLines onPlaced={setLinesInfo} short={short} setShort={setShort} upload={upload} assetUrl={assetUrl} projectId={id} playClip={playClip} hasTranscript={!!p.transcript} setError={setError} now={now} duration={p.duration} frameUrl={frameUrl} busy={busy} job={job} check={() => runJob("check", `/api/signals1/${id}/check-speakers`, { engine: cfg.engine, ollamaModel: cfg.ollamaModel })} />
          <div className="s4next">
            <button className="ghost sm" onClick={() => setTab("style")}>Next: style →</button>
          </div>
          </div>

          <div className="s4group" hidden={curTab !== "style"}>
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

          <SpeakersCard short={short} setShort={setShort} frameUrl={frameUrl} upload={upload} assetUrl={assetUrl} />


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

          <Graphics canMake={canMake} setShort={setShort}
            id={id} p={p} short={short} look={look} setLook={setLook} upload={upload} assetUrl={assetUrl} flush={flush}
            busy={busy} job={job}
            fillAI={async () => {
              const filled = ["openerTitle", "label", "tickerText", "endSub"].some((k) => String(look[k] || "").trim()); // v4: dateline and event are yours: never filled
              const replace = filled && confirm("Replace the graphics text you already have? (Cancel fills only the empty fields.)");
              const ok = await runJob("graphics", `/api/signals1/${id}/fill-graphics`, { engine: cfg.engine, ollamaModel: cfg.ollamaModel, replace });
              if (ok) setNotice("The AI filled in the graphics text. Check it, then preview the style.");
            }}
          />

          <section className="card">
            <h3><Icon name="sliders" /> Look and sound</h3>
            <p className="hint">Your settings and logos are saved as the default for new projects.</p>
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
                      <option value="2.5">2.5×</option>
                      <option value="3">3×</option>
                    </select>
                  </span>
                )}
                {(look.framing === "speaker" || look.framing === "split") && (
                  <label className="check tight"><input type="checkbox" checked={look.calmCamera !== false} onChange={(e) => setLook("calmCamera", e.target.checked)} /> Calm camera: hold still, ease to a new place, cut to another seat</label>
                )}
                {(look.framing === "speaker" || look.framing === "split") && (
                  <label className="check tight"><input type="checkbox" checked={look.faceId !== false} onChange={(e) => setLook("faceId", e.target.checked)} /> Tell speakers apart by their event photo (Models: SFace)</label>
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
                <label className="check setmain"><input type="checkbox" checked={look.tighten !== false} onChange={(e) => setLook("tighten", e.target.checked)} /> <b>Remove pauses</b> <span className="muted">cut out silence between words</span></label>
                {look.tighten !== false && (
                  <div className="setrows">
                    <span className="setlab">Cut pauses over</span>
                    <span className="setctl">
                      <select value={Math.round((look.silenceMin || 0.15) * 1000)} onChange={(e) => setLook("silenceMin", Number(e.target.value) / 1000)}>
                        {[80, 100, 150, 200, 300, 500, 1000].map((n) => <option key={n} value={n}>{n} ms</option>)}
                      </select>
                    </span>
                    <span className="setlab">Keep around words</span>
                    <span className="setctl">
                      <select value={Math.round((look.silencePad || 0.04) * 1000)} onChange={(e) => setLook("silencePad", Number(e.target.value) / 1000)}>
                        {[20, 30, 40, 50, 80, 100].map((n) => <option key={n} value={n}>{n} ms</option>)}
                      </select>
                    </span>
                    <span className="setlab">Silence level</span>
                    <span className="setctl">
                      <select value={look.silenceDb || 0} onChange={(e) => setLook("silenceDb", Number(e.target.value))}>
                        <option value={0}>Auto</option>
                        {[-25, -30, -35, -40, -45, -50, -55, -60].map((d) => <option key={d} value={d}>{d} dB</option>)}
                      </select>
                    </span>
                  </div>
                )}
                <label className="check setmain"><input type="checkbox" checked={look.wholeSentences !== false} onChange={(e) => setLook("wholeSentences", e.target.checked)} /> <b>Full sentences</b> <span className="muted">never stop mid-sentence</span></label>
                <label className="check setmain"><input type="checkbox" checked={look.wordTimes !== false} onChange={(e) => setLook("wordTimes", e.target.checked)} /> <b>Captions on the voice</b> <span className="muted">each word shown when it is said (Whisper)</span></label>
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
                <label className="check setmain"><input type="checkbox" checked={look.strap} onChange={(e) => setLook("strap", e.target.checked)} /> <b>Name strap</b> <span className="muted">the speaker's name and role</span></label>
                {look.strap && (
                  <div className="setrows">
                    <span className="setlab">Style</span>
                    <span className="setctl">
                      <select value={look.strapStyle || "auto"} onChange={(e) => setLook("strapStyle", e.target.value)}>
                        {STRAP_STYLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                      </select>
                    </span>
                    <span className="setlab">Placement</span>
                    <span className="setctl">
                      <select value={look.strapPos || "bl"} onChange={(e) => setLook("strapPos", e.target.value)}>
                        <option value="bl">Bottom left</option>
                        <option value="br">Bottom right</option>
                        <option value="tl">Top left</option>
                        <option value="tr">Top right</option>
                      </select>
                    </span>
                    <span className="setlab">Height</span>
                    <span className="setctl">
                      <select value={look.strapHeight ? "own" : "auto"} onChange={(e) => setLook("strapHeight", e.target.value === "own" ? (look.strapPos || "bl")[0] === "t" ? 20 : 60 : 0)}>
                        <option value="auto">Automatic (clear of the subtitles)</option>
                        <option value="own">My own height</option>
                      </select>
                    </span>
                    {look.strapHeight > 0 && (
                      <>
                        <span className="setlab">top</span>
                        <span className="setctl">
                          <input type="range" min="5" max="90" step="1" value={look.strapHeight} onChange={(e) => setLook("strapHeight", Number(e.target.value))} />
                          <span className="hint">bottom · {look.strapHeight}% down</span>
                        </span>
                      </>
                    )}
                    <StrapPreview look={look} preview={previewStrap} />
                    <span className="setlab">Show it</span>
                    <span className="setctl">
                      <select value={look.strapWhen || "every"} onChange={(e) => setLook("strapWhen", e.target.value)}>
                        <option value="every">On every line and scene</option>
                        <option value="change">Only when the speaker changes</option>
                      </select>
                    </span>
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
              <div className="field">
                <label>Loudness</label>
                <select value={look.loudness ?? -14} onChange={(e) => setLook("loudness", Number(e.target.value))}>
                  <option value={-14}>YouTube, Instagram (−14 LUFS)</option>
                  <option value={-16}>A little quieter (−16 LUFS)</option>
                  <option value={0}>Leave as mixed</option>
                </select>
                <label className="check"><input type="checkbox" checked={look.voiceLevel !== false} onChange={(e) => setLook("voiceLevel", e.target.checked)} /> Same level for every speaker and the voice-over</label>
                <span className="hint">The finished Short is measured and set to this loudness, so it plays as loud as other videos.</span>
              </div>
            </div>
          </section>
          <div className="s4next">
            <button className="sm" onClick={render} disabled={!!busy || !canMake || !p.videoOk}>Next: make the Short →</button>
          </div>
          </div>
        </div>
      </div>
      <div className="s4pane" hidden={curTab !== "graphic"}>
        {curTab === "graphic" && <SignalsGraphicVideo1 id={id} p={p} cfg={cfg} setCfg={setCfg} engines={engines} ollama={ollama} setError={setError} setNotice={setNotice} outerBusy={busy} />}
      </div>
      <div className="s4pane" hidden={curTab !== "make"}>
      <section className="card shrender">
        {(() => {
          // v4: the shapes to make in one go: each becomes its own video
          const picked = look.makeAspects?.length ? look.makeAspects : [look.aspect || "9:16"];
          const flip = (v) => {
            const next = picked.includes(v) ? picked.filter((x) => x !== v) : [...picked, v];
            if (next.length) setLook("makeAspects", ["9:16", "16:9", "4:5", "1:1"].filter((x) => next.includes(x)));
          };
          return (
            <div className="s4shapes">
              <span className="s4shapes-l">Make these shapes</span>
              {[["9:16", "Shorts, Reels, TikTok"], ["16:9", "YouTube, LinkedIn"], ["4:5", "Feed"], ["1:1", "Square"]].map(([v, l]) => (
                <label key={v} className={`s4shape${picked.includes(v) ? " on" : ""}`} title={l}>
                  <input type="checkbox" checked={picked.includes(v)} disabled={!!busy} onChange={() => flip(v)} />
                  <i style={{ aspectRatio: v.replace(":", " / ") }} />
                  <b>{v}</b>
                  <small>{l}</small>
                </label>
              ))}
              {picked.length > 1 && <span className="hint">{picked.length} videos, made one after another (about {picked.length}× the time).</span>}
            </div>
          );
        })()}
        <div className="row wrap">
          <button onClick={render} disabled={!!busy || !canMake || !p.videoOk}>
            <Icon name="play" /> {busy === "check-edges" ? "Checking starts, ends & captions…" : busy === "render" ? "Making the Short…" : (look.makeAspects?.length > 1 ? `Make ${look.makeAspects.length} videos` : p.renders?.length ? "Make the Short again" : "Make the Short")}
          </button>
          {(busy === "render" || busy === "check-edges") && job?.id && (
            <button className="ghost danger" onClick={stopRender} disabled={stopping || job.step === "Stopping…"} title="Stop making this Short: nothing is saved, your clips stay as they are">
              <Icon name="x" /> {stopping || job.step === "Stopping…" ? "Stopping…" : "Stop rendering"}
            </button>
          )}
          {!canMake && <span className="hint">Add a clip, or show a line that is found in the subtitles, first.</span>}
        </div>
        {(busy === "render" || busy === "check-edges") && job && <JobStatus job={job} />}
        {preFix && (
          <EdgeFixDialog
            title="Before making the Short"
            fix={preFix}
            segs={(latest.current || short).segments}
            playClip={playClip}
            onApply={applyPreFix}
            onSkip={() => {
              setPreFix(null);
              makeShort();
            }}
            onClose={() => setPreFix(null)}
          />
        )}
        {p.renders?.length > 0 && (
          <div className="shrenders">
            {p.renders.map((r) => (
              <figure key={r.id}>
                <video src={`${p.base}${r.file}#t=1`} controls preload="metadata" />
                <figcaption>
                  <b>{r.title}</b>
                  <span className="muted">{r.aspect && <b className="s4ar">{r.aspect}</b>} {fmt(r.duration)} · {new Date(r.createdAt).toLocaleString()}</span>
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
    </Videos.Provider>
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

function ClipEditor({ short, setShort, cues, duration, now, playClip, ai, projectId, busy, job, runJob, flush, setError, hasTranscript, frameUrl, linesInfo = { seconds: 0, ranges: [] } }) {
  const [history, setHistory] = useState([]); // earlier versions of the clips, for Undo
  const [finding, setFinding] = useState(false);
  const [inserting, setInserting] = useState(null); // position with the "add clip here" box open
  const [aiAt, setAiAt] = useState(null); // clip id the AI is rewriting
  const [proposal, setProposal] = useState(null); // { id, kind, text }
  const [tools, setTools] = useState(null); // { id, kind } with the rewrite panel open
  const [open, setOpen] = useState(() => new Set()); // clip ids shown with their editable fields
  const [edgeRun, setEdgeRun] = useState(null); // v4: the AI reading where scenes start and end
  const [edgeFix, setEdgeFix] = useState(null); // v4: its suggestions, shown for applying or skipping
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
    if (segs.length >= MAX_SCENES) return setInserting(null);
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
    await runJob(kind, `/api/signals1/${projectId}/${route}`, { ...ai, ...body });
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
      const r = await api.post(`/api/signals1/${projectId}/clip-ai`, { ...ai, short: latest.current, index: latest.current.segments.findIndex((x) => x.id === s.id), kind, instruction });
      setProposal({ id: s.id, kind, text: r.text });
    } catch (e) {
      setError(e.message);
    } finally {
      setAiAt(null);
    }
  }
  // v4: the AI suggests where each scene should start and end (by meaning); nothing changes
  // until the creator applies them in the dialog
  async function fixEdges() {
    setError("");
    try {
      await flush();
      setEdgeRun({ step: "Starting", progress: 0, log: [] });
      const { jobId } = await api.post(`/api/signals1/${projectId}/fix-edges`, ai);
      setEdgeFix(await waitForJob(jobId, setEdgeRun));
    } catch (e) {
      setError(e.message);
    } finally {
      setEdgeRun(null);
    }
  }
  function applyEdges(ids) {
    const pick = new Map(edgeFix.proposals.filter((x) => ids.has(x.id)).map((x) => [x.id, x]));
    if (pick.size) setSegs(latest.current.segments.map((s) => (pick.has(s.id) ? withEdgeFix(s, pick.get(s.id)) : s)));
    setEdgeFix(null);
  }
  function accept() {
    const { id, kind, text } = proposal;
    upd(id, kind === "captions" ? { captionText: text } : { voiceText: text }, true);
    setProposal(null);
    setTools(null);
  }

  const aiBusy = aiAt !== null || !!busy || !!edgeRun;
  const voiced = segs.filter((s) => s.audio === "voice").length;
  const total = segs.reduce((a, s) => a + plen(s), 0);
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
      <div className="shhead s4chead">
        <h3><Icon name="film" /> Clips from the video</h3>
        <div className="stats">
          <span><b>{segs.length}</b>/{MAX_SCENES} scenes</span>
          <span><b>{fmt(total)}</b>{linesInfo.seconds > 0 ? <> + {linesInfo.seconds.toFixed(1)} s lines = <b>{fmt(total + linesInfo.seconds)}</b></> : ""}</span>
          {segs.length > 0 && <span className={named < segs.length ? "warn" : ""}>{named}/{segs.length} named</span>}
          {voiced > 0 && <span>{voiced} voice-over</span>}
        </div>
        <span className="grow" />
        <button className="iconbtn" onClick={undo} disabled={!history.length || aiBusy} title="Undo last change (⌘Z)"><Icon name="undo" /></button>
        <button className={`iconbtn${finding ? " on" : ""}`} onClick={() => setFinding(!finding)} title="Find & replace words in all captions, narration and speaker names (⌘F)"><Icon name="search" /></button>
        <button className="ghost sm" onClick={() => blank(segs.length)} disabled={segs.length >= MAX_SCENES} title={segs.length >= MAX_SCENES ? `Up to ${MAX_SCENES} scenes in a Short` : "A new clip starting at the player's position"}>
          <Icon name="new" /> Add clip
        </button>
      </div>
      <div className="toolbar s4ctool">
        <div className="row">
          <button className="sm" onClick={fixEdges} disabled={aiBusy || !hasTranscript || !segs.length} title="The AI reads the sentences around every scene and suggests where each should start and end, so it is one whole thought. You choose which changes to use.">
            <Icon name="wand" /> {edgeRun ? "Checking starts & ends…" : "AI: fix starts & ends"}
          </button>
          <button className="ghost sm" onClick={() => job_("speakers", "find-speakers")} disabled={aiBusy || !hasTranscript || !segs.length} title={hasTranscript ? "The AI reads the transcript and names who is talking in every clip" : "Needs the transcript from step 1"}>
            <Icon name="mic" /> {busy === "speakers" ? "Finding speakers…" : named ? "Find speakers again" : "Find who's speaking"}
          </button>
          {voiced > 0 && <button className="sm" onClick={() => job_("polish", "polish")} disabled={aiBusy || !voiced} title={voiced ? "Rewrite every voice-over so the Short flows as one story" : "Switch a clip to Voice-over first: this rewrites the narration"}>
            <Icon name="sparkle" /> {busy === "polish" ? "Polishing…" : "Polish story flow"}
          </button>}
        </div>
        <span className="hint">The AI checks are also run before each render.</span>
      </div>
      {finding && <ClipFind segs={segs} cues={cues} setSegs={setSegs} openClip={openClip} onClose={() => setFinding(false)} disabled={aiBusy} />}
      {["speakers", "polish", "moment"].includes(busy) && job && <JobStatus job={job} />}
      {edgeRun && <JobStatus job={edgeRun} />}
      {edgeFix && <EdgeFixDialog fix={edgeFix} segs={segs} playClip={playClip} onApply={applyEdges} onClose={() => setEdgeFix(null)} />}
      {segs.length === 0 && <p className="hint">No clips yet: let the AI pick them (step 2), add one at the player's position, or describe one below.</p>}

      <ClipInsert at={0} open={inserting === 0} setOpen={setInserting} blank={blank} find={findMoment} working={busy === "moment" && inserting === 0} disabled={aiBusy} canFind={hasTranscript} full={segs.length >= MAX_SCENES} />
      {segs.map((s, k) => (
        <div key={s.id}>
          <Overlap s={s} k={k} segs={segs} lines={linesInfo.ranges} />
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
            preview={<FramePreview c={short.speakerCheck?.items?.[s.id]} at={s} frameUrl={frameUrl} aspect={short.look?.aspect} focus={s.focus} onFocus={(f) => upd(s.id, { focus: f || undefined }, true)} />}
            accept={accept}
            discard={() => setProposal(null)}
          />
          <ClipInsert at={k + 1} open={inserting === k + 1} setOpen={setInserting} blank={blank} find={findMoment} working={busy === "moment" && inserting === k + 1} disabled={aiBusy} canFind={hasTranscript} full={segs.length >= MAX_SCENES} />
        </div>
      ))}
    </section>
  );
}

function ClipRow({ s, k, n, lines, max, now, play, set, snap, editing, setEditing, onMove, onRemove, tools, setTools, working, aiBusy, askAI, proposal, accept, discard, preview }) {
  const caps = s.captionText || lines.join("\n");
  const edited = !!s.captionText && s.captionText !== lines.join("\n");
  const capLines = caps ? caps.split("\n").length : 0;
  const voiceWords = (s.voiceText || "").split(/\s+/).filter(Boolean).length;
  const fitWords = Math.max(6, Math.round(plen(s) * 2.4));
  const [more, setMore] = useState(false);
  if (!editing) {
    const [who, ...role] = String(s.speaker || "").split(",").map((x) => x.trim());
    return (
      <article className={`scene shclip s4clip${working ? " working" : ""}`}>
        <div className="s4cprev">{preview}</div>
        <div className="s4cmain" onClick={(e) => !e.target.closest("button") && setEditing(true)} title="Click to edit this clip">
          <div className="s4cl1">
            <span className="snum">{k + 1}</span>
            {s.speaker ? <b className="s4cwho">{who}</b> : <b className="s4cwho warn">Who's speaking?</b>}
            {role.length > 0 && <span className="s4crole">{role.filter(Boolean).join(", ")}</span>}
          </div>
          <div className="s4cl2">
            <VideoTag t={s.start} />
            <span className="s4chip mono">{fmt(s.start)} – {fmt(s.end)}</span>
            <span className="s4chip mono">{plen(s).toFixed(1)} s</span>
            {s.parts?.length >= 2 && <span className="s4chip">{s.parts.length} parts</span>}
            {s.audio === "voice" && <span className="s4chip ai">voice-over</span>}
            {edited && <span className="s4chip">captions edited</span>}
          </div>
          {s.audio === "voice" && <p className="s4csays voice">{s.voiceText || <span className="muted">(voice-over not written yet)</span>}</p>}
          {caps ? <p className={`s4csays${more ? "" : " clamp"}`}>{caps}</p> : <p className="hint">No transcript lines in this part of the video.</p>}
          {s.note && <p className="s4cnote">AI picked it: {s.note}</p>}
        </div>
        <div className="s4ctools">
          <button className="iconbtn" onClick={play} title="Play this clip in the player"><Icon name="play" /></button>
          <button className="iconbtn" onClick={() => setEditing(true)} title="Edit the times, captions, speaker and voice-over"><Icon name="edit" /></button>
          <button className="iconbtn" onClick={() => onMove(-1)} disabled={k === 0 || aiBusy} title="Move up"><Icon name="up" /></button>
          <button className="iconbtn" onClick={() => onMove(1)} disabled={k === n - 1 || aiBusy} title="Move down"><Icon name="down" /></button>
          <button className="iconbtn danger" onClick={onRemove} disabled={aiBusy} title="Remove clip"><Icon name="trash" /></button>
        </div>
      </article>
    );
  }
  return (
    <article className={`scene shclip${working ? " working" : ""}`}>
      <div className="shcliphead">
        <span className="snum">{k + 1}</span>
        {s.parts?.length >= 2 ? (
          <span className="shtimes">{fmt(s.start)} – {fmt(s.end)}</span>
        ) : (
          <>
            <TimeBox label="from" value={s.start} max={max} now={now} onChange={(t) => set({ start: t, end: Math.max(t + 0.5, s.end) }, true)} />
            <TimeBox label="to" value={s.end} max={max} now={now} onChange={(t) => set({ end: Math.max(s.start + 0.5, t) }, true)} />
          </>
        )}
        <span className="muted">{plen(s).toFixed(1)} s</span>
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
      <PartsEditor x={s} max={max} now={now} play={play} onChange={(part) => set({ ...part, captionText: "" }, true)} />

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

function ClipInsert({ at, open, setOpen, blank, find, working, disabled, canFind, full }) {
  const [what, setWhat] = useState("");
  if (!open) {
    return (
      <div className="insert">
        <button className="insertbtn" onClick={() => setOpen(at)} disabled={disabled || full}>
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
          onRemove={() => confirm("Remove this card?") && onChange((l) => l.filter((x) => x.id !== c.id))}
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
          <button className="ghost xs" onClick={() => { const name = prompt("Save this design as a template for future Shorts. Name:", tpl && !tpl.builtin ? tpl.name : ""); if (name) tplActions.onSave(c, name, kind); }}>Save as template</button>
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
// v3: what the opener / closer shows: the animated logo + headline, the speaker photo montage, or both
function ShowPick({ k, look, setLook, short }) {
  const v = look[k] || "reveal";
  const people = (short.speakersCard?.people || []).filter((x) => x.include && x.speaker).length || new Set([...(short.quotes || []), ...short.segments].filter((x) => x.speaker && short.speakerCheck?.items?.[x.id]).map((x) => x.speaker)).size;
  const opts = [["reveal", "Logo + title reveal"], ["montage", "Speaker photo montage"], ["both", "Both"]];
  return (
    <div className="qshowpick">
      <span className="setlab">Show</span>
      <div className="seg">
        {opts.map(([o, l]) => <button key={o} className={v === o ? "on" : ""} onClick={() => setLook(k, o)}>{l}</button>)}
      </div>
      {v !== "reveal" && (people ? <span className="muted">{people} speaker{people === 1 ? "" : "s"}, about {(0.5 + Math.min(6, people) * 1.1).toFixed(1)} s{v === "both" ? (k === "openerShow" ? ", after the logo" : ", before the end logo") : ""}</span> : <span className="hint warn">No speakers yet: run Check speakers in "Lines first"</span>)}
    </div>
  );
}

// v3: how long a scene or line plays: its parts added up (the gaps between them are cut out)
const plen = (x) => (x?.parts?.length >= 2 ? x.parts.reduce((a, p) => a + p.end - p.start, 0) : (x?.end ?? 0) - (x?.start ?? 0));

// v3: a scene or line cut into parts. "Cut" splits it in two (at the player's time if inside,
// else the middle); trim the parts' edges to leave out what's said in between.
function PartsEditor({ x, max, now, play, onChange, onlySplit = false }) {
  const parts = x.parts?.length >= 2 ? x.parts : null;
  const split = () => {
    const at = now > x.start + 0.6 && now < x.end - 0.6 ? now : (x.start + x.end) / 2;
    onChange({ parts: [{ start: x.start, end: at }, { start: at, end: x.end }] });
  };
  if (!parts) {
    return (
      <button className="ghost xs qcut" onClick={split} title="Cut into parts, to leave out a section in between (splits at the player's time, or the middle)">
        ✂ Cut into parts
      </button>
    );
  }
  if (onlySplit) return null;
  const save = (list) => {
    const clean = list.filter((p) => p.end > p.start + 0.4).sort((a, b) => a.start - b.start);
    if (clean.length >= 2) onChange({ parts: clean, start: clean[0].start, end: clean[clean.length - 1].end });
    else onChange({ parts: [], start: (clean[0] || x).start, end: (clean[0] || x).end });
  };
  const setP = (k, part) => save(parts.map((p, j) => (j === k ? { ...p, ...part } : p)));
  return (
    <div className="qparts">
      <div className="qpartshead">
        <b>✂ {parts.length} parts</b>
        <span className="muted">{plen({ parts }).toFixed(1)} s play · {(x.end - x.start - plen({ parts })).toFixed(1)} s cut out</span>
        {play && <button className="ghost xs" onClick={play} title="Play the parts back to back"><Icon name="play" /> Play</button>}
      </div>
      {parts.map((p, k) => (
        <div key={k} className="qpart">
          <span className="muted">Part {k + 1}</span>
          <TimeBox label="from" value={p.start} max={max} now={now} onChange={(t) => setP(k, { start: t, end: Math.max(t + 0.5, p.end) })} />
          <TimeBox label="to" value={p.end} max={max} now={now} onChange={(t) => setP(k, { end: Math.max(p.start + 0.5, t) })} />
          <span className="muted">{(p.end - p.start).toFixed(1)} s</span>
          {k < parts.length - 1 && parts[k + 1].start - p.end > 0.05 && <span className="qgap">✂ {(parts[k + 1].start - p.end).toFixed(1)} s cut</span>}
          {k < parts.length - 1 && parts[k + 1].start - p.end <= 0.05 && <span className="hint">no gap yet: move this end or the next start</span>}
          <button className="iconbtn danger" onClick={() => save(parts.filter((_, j) => j !== k))} title="Remove this part"><Icon name="trash" /></button>
        </div>
      ))}
      <div className="row tightrow">
        <button className="ghost xs" onClick={() => { const l = parts[parts.length - 1]; save([...parts, { start: Math.min(max || Infinity, l.end + 1), end: Math.min(max || Infinity, l.end + 4) }]); }} disabled={parts.length >= 8}>
          <Icon name="plus" size={12} /> Add part
        </button>
        <button className="ghost xs" onClick={() => save([{ start: parts[0].start, end: parts[parts.length - 1].end }])} title="Back to one piece, from the first part's start to the last part's end">
          <Icon name="undo" /> Join back
        </button>
      </div>
    </div>
  );
}

// v3: a scene that plays a moment a line (or an earlier scene) already plays: that part is cut
// out when the Short is made, so nothing plays twice
const KIND_NAME = { bold: "Bold", fresh: "Fresh", insightful: "Insightful" };
function Overlap({ s, k, segs, lines }) {
  const mine = s.parts?.length >= 2 ? s.parts : [s];
  const over = (r) => mine.reduce((a, x) => a + Math.max(0, Math.min(x.end, r.end) - Math.max(x.start, r.start)), 0);
  const hits = [
    ...lines.map((r) => [over(r), `a ${KIND_NAME[r.kind] || ""} line`]),
    ...segs.slice(0, k).flatMap((o, j) => (o.parts?.length >= 2 ? o.parts : [o]).map((r) => [over(r), `scene ${j + 1}`])),
  ].filter(([d]) => d > 0.3);
  if (!hits.length) return null;
  const d = hits.reduce((a, [x]) => a + x, 0);
  const left = plen(s) - d;
  return (
    <p className="hint warn qover">
      ⚠ {d.toFixed(1)} s of this scene repeats {[...new Set(hits.map(([, w]) => w))].join(" and ")}: {left >= 2.5 ? `that part is cut out when the Short is made (${left.toFixed(1)} s left)` : "it will be left out of the Short"}. Change its times to use a different moment.
    </p>
  );
}

function StrapPreview({ look, preview }) {
  const [img, setImg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const key = JSON.stringify([look.strapStyle, look.strapPos, look.strapHeight, look.captions, look.captionPos, look.captionStyle, look.accent, look.style, look.font, look.brandColor, look.aspect, look.headline, look.ticker]);
  useEffect(() => {
    let live = true;
    setBusy(true);
    const t = setTimeout(() => {
      preview(look)
        .then((r) => live && (setImg(r), setErr("")))
        .catch((e) => live && setErr(e.message))
        .finally(() => live && setBusy(false));
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="qstrapprev">
      {img ? <img src={img.url} alt="Name strap preview" className={busy ? "busy" : ""} /> : <div className="qstrapempty">{err || "Drawing the preview…"}</div>}
      <span className="muted">{busy ? "Updating…" : err ? err : `Preview: ${img?.speaker || ""}`}</span>
    </div>
  );
}

const STRAP_STYLES = [
  ["auto", "The style's own"],
  ["minimal", "Minimal (name over a line)"],
  ["wire", "Wire (rising text)"],
  ["red", "News red box"],
  ["business", "Business two-tone"],
  ["corporate", "Corporate panel"],
  ["terminal", "Terminal (data look)"],
  ["exec", "Executive (clean)"],
  ["doc", "Documentary (serif)"],
  ["kinetic", "Kinetic (big, bold)"],
];

// v3: a speaker's face, cut from the video frame (from Check speakers), or their own photo
function FacePhoto({ p, frameUrl, assetUrl, size = 64 }) {
  if (p.photo) return <img className="qface" src={assetUrl(p.photo)} alt="" style={{ width: size, height: size }} />;
  if (p.t === undefined || p.t === null) return <div className="qface empty" style={{ width: size, height: size }}>?</div>;
  const side = Math.max(0.05, (p.fw || 0.06) * 2.6);
  const bgW = size / side;
  const bgH = (bgW * 9) / 16;
  return <div className="qface" style={{ width: size, height: size, backgroundImage: `url(${frameUrl(p.t)})`, backgroundSize: `${bgW}px ${bgH}px`, backgroundPosition: `${-(p.x * bgW - size / 2)}px ${-(p.y * bgH - size / 2)}px` }} />;
}

// v3: a card before the video with the speakers' photos, names and roles. The people come from
// Check speakers; each can be left out, renamed or given their own photo.
function SpeakersCard({ short, setShort, frameUrl, upload, assetUrl }) {
  const [peek, setPeek] = useState(false); // v4: the people list, shown while the card is off
  const c = short.speakersCard || { on: false, title: "Speakers", seconds: 4, people: [] };
  const set = (part) => setShort((s) => ({ ...s, speakersCard: { ...(s.speakersCard || c), ...part } }));
  const setP = (i, part) => set({ people: c.people.map((x, k) => (k === i ? { ...x, ...part } : x)) });
  const fill = () => {
    const items = short.speakerCheck?.items || {};
    const all = [...(short.quotes || []), ...short.segments].filter((x) => x.speaker && items[x.id]);
    const seen = new Map();
    for (const x of all) {
      const it = items[x.id];
      const prev = seen.get(x.speaker);
      if (!prev || (prev.wide && !it.wide)) seen.set(x.speaker, { ...it, speaker: x.speaker });
    }
    const people = [...seen.values()].map((it) => {
      const old = c.people.find((o) => o.speaker === it.speaker);
      return { speaker: it.speaker, include: old ? old.include : true, photo: old?.photo || "", t: it.t, x: it.x, y: it.y, fw: it.fw || 0.06, wide: it.wide };
    });
    set({ people, on: true });
  };
  const included = c.people.filter((x) => x.include).length;
  return (
    <section className="card qspk">
      <div className="shhead">
        <label className="check"><input type="checkbox" checked={!!c.on} onChange={(e) => set({ on: e.target.checked })} /> <h3 className="inl"><Icon name="mic" /> Speakers card</h3></label>
        <span className="muted">before the video: photos, names and roles</span>
        {!c.on && c.people.length > 0 && (
          <button className="ghost sm" onClick={() => setPeek(!peek)} title="The photos are also used by the speaker montage">
            {peek ? "Hide people" : `${c.people.length} people…`}
          </button>
        )}
      </div>
      {(c.on || peek) && (<>
      <div className="row wrap qspkbar">
        <button className="ghost sm" onClick={fill} disabled={!short.speakerCheck} title={short.speakerCheck ? "Take the people found by Check speakers" : "Run Check speakers (in Lines first) first"}>
          <Icon name="new" /> {c.people.length ? "Refresh from Check speakers" : "Add speakers from Check speakers"}
        </button>
        <input value={c.title ?? "Speakers"} maxLength={40} onChange={(e) => set({ title: e.target.value })} placeholder="Card title, e.g. Speakers" title="The title on the card" />
        <select value={c.seconds || 4} onChange={(e) => set({ seconds: Number(e.target.value) })} title="How long the card shows">
          {[2, 3, 4, 5, 6, 8].map((n) => <option key={n} value={n}>{n} s</option>)}
        </select>
        {!short.speakerCheck && <span className="hint">Run <b>Check speakers</b> in "Lines first" below, then add them here.</span>}
      </div>
      {c.people.length > 0 && (
        <>
          {!c.on && <p className="hint warn qspkoff">This card is <b>off</b>: it is not in the video. Tick <b>Speakers card</b> above to put it in (before the clips). The photos are still used by the speaker montage if you pick it.</p>}
          <p className="muted qspkcount">{included} of {c.people.length} on the card{included > 6 ? " (the first 6 fit)" : ""}</p>
          <div className="qspklist">
            {c.people.map((x, i) => (
              <div key={i} className={`qspkrow${x.include ? "" : " off"}`}>
                <label className="qshow" title="Put this person on the card"><input type="checkbox" checked={!!x.include} onChange={(e) => setP(i, { include: e.target.checked })} /> Include</label>
                <FacePhoto p={x} frameUrl={frameUrl} assetUrl={assetUrl} />
                <input className="grow" value={x.speaker} onChange={(e) => setP(i, { speaker: e.target.value })} placeholder="Name, role, company" />
                <label className="btn ghost xs" title="Use your own photo instead of the video frame">
                  <Icon name="image" /> {x.photo ? "Change" : "Photo"}
                  <input type="file" accept="image/*" hidden onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ""; const a = await upload(f); if (a) setP(i, { photo: a }); }} />
                </label>
                {x.photo && <button className="ghost xs" onClick={() => setP(i, { photo: "" })} title="Back to the face from the video">Use video</button>}
              </div>
            ))}
          </div>
        </>
      )}
      </>)}
    </section>
  );
}

// v3: a small picture of how the camera will frame a line or scene (from the last Check
// speakers): the frame at its middle, cropped to the Short's shape around the speaker.
const SHAPES = { "9:16": 9 / 16, "4:5": 4 / 5, "1:1": 1, "16:9": 16 / 9 };
// v4: click a preview to show where the speaker is: the camera then stays on that spot
function FramePreview({ c, at, frameUrl, aspect = "9:16", focus, onFocus }) {
  const [picking, setPicking] = useState(false);
  const mid = at && Number.isFinite(at.start) && Number.isFinite(at.end) ? (at.start + at.end) / 2 : c?.t ?? 0;
  const picker = picking && onFocus && <FocusPicker t={c?.t ?? mid} frameUrl={frameUrl} focus={focus} onPick={(f) => { onFocus(f); setPicking(false); }} onClose={() => setPicking(false)} />;
  if (focus) {
    const a = SHAPES[aspect] || 9 / 16;
    const h = 128;
    const w = Math.round(h * a);
    const imgW = (h * 16) / 9;
    const pos = imgW > w ? Math.max(0, Math.min(100, ((focus.x * imgW - w / 2) / (imgW - w)) * 100)) : 50;
    return (
      <>
        <button type="button" className="qframe hand" style={{ width: w, height: h }} onClick={() => setPicking(true)} title="You set where the speaker is. Click to change it">
          <img src={frameUrl(c?.t ?? mid)} alt="" style={{ objectPosition: `${pos}% 50%` }} />
          <span>your pick</span>
        </button>
        {picker}
      </>
    );
  }
  if (!c && at && Number.isFinite(at.start))
    // v4: not checked yet: the clip's own picture (whole frame) instead of a question mark
    return (
      <>
        <button type="button" className="qframe wide" style={{ width: 72, height: 128 }} onClick={() => onFocus && setPicking(true)} title="Who speaks here isn't checked yet (Find who's speaking). Click to show where the speaker is">
          <img src={frameUrl(mid)} alt="" style={{ objectFit: "contain" }} />
          <span>not checked</span>
        </button>
        {picker}
      </>
    );
  if (!c)
    return (
      <>
        <button type="button" className="qframe empty" onClick={() => onFocus && setPicking(true)} title={onFocus ? "Click to show where the speaker is (or click Check speakers)" : "Not checked yet: click Check speakers"}>?</button>
        {picker}
      </>
    );
  const stale = at && (Math.abs((at.start ?? c.start) - c.start) > 0.3 || Math.abs((at.end ?? c.end) - c.end) > 0.3);
  const a = SHAPES[aspect] || 9 / 16;
  const h = 128;
  const w = Math.round(h * a);
  const imgW = (h * 16) / 9;
  const pos = imgW > w ? Math.max(0, Math.min(100, ((c.x * imgW - w / 2) / (imgW - w)) * 100)) : 50;
  return (
    <>
      <button type="button" className={`qframe${c.wide ? " wide" : ""}${stale ? " stale" : ""}`} style={{ width: w, height: h }} onClick={() => onFocus && setPicking(true)} title={(stale ? "The times changed since the check: check speakers again" : c.wide ? "Can't tell who speaks here: the whole frame is shown" : "The camera follows this speaker") + (onFocus ? ". Wrong person? Click to show where the speaker is" : "")}>
        <img src={frameUrl(c.t)} alt="" style={c.wide ? { objectFit: "contain" } : { objectPosition: `${pos}% 50%` }} />
        <span>{stale ? "changed" : c.wide ? "whole frame" : c.voice !== null ? `voice ${Number(c.voice) + 1}` : "follows"}</span>
      </button>
      {picker}
    </>
  );
}

// The whole frame of the clip: click the person who speaks
// v4: the AI's suggested starts and ends (by meaning), one row per scene: what it says now and
// what it would say, with the reason. Each is applied or skipped; nothing changes until Apply.
// v4: a scene with the AI's suggestion applied: new start / end, and the caption text with its
// spelling fixes (new times without fixes: the captions go back to the transcript's words)
export function withEdgeFix(s, x) {
  const moved = Math.abs(x.start - s.start) > 0.01 || Math.abs(x.end - s.end) > 0.01;
  return { ...s, start: x.start, end: x.end, captionText: x.captionText || (moved ? "" : s.captionText) };
}

function EdgeFixDialog({ fix, segs, playClip, onApply, onClose, onSkip, title }) {
  const list = fix.proposals.filter((x) => segs.some((s) => s.id === x.id));
  const [on, setOn] = useState(() => new Set(list.map((x) => x.id)));
  const flip = (id) => setOn((o) => { const n = new Set(o); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const edited = (x) => !x.captionText && !!segs.find((s) => s.id === x.id)?.captionText;
  const moved = (x) => Math.abs(x.start - x.oldStart) > 0.01 || Math.abs(x.end - x.oldEnd) > 0.01;
  return createPortal(
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog edgefix">
        <h2>{title || "Starts and ends by meaning"}</h2>
        {list.length ? (
          <p>The AI read the sentences around each scene and suggests these changes, so every scene starts at the beginning of a thought and ends when it is finished, and the captions spell names, numbers and terms right. Tick the ones to use. {onSkip ? "" : "Render again to hear them (the cut points are then fine-tuned by ear)."}</p>
        ) : (
          <p>The AI checked {fix.checked} scene{fix.checked === 1 ? "" : "s"}: each already starts and ends on a full thought. Nothing to change.</p>
        )}
        {fix.skipped?.length > 0 && <p className="hint">Left out: {fix.skipped.join("; ")}.</p>}
        <div className="efl">
          {list.map((x) => (
            <label key={x.id} className={`efrow${on.has(x.id) ? " on" : ""}`}>
              <input type="checkbox" checked={on.has(x.id)} onChange={() => flip(x.id)} />
              <div className="grow">
                <div className="efhead">
                  <b>Scene {x.scene}</b>
                  {moved(x) ? (
                    <span className="muted">{fmt(x.oldStart)}–{fmt(x.oldEnd)} → {fmt(x.start)}–{fmt(x.end)} ({(x.end - x.start).toFixed(1)} s)</span>
                  ) : (
                    <span className="muted">captions only</span>
                  )}
                  <span className="grow" />
                  {moved(x) && <button type="button" className="ghost sm" onClick={(e) => { e.preventDefault(); playClip({ start: x.oldStart, end: x.oldEnd }); }}><Icon name="play" /> Now</button>}
                  <button type="button" className="ghost sm" onClick={(e) => { e.preventDefault(); playClip({ start: x.start, end: x.end }); }}><Icon name="play" /> {moved(x) ? "New" : "Play"}</button>
                </div>
                {x.reason && <div className="efwhy">{x.reason}</div>}
                {moved(x) && <div className="efold"><span>Now</span> {x.oldText}</div>}
                {moved(x) && <div className="efnew"><span>New</span> {x.newText}</div>}
                {x.fixes?.length > 0 && (
                  <div className="effix"><span>Captions</span> {x.fixes.map((f, i) => <span key={i} className="efpair"><s>{f.wrong}</s> → <b>{f.right}</b></span>)}</div>
                )}
                {edited(x) && <div className="hint">Your edited captions for this scene go back to the transcript's words.</div>}
              </div>
            </label>
          ))}
        </div>
        <div className="row efbar">
          <span className="grow" />
          <button className="ghost sm" onClick={onClose}>{list.length ? "Cancel" : "OK"}</button>
          {onSkip && <button className="ghost sm" onClick={onSkip}>Make it without changes</button>}
          {list.length > 0 && (
            <button className="sm" disabled={!on.size} onClick={() => onApply(on)}>
              Apply {on.size} change{on.size === 1 ? "" : "s"}{onSkip ? " and make the Short" : ""}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function FocusPicker({ t, frameUrl, focus, onPick, onClose }) {
  const [at, setAt] = useState(t);
  const [mark, setMark] = useState(focus || null);
  const click = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    setMark({ x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) });
  };
  return createPortal(
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog focuspick">
        <h2>Where is the speaker?</h2>
        <p>Click on the face of the person who speaks in this clip. The camera stays there, zoomed in.</p>
        <div className="fpimg" onClick={click}>
          <img src={frameUrl(at)} alt="A frame from the clip" />
          {mark && <i style={{ left: `${mark.x * 100}%`, top: `${mark.y * 100}%` }} />}
        </div>
        <div className="row fpbar">
          <button className="ghost sm" onClick={() => setAt(Math.max(0, at - 2))}>← 2 s earlier</button>
          <button className="ghost sm" onClick={() => setAt(at + 2)}>2 s later →</button>
          <span className="grow" />
          {focus && <button className="ghost sm" onClick={() => onPick(null)}>Back to automatic</button>}
          <button className="ghost sm" onClick={onClose}>Cancel</button>
          <button className="sm" disabled={!mark} onClick={() => onPick(mark)}>Use this spot</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

// "fassounds-advertising-promo-music-412207.mp3" → "Advertising promo music"
const trackName = (f) => {
  const w = f.replace(/\.[^.]+$/, "").split("-").filter((x) => !/^\d+$/.test(x));
  const t = w.slice(1).join(" ") || w.join(" ");
  return t.charAt(0).toUpperCase() + t.slice(1);
};

// v3: the user's Bold / Fresh / Insightful lines. Each is found in the subtitles (its seconds
// come from there); they play first, Bold then Fresh then Insightful, up to the set seconds,
// each with its flag in the top-right corner. The key-point scenes follow.
const KINDS = [
  ["bold", "Bold", "#F97316", "BOLD"],
  ["fresh", "Fresh", "#22C55E", "FRESH"],
  ["insightful", "Insightful", "#0EA5E9", "INSIGHTFUL"],
];
function QuoteLines({ onPlaced, short, setShort, upload, assetUrl, projectId, playClip, hasTranscript, setError, now, duration, frameUrl, busy, job, check }) {
  const look = short.look;
  const quotes = short.quotes || [];
  const max = look.quoteMax || 20;
  const vids = useContext(Videos);
  const [vf, setVf] = useState(""); // several videos: only the lines of this one ("" = all)
  const inView = (q) => !vf || q.source === vf;
  const [found, setFound] = useState({});
  const [again, setAgain] = useState(0); // v4: asks again once the video's pauses are found
  const key = JSON.stringify([vids.map((v) => [v.id, v.offset]), quotes.map((q) => [q.id, q.kind, q.text, q.refined, q.off, q.start, q.end, q.parts]), max, look.wholeSentences, look.tighten, look.silenceDb, look.silenceMin, look.silencePad, again]);
  useEffect(() => {
    if (!quotes.some((q) => q.text) || !hasTranscript) return setFound({});
    const t = setTimeout(() => {
      api
        .post(`/api/signals1/${projectId}/match-quotes`, { quotes, max })
        .then((r) => {
          setFound({ ...Object.fromEntries(r.quotes.map((q, k) => [quotes[k]?.id, q])), seconds: r.seconds, scanning: r.scanning, tightened: r.tightened });
          if (r.scanning) setTimeout(() => setAgain((n) => n + 1), 6000);
          // the times the shown lines use, so the scenes can count them and avoid them
          const used = r.quotes.filter((q) => q.use);
          onPlaced?.({ seconds: r.seconds || 0, ranges: used.flatMap((q) => (q.parts?.length >= 2 ? q.parts : [{ start: q.start, end: q.end }]).map((x) => ({ ...x, kind: q.kind }))) });
        })
        .catch((e) => setError(e.message));
    }, 500);
    return () => clearTimeout(t);
  }, [key, hasTranscript]);
  const setQuotes = (f) => setShort((s) => ({ ...s, quotes: f(s.quotes || []) }));
  const add = (kind) => setQuotes((list) => [...list, { id: Math.random().toString(36).slice(2, 10), kind, text: "", off: false, ...(vf ? { source: vf } : {}) }]);
  const showAll = (on) => setQuotes((list) => list.map((q) => (inView(q) ? { ...q, off: !on } : q)));
  const change = (id, part) => setQuotes((list) => list.map((q) => (q.id === id ? { ...q, ...part } : q)));
  const remove = (id) => setQuotes((list) => list.filter((q) => q.id !== id));
  const flag = (k) => ({ ...(look.flags?.[k] || {}) });
  const setFlag = (k, part) => setShort((s) => ({ ...s, look: { ...s.look, flags: { ...(s.look.flags || {}), [k]: { ...(s.look.flags?.[k] || {}), ...part } } } }));
  const status = (q, m) =>
    !q.text && !m?.edited ? ["wait", "type the line"]
    : !m ? ["wait", "finding…"]
    : m.start === null ? ["miss", q.refined ? "refined text not found: only delete words, or Undo edit" : "not found in the subtitles"]
    : q.off ? ["off", "not shown"]
    : m.use ? ["use", "in the video"]
    : (m.len ?? plen(m)) > max ? ["skip", `too long: ${(m.len ?? plen(m)).toFixed(1)} s, the limit is ${max} s`]
    : m.use && plen(m) > (look.sceneMax || 12) + 0.05 ? ["use", `in the video · longer than ${look.sceneMax || 12} s: shorten it?`]
    : ["skip", `no room: ${max} s used by the lines above`];
  const shown = quotes.filter((q) => found[q.id]?.use).length;
  return (
    <section className="card qlines">
      <div className="shhead">
        <h3><Icon name="sparkle" /> Lines first: Bold, Fresh, Insightful</h3>
        <label className="qmax">
          Up to{" "}
          <select value={max} onChange={(e) => setShort((s) => ({ ...s, look: { ...s.look, quoteMax: Number(e.target.value) } }))}>
            {[5, 10, 15, 20, 25, 30, 45, 60, 90, 120].map((n) => <option key={n} value={n}>{n} seconds</option>)}
          </select>
        </label>
      </div>
      <p className="hint">
        Add the lines as they are said. The app finds each one in the subtitles (its time comes from there). Tick <b>Show</b> for the ones you want in the video. They play first, Bold → Fresh → Insightful, up to {max} s, then the key-point scenes.
      </p>
      {!hasTranscript && <p className="hint warn">Add the transcript first (step 1): the lines are found in it.</p>}
      {found.scanning && <p className="hint">Finding pauses…</p>}
      <div className="qlogo">
        <span className="setlab"><b>Corner logo</b> <span className="muted">top right while the lines play (the flags go top left). PNG, GIF (animates) or SVG.</span></span>
        <span className="row tightrow">
          <ImagePick label="logo" value={look.linesLogo} onPick={upload} onClear={(a) => setShort((s) => ({ ...s, look: { ...s.look, linesLogo: a } }))} assetUrl={assetUrl} />
          {look.linesLogo && (
            <select value={look.linesLogoSize || "m"} onChange={(e) => setShort((s) => ({ ...s, look: { ...s.look, linesLogoSize: e.target.value } }))} title="Logo size">
              <option value="s">Small</option>
              <option value="m">Medium</option>
              <option value="l">Large</option>
            </select>
          )}
        </span>
      </div>
      <div className="qcheck">
        <button className="ghost sm" onClick={check} disabled={!!busy || !hasTranscript || (!quotes.some((q) => q.text) && !short.segments.length)} title="Listen to the voices, name who speaks and find where they sit, for every line and scene">
          <Icon name="mic" /> {busy === "check" ? "Checking speakers…" : short.speakerCheck ? "Check speakers again" : "Check speakers"}
        </button>
        <span className="muted">Shows who speaks (name, role) and how the camera will frame them, before you render. Takes about a minute.</span>
      </div>
      {busy === "check" && job && <JobStatus job={job} />}
      {vids.length > 1 && (
        <div className="row wrap qvids">
          <select value={vf} onChange={(e) => setVf(e.target.value)} title="Show the Signals of one video">
            <option value="">All {vids.length} videos ({quotes.length} lines)</option>
            {vids.map((v, i) => <option key={v.id} value={v.id}>V{i + 1} · {shortTitle(v.title, 60)} ({quotes.filter((q) => q.source === v.id).length})</option>)}
          </select>
          <button className="ghost sm" onClick={() => showAll(true)} title="Tick Show on every line listed">Show all{vf ? " of this video" : ""}</button>
          <button className="ghost sm" onClick={() => showAll(false)} title="Untick Show on every line listed">Hide all{vf ? " of this video" : ""}</button>
          <span className="muted">Each Signal is found only in its own video. Lines from every video play together, Bold → Fresh → Insightful.</span>
        </div>
      )}
      {quotes.some((q) => q.text) && (
        <p className="qsum">
          <b>{shown}</b> line{shown === 1 ? "" : "s"} in the video · <b>{found.seconds ?? 0} s</b> of {max} s
        </p>
      )}
      {KINDS.map(([k, name, color, text]) => {
        const f = flag(k);
        const rows = quotes.filter((q) => q.kind === k && inView(q));
        return (
          <div key={k} className="qgroup">
            <div className="qghead">
              <span className="qflag" style={{ background: f.color || color, color: f.ink || "#FFFFFF" }}>{(f.text || text).toUpperCase()}</span>
              <span className="muted">{rows.length} line{rows.length === 1 ? "" : "s"}</span>
              <span className="qflagset">
                <input value={f.text ?? text} maxLength={24} onChange={(e) => setFlag(k, { text: e.target.value })} title="The words on the flag" />
                <label title="Flag colour"><input type="color" value={f.color || color} onChange={(e) => setFlag(k, { color: e.target.value })} /> Flag</label>
                <label title="Text colour"><input type="color" value={f.ink || "#FFFFFF"} onChange={(e) => setFlag(k, { ink: e.target.value })} /> Text</label>
              </span>
            </div>
            {rows.map((q) => {
              const m = found[q.id];
              const [st, label] = status(q, m);
              return (
                <div key={q.id} className={`qrow q${st}`}>
                  <label className="qshow" title="Show this line in the video">
                    <input type="checkbox" checked={!q.off} onChange={(e) => change(q.id, { off: !e.target.checked })} /> Show
                  </label>
                  <input className="qinput" value={q.text} autoFocus={!q.text} onChange={(e) => change(q.id, { text: e.target.value, refined: "", start: null, end: null })} placeholder={`Type or paste a ${name} line, as it is said`} />
                  <button className="iconbtn danger" onClick={() => remove(q.id)} title="Delete this line"><Icon name="trash" /></button>
                  <div className="qmeta">
                    <VideoTag id={q.source} t={m?.start} />
                    {m && m.start !== null && (
                      <button className="ghost xs" onClick={() => playClip({ start: m.start, end: m.end, parts: q.parts })} title="Play it in the player">
                        <Icon name="play" /> {plen({ ...m, parts: q.parts }).toFixed(1)} s
                      </button>
                    )}
                    {m && m.start !== null && found.tightened && m.len < plen({ ...m, parts: q.parts }) - 0.05 && (
                      <span className="qtight" title="Length after removing pauses">→ {m.len.toFixed(1)} s</span>
                    )}
                    <span className="qstate">{label}</span>
                  </div>
                  {m?.finish?.unsure && <p className="qfinish warn">⚠ Check the ending: {m.finish.unsure}</p>}
                  {m && m.start !== null && (
                    <div className="qwho">
                      <FramePreview c={short.speakerCheck?.items?.[q.id]} at={m} frameUrl={frameUrl} aspect={look.aspect} focus={q.focus} onFocus={(f) => change(q.id, { focus: f || undefined })} />
                      <input className="qspeaker" value={q.speaker || ""} onChange={(e) => change(q.id, { speaker: e.target.value })} placeholder="Who speaks: Name, role, company (Check speakers fills it)" />
                    </div>
                  )}
                  {m && m.start !== null && q.parts?.length >= 2 && (
                    <PartsEditor x={{ ...m, parts: q.parts }} max={duration} now={now} play={() => playClip({ parts: q.parts, start: m.start, end: m.end })} onChange={(part) => change(q.id, part.parts.length ? { parts: part.parts, refined: "", start: null, end: null } : { parts: [], refined: "", start: part.start, end: part.end })} />
                  )}
                  {m && m.start !== null && !(q.parts?.length >= 2) && (
                    <div className="qtimes">
                      <TimeBox label="Start" value={m.start} max={duration} now={now} onChange={(t) => change(q.id, { refined: "", start: t, end: Math.max(t + 0.5, m.end) })} />
                      <TimeBox label="End" value={m.end} max={duration} now={now} onChange={(t) => change(q.id, { refined: "", start: m.start, end: Math.max(m.start + 0.5, t) })} />
                      <span className="muted">{(m.end - m.start).toFixed(1)} s</span>
                      <PartsEditor x={m} max={duration} now={now} onlySplit onChange={(part) => change(q.id, { parts: part.parts, refined: "", start: null, end: null })} />
                    </div>
                  )}
                  {(m?.said || q.refined) && (
                    <div className="qsaid">
                      <small>
                        Refined text: what plays. Change the times above, or delete words from the start or end here{m?.edited ? " · edited" : ""}
                      </small>
                      <textarea rows={3} value={q.refined || m?.said || ""} readOnly={q.parts?.length >= 2} title={q.parts?.length >= 2 ? "Cut into parts: change the parts' times above" : ""} onChange={(e) => change(q.id, { refined: e.target.value, start: null, end: null, parts: [] })} />
                      {m?.edited && (
                        <button className="ghost xs" onClick={() => change(q.id, { refined: "", start: null, end: null, parts: [] })} title="Back to the whole line as found: times and refined text">
                          <Icon name="undo" /> Undo edit
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            <button className="ghost sm qadd" onClick={() => add(k)}>
              <Icon name="plus" size={14} /> Add {name} line
            </button>
          </div>
        );
      })}
    </section>
  );
}

const MOODS = { upbeat: "Upbeat (light beat)", news: "Newsroom pulse", corporate: "Corporate (soft piano)", calm: "Calm (no drums)" };
const LOGO_ANIMS = [["auto", "Style's own"], ["wipe", "Line wipe"], ["pop", "Pop"], ["slide", "Slide in"], ["rise", "Rise"], ["fade", "Fade"]];
function Graphics({ id, p, canMake, short, setShort, look, setLook, upload, assetUrl, flush, busy, job, fillAI }) {
  const [styles, setStyles] = useState([]);
  const [library, setLibrary] = useState([]);
  useEffect(() => {
    api.get("/api/signals1-music").then(setLibrary).catch(() => {});
  }, []);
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
      const r = await api.post(`/api/signals1/${id}/style-preview`, { look });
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
          <button className="ghost sm" onClick={preview} disabled={pv.state === "busy" || !canMake} title={canMake ? "A short clip of the opener, the first scene or line, and the closer" : "Add a clip, or show a line that is found in the subtitles, first"}>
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
        {on("opener") && <ShowPick k="openerShow" look={look} setLook={setLook} short={short} />}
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
        {on("closer") && <ShowPick k="closerShow" look={look} setLook={setLook} short={short} />}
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
              <select value={look.musicMood === "lib" ? `lib:${look.musicLib}` : look.musicMood || "auto"} onChange={(e) => { const v = e.target.value; setShort({ ...short, look: { ...look, musicMood: v.startsWith("lib:") ? "lib" : v, ...(v.startsWith("lib:") ? { musicLib: v.slice(4) } : {}) } }); }}>
                {library.length > 0 && (
                  <optgroup label="Music library">
                    {library.map((f) => <option key={f} value={`lib:${f}`}>{trackName(f)}</option>)}
                  </optgroup>
                )}
                <optgroup label="Made by the app">
                  <option value="auto">Style's own ({MOODS[st?.music] || "Newsroom pulse"})</option>
                  {Object.entries(MOODS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </optgroup>
                <option value="file">My own music file</option>
              </select>
              {look.musicMood === "lib" && look.musicLib && <audio src={`/music-library/${encodeURIComponent(look.musicLib)}`} controls preload="none" />}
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
            <label className="check tight"><input type="checkbox" checked={look.beatSync !== false} onChange={(e) => setLook("beatSync", e.target.checked)} /> Start the music so its beats fall on the cuts</label>
            <label className="check tight"><input type="checkbox" checked={look.cutOnBeat === true} onChange={(e) => setLook("cutOnBeat", e.target.checked)} /> Every cut on a beat (each part runs up to one beat longer)</label>
            <div className="row tightrow">
              <span className="hint">Flair</span>
              <label className="check tight"><input type="checkbox" checked={look.punchLines === true} onChange={(e) => setLook("punchLines", e.target.checked)} /> Punch lines in big type</label>
              <label className="check tight"><input type="checkbox" checked={look.coldOpen === true} onChange={(e) => setLook("coldOpen", e.target.checked)} /> Cold open</label>
              <label className="check tight"><input type="checkbox" checked={look.pushIn === true} onChange={(e) => setLook("pushIn", e.target.checked)} /> Slow push-in</label>
              <label className="check tight"><input type="checkbox" checked={look.sfx === true} onChange={(e) => setLook("sfx", e.target.checked)} /> Sound effects</label>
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
        <input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" hidden onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ""; const a = await onPick(f); if (a) onClear(a); }} />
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

// v4: the event data (an agenda export): which session this video is, its people with their
// photos, and a button to use them for the names, name straps, Speakers card and event name.
const hm = (t) => String(t || "").slice(0, 5);
// The project's videos: one, or several one after another on the timeline (each with where it
// starts on it). Add sessions from the forum or video files, reorder, rename, remove.
function VideosCard({ p, id, setP, busy, job, run, setError }) {
  const list = p.sources || [];
  const [names, setNames] = useState({});
  const [adding, setAdding] = useState(false);
  const order = (i, d) => {
    const ids = list.map((v) => v.id);
    [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
    return run("sources", () => api.put(`/api/signals1/${id}/sources/order`, { ids }));
  };
  const remove = (v) => {
    if (!confirm(`Remove “${v.title}” from this project? Its clips and Signals lines are removed, and the clips of the videos after it move up. The video file itself is kept.`)) return;
    return run("sources", () => api.del(`/api/signals1/${id}/sources/${v.id}`));
  };
  const addFile = (m) => {
    if (!m) return;
    setAdding(false);
    return run("sources", () => api.post(`/api/signals1/${id}/sources`, { add: [{ path: m.path, name: m.name }] }));
  };
  const rename = async (v) => {
    const title = (names[v.id] ?? v.title).trim();
    if (!title || title === v.title) return;
    setP(await api.patch(`/api/signals1/${id}/sources/${v.id}`, { title }).catch((e) => (setError(e.message), p)));
  };
  const ev = p.gftn?.eventId;
  return (
    <section className="card chstep vidcard">
      <div className="chstephead">
        <h3><span className="snum"><Icon name="film" size={14} /></span> Videos</h3>
        <span className="hint">
          {list.length > 1
            ? `${list.length} videos one after another (${fmt(p.duration)}), each kept as its own file: every clip is cut from its own video when the Short is made. Their Signals are listed together in Moments.`
            : "Add more sessions or videos to make one Short from several of them."}
        </span>
      </div>
      <ol className="vidlist">
        {list.map((v, i) => (
          <li key={v.id} className={v.exists ? "" : "missing"}>
            <span className="snum">{i + 1}</span>
            {v.gftn?.thumbnail ? <img className="vidthumb" src={v.gftn.thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="vidthumb empty"><Icon name="film" /></span>}
            <div className="vidbody">
              <input className="vidname" value={names[v.id] ?? v.title} onChange={(e) => setNames((n) => ({ ...n, [v.id]: e.target.value }))} onBlur={() => rename(v)} onKeyDown={(e) => e.key === "Enter" && e.target.blur()} disabled={!!busy} />
              <span className="muted">
                {list.length > 1 && <>starts at {mmss(v.offset)} · </>}
                {fmt(v.duration)} · {v.lines ? `${v.lines} subtitle lines` : "no subtitles"}
                {v.gftn?.signals ? ` · ${v.gftn.signals} Signals` : ""}
                {v.session ? ` · ${v.session.people} people` : ""}
              </span>
              {!v.exists && <span className="hint warn">The video file is missing ({v.path}).</span>}
            </div>
            <span className="row tightrow">
              <button className="iconbtn" onClick={() => order(i, -1)} disabled={!!busy || i === 0} title="Move up"><Icon name="up" /></button>
              <button className="iconbtn" onClick={() => order(i, 1)} disabled={!!busy || i === list.length - 1} title="Move down"><Icon name="down" /></button>
              <button className="iconbtn danger" onClick={() => remove(v)} disabled={!!busy || list.length < 2} title={list.length < 2 ? "The project's only video" : "Remove this video from the project"}><Icon name="trash" /></button>
            </span>
          </li>
        ))}
      </ol>
      <div className="row wrap">
        {ev && (
          <a className={`btn ghost sm${busy ? " disabled" : ""}`} href={`/forums/${ev}/add/${id}`} onClick={(e) => busy && e.preventDefault()}>
            <Icon name="plus" size={14} /> Add sessions from {p.gftn.eventTitle || "the forum"}
          </a>
        )}
        <button className="ghost sm" onClick={() => setAdding((x) => !x)} disabled={!!busy}>
          <Icon name="folder" /> {adding ? "Cancel" : "Add a video file"}
        </button>
      </div>
      {adding && <MovieSource movie={null} setMovie={addFile} meta={{ title: "x" }} setMeta={() => {}} setError={setError} heading="Another video" what="video" />}
      {busy === "sources" && job && <JobStatus job={job} />}
      {list.length > 1 && <p className="hint">Removing or reordering videos moves the clips with their video. The Graphic video plans its scenes on the timeline: plan them again after such a change.</p>}
    </section>
  );
}

function EventCard({ p, id, setP, busy, job, runJob, setError }) {
  const [events, setEvents] = useState(null);
  const [eid, setEid] = useState(p.agenda?.event?.id || "");
  const [sessions, setSessions] = useState([]);
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(false);
  const refresh = () =>
    api.get("/api/signals1-events").then((l) => {
      setEvents(l);
      setEid((cur) => (cur && l.some((e) => e.id === cur) ? cur : l[0]?.id || ""));
    }).catch(() => setEvents([]));
  useEffect(() => { refresh(); }, []);
  useEffect(() => { if (eid) api.get(`/api/signals1-events/${eid}/sessions`).then(setSessions).catch(() => setSessions([])); else setSessions([]); }, [eid]);

  async function loadFile(f) {
    setLoading(true);
    try {
      const text = await f.text();
      let data;
      try {
        data = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
      } catch {
        throw new Error("That file isn't JSON. Use the agenda export (sessions with speakers).");
      }
      const r = await api.post("/api/signals1-events", { data });
      await refresh();
      setEid(r.id);
      if (!p.agenda) setP(await api.post(`/api/signals1/${id}/agenda/match`, {}).catch(() => p));
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }
  const pick = async (sid) => setP(await api.put(`/api/signals1/${id}/agenda`, sid ? { eventId: eid, sessionId: sid } : {}).catch((e) => (setError(e.message), p)));
  const ag = p.agenda;
  const shown = useMemo(() => {
    const w = q.trim().toLowerCase();
    const l = w ? sessions.filter((s) => `${s.title} ${s.stage}`.toLowerCase().includes(w)) : sessions;
    return [...l].sort((a, b) => `${a.date}${a.start}`.localeCompare(`${b.date}${b.start}`));
  }, [sessions, q]);
  const filePick = (label) => (
    <label className={`btn ghost sm${loading || busy ? " disabled" : ""}`}>
      <Icon name="folder" /> {loading ? "Loading…" : label}
      <input type="file" accept=".json,.txt,application/json,text/plain" hidden disabled={loading || !!busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) loadFile(f); }} />
    </label>
  );

  const multi = (p.sources || []).length > 1;
  return (
    <section className="card chstep evcard">
      <div className="chstephead">
        <h3><span className="snum">★</span> Event</h3>
        <span className="hint">
          {ag ? <>{ag.event.title}{multi && ag.sessions?.length ? ` · the people of ${ag.sessions.length} sessions together` : ""}</> : multi ? "None of the videos has its session in the event data." : "Load the event file to get speaker names and photos."}
        </span>
      </div>
      {multi ? (
        ag && (
          <>
            <div className="evpeople">
              {ag.session.people.map((x) => (
                <div key={x.name} className="evperson">
                  {x.image ? <img src={x.image} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="evnoimg"><Icon name="mic" /></span>}
                  <div>
                    <b>{x.name}{x.role === "moderator" && <span className="evrole">Moderator</span>}</b>
                    <span>{x.title}</span>
                    <span className="muted">{x.org}</span>
                  </div>
                </div>
              ))}
            </div>
            <div className="row wrap">
              <button className="primary sm" disabled={!!busy} onClick={() => runJob("event", `/api/signals1/${id}/agenda/apply`, {})}>
                <Icon name="wand" /> {busy === "event" ? "Applying…" : "Use these names and photos"}
              </button>
            </div>
            {busy === "event" && job && <JobStatus job={job} />}
          </>
        )
      ) : events === null ? null : !events.length ? (
        <div className="row wrap">{filePick("Load event data (.json)…")}</div>
      ) : (
        <>
          <div className="row wrap">
            {events.length > 1 && (
              <select value={eid} onChange={(e) => setEid(e.target.value)} disabled={!!busy}>
                {events.map((e) => <option key={e.id} value={e.id}>{e.title} ({e.sessions} sessions)</option>)}
              </select>
            )}
            <input className="evq" placeholder="Find a session…" value={q} onChange={(e) => setQ(e.target.value)} disabled={!!busy} />
            <select className="evsel" value={ag?.event?.id === eid ? ag.session.id : ""} onChange={(e) => pick(e.target.value)} disabled={!!busy}>
              <option value="">{ag ? "— None" : "— Pick the session"}</option>
              {shown.map((s) => <option key={s.id} value={s.id}>{s.date.slice(5)} {hm(s.start)} · {s.stage} · {s.title}</option>)}
            </select>
            {filePick("Load again…")}
          </div>
          {ag && (
            <>
              <p className="evsess">
                <b>{ag.session.title}</b>
                <span className="muted"> · {ag.session.date} {hm(ag.session.start)}–{hm(ag.session.end)} · {ag.session.stage}{ag.session.hall ? `, ${ag.session.hall}` : ""}</span>
              </p>
              <div className="evpeople">
                {ag.session.people.map((x) => (
                  <div key={x.name} className="evperson">
                    {x.image ? <img src={x.image} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="evnoimg"><Icon name="mic" /></span>}
                    <div>
                      <b>{x.name}{x.role === "moderator" && <span className="evrole">Moderator</span>}</b>
                      <span>{x.title}</span>
                      <span className="muted">{x.org}</span>
                    </div>
                  </div>
                ))}
              </div>
              <div className="row wrap">
                <button className="primary sm" disabled={!!busy} onClick={() => runJob("event", `/api/signals1/${id}/agenda/apply`, {})}>
                  <Icon name="wand" /> {busy === "event" ? "Applying…" : "Use these names and photos"}
                </button>
              </div>
              {busy === "event" && job && <JobStatus job={job} />}
            </>
          )}
        </>
      )}
    </section>
  );
}

