import { ask, choose, askText } from "./dialog.jsx";
import { Fragment, createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, fmt, waitForJob } from "./api.js";
import Icon from "./Icon.jsx";
import { useOpenId } from "./route.js";
import { AiChip, JobStatus, MovieSource } from "./App.jsx";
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
    if (!(await ask(`Delete the Shorts project “${p.title}” and its rendered Shorts? The source video is kept.`, { ok: "Delete", danger: true }))) return;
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
  const [styleSec, setStyleSec] = useState("graphics"); // the Style step's section: graphics / cards / look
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
    if (short.segments.length && !(await ask("Replace the current clips and card text with the AI's picks? Logos and pictures you added are kept.", { ok: "Replace" }))) return;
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
    if (!job?.id || !(await ask("Stop making this Short? Nothing is saved; your clips stay as they are.", { ok: "Stop", danger: true }))) return;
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
    if (!(await ask(`Delete the project “${p.title}”${n ? ` and its ${n} finished Short${n === 1 ? "" : "s"}` : ""}? This can't be undone. The source video is kept.`, { ok: "Delete", danger: true }))) return;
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
    if (!(await ask("Delete this Short?", { ok: "Delete", danger: true }))) return;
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
    if (tab === "preview") videoRef.current?.pause();
  }, [tab]);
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
    ["source", "Source", p.transcript ? "video & transcript" : "add the transcript"],
    ["moments", "Moments", `${linesInfo.ranges?.length ? `${linesInfo.ranges.length} line${linesInfo.ranges.length === 1 ? "" : "s"} · ` : ""}${short.segments.length} clip${short.segments.length === 1 ? "" : "s"}`],
    ["style", "Style", `${look.aspect || "9:16"} · captions ${look.captions ? "on" : "off"}`],
    ["preview", "Preview", "watch it before making"],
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
      <div className="flowbar">
        <nav className="stepper" role="tablist" aria-label="Steps">
          {tabs.filter(([v]) => v !== "graphic").map(([v, l, sub], i, list) => {
            const at = list.findIndex(([x]) => x === curTab);
            const done = v === "source" ? !!p.transcript : v === "moments" ? canMake : v === "make" ? !!p.renders?.length : at > i;
            return (
              <button key={v} role="tab" aria-selected={curTab === v} className={`stp${curTab === v ? " on" : ""}${done ? " done" : ""}`} onClick={() => setTab(v)}>
                <span className="stpn">{done && curTab !== v ? <Icon name="check" size={13} /> : i + 1}</span>
                <span className="stpl"><b>{l}</b><small>{sub}</small></span>
              </button>
            );
          })}
        </nav>
        <button className={`steptool${curTab === "graphic" ? " on" : ""}`} onClick={() => setTab("graphic")} title="Turn the talk into animated scenes (a separate video)">
          <Icon name="sparkle" size={15} /> Graphic video
        </button>
      </div>
      {!p.videoOk && <p className="hint warn">The video file has moved or been deleted ({p.videoPath}). Add it again to keep editing.</p>}

      <div className="s4pane" hidden={curTab !== "source"}>
      <VideosCard p={p} id={id} setP={setP} busy={busy} job={job} run={runReq} setError={setError} />

      <section className="card chstep">
        <div className="chstephead">
          <h3><span className="snum"><Icon name="script" size={14} /></span> Transcript</h3>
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
      <EventCard p={p} id={id} setP={setP} busy={busy} job={job} runJob={runJob} setError={setError} />
      {p.transcript && (
        <div className="s4next">
          <NextStep step="Moments" what="pick the moments" onClick={() => setTab("moments")} />
        </div>
      )}
      </div>


      <div className="s4pane" hidden={curTab !== "preview"}>
        {curTab === "preview" && <PreviewStudio id={id} p={p} short={short} setShort={setShort} look={look} setLook={setLook} linesInfo={linesInfo} cues={cues} frameUrl={frameUrl} goTab={(t, sec) => { setTab(t); if (sec) setStyleSec(sec); }} make={render} canMake={canMake} busy={busy} />}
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
          <section className="card s4pick">
            <div className="pickhead">
              <h2><Icon name="sparkle" size={18} /> {short.segments.length ? "Pick again with AI" : "Pick the moments with AI"}</h2>
              <p className="hint">Three steps: what to pick from, what kind of Short, then how long. You can also add clips by hand below.</p>
            </div>
            <div className="pickstep">
              <span className="pickn">1</span>
              <div className="pickstepbody">
                <h4>Pick from <em>optional</em></h4>
                <p className="hint">The whole video, or only the topics you tick. List the topics to see what the talk covers.</p>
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
              </div>
            </div>
            <div className="pickstep">
              <span className="pickn">2</span>
              <div className="pickstepbody">
                <h4>Kind of Short</h4>
              <div className="pickkinds" role="radiogroup" aria-label="Kind of Short">
                {[
                  ["insights", "Bold insights", "The strongest stand-alone statements, best first"],
                  ["summary", "Summary", "The key points in order, as a highlight reel"],
                ].map(([v, l, sub]) => (
                  <button key={v} role="radio" aria-checked={(mode === "summary") === (v === "summary")} className={(mode === "summary") === (v === "summary") ? "on" : ""} onClick={() => setMode(v)} disabled={!!busy}>
                    <b>{l}</b>
                    <small>{sub}</small>
                  </button>
                ))}
              </div>
              </div>
            </div>
            <div className="pickstep">
              <span className="pickn">3</span>
              <div className="pickstepbody">
                <h4>Length and focus</h4>
              <div className="pickfields">
                <label className="field">
                  <span>Length</span>
                  <select value={seconds} onChange={(e) => setSeconds(Number(e.target.value))} disabled={!!busy}>
                    {(mode === "summary" ? [...LENGTHS, 120, 180] : LENGTHS).map((n) => <option key={n} value={n}>About {n >= 120 ? `${n / 60} min` : `${n} s`}</option>)}
                  </select>
                </label>
                <label className="field" title="The AI picks shorter moments, and cuts longer ones at a sentence">
                  <span>Longest scene</span>
                  <select value={look.sceneMax || 12} onChange={(e) => setLook("sceneMax", Number(e.target.value))} disabled={!!busy}>
                    {[6, 8, 10, 12, 15, 20, 25].map((n) => <option key={n} value={n}>Up to {n} s</option>)}
                  </select>
                </label>
                <label className="field grow">
                  <span>Focus <em>optional</em></span>
                  <input value={focus} onChange={(e) => setFocus(e.target.value)} disabled={!!busy} placeholder="e.g. the Mulai pitch, the fraud numbers" />
                </label>
              </div>
              <label className="check pickcuts" title="It joins 2-3 parts of the same answer. Off: each scene is one unbroken piece.">
                <input type="checkbox" checked={!!look.pickCuts} onChange={(e) => setLook("pickCuts", e.target.checked)} disabled={!!busy} /> Let the AI cut filler inside a scene
              </label>
              </div>
            </div>
              <div className="pickgo">
                <AiChip cfg={cfg} engines={engines} ollama={ollama} />
                <button className="primary" onClick={draft} disabled={!!busy || !p.transcript}>
                  <Icon name="sparkle" /> {busy === "draft" ? "Finding moments…" : short.segments.length ? "Pick again" : mode === "summary" ? (topicIds.length ? "Summarize the topic" + (topicIds.length > 1 ? "s" : "") : "Summarize the video") : "Find bold insights"}
                </button>
              </div>
            {linesInfo.seconds > 0 && (
              <p className="hint">
                The length includes your lines first ({linesInfo.seconds.toFixed(1)} s): Pick fills about {Math.max(10, Math.round(seconds - linesInfo.seconds))} s with scenes, and never reuses a moment a line already plays.
              </p>
            )}
            {(busy === "draft" || busy === "check") && job && <JobStatus job={job} />}
          </section>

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
            <NextStep step="Style" what="graphics, captions and sound" onClick={() => setTab("style")} />
          </div>
          </div>

          <div className="s4group" hidden={curTab !== "style"}>
          <nav className="stylenav" role="tablist" aria-label="Style sections">
            {[
              ["graphics", "sparkle", "Graphics", "the look: opener, straps, ticker"],
              ["captions", "script", "Captions", look.captions ? "on · size, font, colour" : "off"],
              ["cards", "image", "Cards", "before and after the clips"],
              ["look", "sliders", "Framing & sound", "camera, captions, voice, loudness"],
            ].map(([v, ic, l, sub]) => (
              <button key={v} role="tab" aria-selected={styleSec === v} className={styleSec === v ? "on" : ""} onClick={() => setStyleSec(v)}>
                <Icon name={ic} size={16} />
                <span><b>{l}</b><small>{sub}</small></span>
              </button>
            ))}
          </nav>
          <div className="stylesec" hidden={styleSec !== "captions"}>
            <CaptionSettings look={look} setLook={setLook} bg={frameUrl(short.segments[0]?.start ?? (p.duration || 0) / 3)} />
          </div>
          <div className="stylesec" hidden={styleSec !== "cards"}>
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

          </div>
          <div className="stylesec" hidden={styleSec !== "graphics"}>
          <Graphics canMake={canMake} setShort={setShort} frameUrl={frameUrl}
            id={id} p={p} short={short} look={look} setLook={setLook} upload={upload} assetUrl={assetUrl} flush={flush}
            busy={busy} job={job}
            fillAI={async () => {
              const filled = ["openerTitle", "label", "tickerText", "endSub"].some((k) => String(look[k] || "").trim()); // v4: dateline and event are yours: never filled
              const replace = filled ? await choose("Replace the graphics text you already have?", [{ label: "Fill the empty fields only", value: "empty" }, { label: "Replace all", value: "all" }], { body: "Or keep what you wrote and let the AI fill only the empty fields." }) : "empty";
              if (replace === null) return;
              const ok = await runJob("graphics", `/api/signals1/${id}/fill-graphics`, { engine: cfg.engine, ollamaModel: cfg.ollamaModel, replace: replace === "all" });
              if (ok) setNotice("The AI filled in the graphics text. Check it, then preview the style.");
            }}
          />

          </div>
          <div className="stylesec" hidden={styleSec !== "look"}>
          <section className="card lookset">
            <h3><Icon name="sliders" /> Framing &amp; sound</h3>
            <p className="hint">Saved as the default for your new projects too.</p>
            <div className="grid3">
              <div className="field framing">
                <label className="lookh">Framing <span className="muted">how the speaker fills the frame</span></label>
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
          </div>
          <div className="s4next">
            <NextStep step="Preview" what="watch it before making" onClick={() => setTab("preview")} />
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
        <span className="hint">{topics.length ? `${topics.length} topics found. Nothing ticked = the whole video.` : "No topics listed yet: the whole video is used."}</span>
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
    <section className="card clipsec">
      <div className="cliphead">
        <div>
          <h2><Icon name="film" size={18} /> Clips from the video</h2>
          <p className="hint">The scenes that play after your lines, in this order. Click a clip to edit its times, captions or voice-over.</p>
        </div>
        <div className="clipacts">
          <button className="iconbtn" onClick={undo} disabled={!history.length || aiBusy} title="Undo last change (⌘Z)" aria-label="Undo"><Icon name="undo" /></button>
          <button className={`iconbtn${finding ? " on" : ""}`} onClick={() => setFinding(!finding)} title="Find & replace words in all captions, narration and speaker names (⌘F)" aria-label="Find and replace"><Icon name="search" /></button>
          <button className="sm" onClick={() => blank(segs.length)} disabled={segs.length >= MAX_SCENES} title={segs.length >= MAX_SCENES ? `Up to ${MAX_SCENES} scenes in a Short` : "A new clip starting at the player's position"}>
            <Icon name="plus" size={14} /> Add clip
          </button>
        </div>
      </div>
      <div className="clipstats">
        <span className="clipstat"><small>Scenes</small><b>{segs.length}<em>/{MAX_SCENES}</em></b></span>
        <span className="clipstat"><small>Clips</small><b>{fmt(total)}</b></span>
        {linesInfo.seconds > 0 && <span className="clipstat"><small>+ Lines</small><b>{linesInfo.seconds.toFixed(1)} s</b></span>}
        <span className="clipstat total"><small>Short</small><b>{fmt(total + linesInfo.seconds)}</b></span>
        {segs.length > 0 && <span className={`clipstat${named < segs.length ? " warn" : ""}`}><small>Speakers named</small><b>{named}<em>/{segs.length}</em></b></span>}
        {voiced > 0 && <span className="clipstat"><small>Voice-overs</small><b>{voiced}</b></span>}
      </div>
      {segs.length > 0 && <div className="toolbar s4ctool">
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
      </div>}
      {finding && <ClipFind segs={segs} cues={cues} setSegs={setSegs} openClip={openClip} onClose={() => setFinding(false)} disabled={aiBusy} />}
      {["speakers", "polish", "moment"].includes(busy) && job && <JobStatus job={job} />}
      {edgeRun && <JobStatus job={edgeRun} />}
      {edgeFix && <EdgeFixDialog fix={edgeFix} segs={segs} playClip={playClip} onApply={applyEdges} onClose={() => setEdgeFix(null)} />}
      {segs.length === 0 && (
        <div className="clipempty">
          <Icon name="film" size={22} />
          <b>No clips yet</b>
          <span>Use <b>Pick the moments with AI</b> above, press <b>Add clip</b> to start one at the player's position, or describe a moment below and the AI finds it.</span>
        </div>
      )}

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
  const [kindTab, setKindTab] = useState(() => (short.quotes || []).find((q) => q.text)?.kind || "bold"); // Bold / Fresh / Insightful shown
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
          const used = r.quotes.map((q, k) => ({ ...q, qid: quotes[k]?.id })).filter((q) => q.use);
          onPlaced?.({ seconds: r.seconds || 0, ranges: used.flatMap((q) => (q.parts?.length >= 2 ? q.parts : [{ start: q.start, end: q.end }]).map((x) => ({ ...x, kind: q.kind, qid: q.qid, split: q.parts?.length >= 2 }))) });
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
  const used = Math.min(100, ((found.seconds || 0) / max) * 100);
  const kindNow = KINDS.some(([k]) => k === kindTab) ? kindTab : KINDS[0][0];
  const setMax = (n) => setShort((s) => ({ ...s, look: { ...s.look, quoteMax: n } }));
  return (
    <section className="card qlines">
      <div className="qhead">
        <div>
          <h2><Icon name="sparkle" size={18} /> Lines first: Bold, Fresh, Insightful</h2>
          <p className="hint">
            Paste lines as they are said: the app finds each one in the subtitles. Shown lines play first (Bold → Fresh → Insightful), then the scenes.
          </p>
        </div>
        <button className="ghost sm" onClick={check} disabled={!!busy || !hasTranscript || (!quotes.some((q) => q.text) && !short.segments.length)} title="Listen to the voices, name who speaks and find where they sit, for every line and scene. Takes about a minute.">
          <Icon name="mic" /> {busy === "check" ? "Checking speakers…" : short.speakerCheck ? "Check speakers again" : "Check speakers"}
        </button>
      </div>
      {!hasTranscript && <p className="hint warn">Add the transcript first (step 1): the lines are found in it.</p>}
      {busy === "check" && job && <JobStatus job={job} />}

      <div className="qmeter">
        <div className="qmeterbar"><span style={{ width: `${used}%` }} /></div>
        <span>
          <b>{shown}</b> line{shown === 1 ? "" : "s"} shown · <b>{found.seconds ?? 0} s</b> of
        </span>
        <select value={max} onChange={(e) => setMax(Number(e.target.value))} title="Most time the lines may take">
          {[5, 10, 15, 20, 25, 30, 45, 60, 90, 120].map((n) => <option key={n} value={n}>{n} s</option>)}
        </select>
        {found.scanning && <span className="muted">Finding pauses…</span>}
      </div>

      <details className="qopts">
        <summary><Icon name="image" size={14} /> Corner logo {look.linesLogo ? <span className="pill ok sm">added</span> : <span className="muted">optional</span>}</summary>
        <p className="hint">Top right while the lines play (the flags go top left). PNG, GIF (animates) or SVG.</p>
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
      </details>

      {vids.length > 1 && (
        <div className="row wrap qvids">
          <select value={vf} onChange={(e) => setVf(e.target.value)} title="Show the Signals of one video">
            <option value="">All {vids.length} videos ({quotes.length} lines)</option>
            {vids.map((v, i) => <option key={v.id} value={v.id}>V{i + 1} · {shortTitle(v.title, 60)} ({quotes.filter((q) => q.source === v.id).length})</option>)}
          </select>
          <button className="ghost sm" onClick={() => showAll(true)}>Show all{vf ? " of this video" : ""}</button>
          <button className="ghost sm" onClick={() => showAll(false)}>Hide all{vf ? " of this video" : ""}</button>
        </div>
      )}

      <div className="qkinds" role="tablist" aria-label="Kind of line">
        {KINDS.map(([k, name, color, text]) => {
          const f = flag(k);
          const rows = quotes.filter((q) => q.kind === k && inView(q));
          const on = rows.filter((q) => found[q.id]?.use).length;
          return (
            <button key={k} role="tab" aria-selected={kindNow === k} className={kindNow === k ? "on" : ""} onClick={() => setKindTab(k)}>
              <span className="qdot" style={{ background: f.color || color }} />
              <b>{name}</b>
              <span className="muted">{on}/{rows.length}</span>
            </button>
          );
        })}
      </div>

      {KINDS.filter(([k]) => k === kindNow).map(([k, name, color, text]) => {
        const f = flag(k);
        const rows = quotes.filter((q) => q.kind === k && inView(q));
        return (
          <div key={k} className="qgroup">
            <div className="qghead">
              <span className="qflag" style={{ background: f.color || color, color: f.ink || "#FFFFFF" }}>{(f.text || text).toUpperCase()}</span>
              <span className="qflagset">
                <input value={f.text ?? text} maxLength={24} onChange={(e) => setFlag(k, { text: e.target.value })} title="The words on the flag" aria-label="Flag words" />
                <label title="Flag colour"><input type="color" value={f.color || color} onChange={(e) => setFlag(k, { color: e.target.value })} /> Flag</label>
                <label title="Text colour"><input type="color" value={f.ink || "#FFFFFF"} onChange={(e) => setFlag(k, { ink: e.target.value })} /> Text</label>
              </span>
              <button className="sm qadd" onClick={() => add(k)}>
                <Icon name="plus" size={14} /> Add {name} line
              </button>
            </div>
            {!rows.length && <p className="qempty">No {name} lines yet. Add one, then paste the words as they are said.</p>}
            {rows.map((q) => {
              const m = found[q.id];
              const [st, label] = status(q, m);
              const placed = m && m.start !== null;
              return (
                <div key={q.id} className={`qcard q${st}`}>
                  <div className="qcardtop">
                    <label className="qshow" title="Show this line in the video">
                      <input type="checkbox" checked={!q.off} onChange={(e) => change(q.id, { off: !e.target.checked })} /> Show
                    </label>
                    <span className={`qbadge q${st}`}>{label}</span>
                    <VideoTag id={q.source} t={m?.start} />
                    {placed && (
                      <button className="ghost xs" onClick={() => playClip({ start: m.start, end: m.end, parts: q.parts })} title="Play it in the player">
                        <Icon name="play" /> {plen({ ...m, parts: q.parts }).toFixed(1)} s
                      </button>
                    )}
                    {placed && found.tightened && m.len < plen({ ...m, parts: q.parts }) - 0.05 && (
                      <span className="qtight" title="Length after removing pauses">→ {m.len.toFixed(1)} s</span>
                    )}
                    <span className="grow" />
                    <button className="iconbtn danger" onClick={() => remove(q.id)} title="Delete this line" aria-label="Delete this line"><Icon name="trash" /></button>
                  </div>
                  <div className="qcardbody">
                    {placed && <FramePreview c={short.speakerCheck?.items?.[q.id]} at={m} frameUrl={frameUrl} aspect={look.aspect} focus={q.focus} onFocus={(f) => change(q.id, { focus: f || undefined })} />}
                    <div className="qcardmain">
                      <textarea className="qinput" rows={2} value={q.text} autoFocus={!q.text} onChange={(e) => change(q.id, { text: e.target.value, refined: "", start: null, end: null })} placeholder={`Type or paste a ${name} line, as it is said`} />
                      {m?.finish?.unsure && <p className="qfinish warn">⚠ Check the ending: {m.finish.unsure}</p>}
                      {placed && <input className="qspeaker" value={q.speaker || ""} onChange={(e) => change(q.id, { speaker: e.target.value })} placeholder="Who speaks: name, role, company (Check speakers fills it)" />}
                      {placed && (
                        <details className="qmore">
                          <summary>Adjust times and words{m?.edited ? " · edited" : ""}</summary>
                          {q.parts?.length >= 2 ? (
                            <PartsEditor x={{ ...m, parts: q.parts }} max={duration} now={now} play={() => playClip({ parts: q.parts, start: m.start, end: m.end })} onChange={(part) => change(q.id, part.parts.length ? { parts: part.parts, refined: "", start: null, end: null } : { parts: [], refined: "", start: part.start, end: part.end })} />
                          ) : (
                            <div className="qtimes">
                              <TimeBox label="Start" value={m.start} max={duration} now={now} onChange={(t) => change(q.id, { refined: "", start: t, end: Math.max(t + 0.5, m.end) })} />
                              <TimeBox label="End" value={m.end} max={duration} now={now} onChange={(t) => change(q.id, { refined: "", start: m.start, end: Math.max(m.start + 0.5, t) })} />
                              <span className="muted">{(m.end - m.start).toFixed(1)} s</span>
                              <PartsEditor x={m} max={duration} now={now} onlySplit onChange={(part) => change(q.id, { parts: part.parts, refined: "", start: null, end: null })} />
                            </div>
                          )}
                          {(m?.said || q.refined) && (
                            <div className="qsaid">
                              <small>What plays: delete words from the start or end to trim it.</small>
                              <textarea rows={3} value={q.refined || m?.said || ""} readOnly={q.parts?.length >= 2} title={q.parts?.length >= 2 ? "Cut into parts: change the parts' times above" : ""} onChange={(e) => change(q.id, { refined: e.target.value, start: null, end: null, parts: [] })} />
                              {m?.edited && (
                                <button className="ghost xs" onClick={() => change(q.id, { refined: "", start: null, end: null, parts: [] })} title="Back to the whole line as found: times and refined text">
                                  <Icon name="undo" /> Undo edit
                                </button>
                              )}
                            </div>
                          )}
                        </details>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        );
      })}
    </section>
  );
}

const MOODS = {
  upbeat: "Upbeat (bright, four-on-the-floor)",
  news: "Newsroom pulse (stabs and a ticking clock)",
  corporate: "Corporate (piano arpeggios)",
  calm: "Calm (warm pad and bells, no drums)",
  cinematic: "Cinematic (dark strings, deep booms)",
  tech: "Tech (fast sequence, pumping)",
  lofi: "Lo-fi (mellow keys, laid back)",
  inspire: "Inspiring (rising piano)",
};
const LOGO_ANIMS = [["auto", "Style's own"], ["wipe", "Line wipe"], ["pop", "Pop"], ["slide", "Slide in"], ["rise", "Rise"], ["fade", "Fade"]];
const KIND_COLOR = { bold: "#F97316", fresh: "#22C55E", insightful: "#0EA5E9" };
const BLOCK_NAME = { opener: "Opener", card: "Card", speakers: "Speakers card", line: "Line", clip: "Clip", closer: "Closer" };

// The inspector's fields for one piece of the Preview: changes apply straight away.
function PvNum({ label, value, onChange, step = 0.5, min = 0, now, unit = "s" }) {
  const v = Number(value) || 0;
  return (
    <label className="pvf">
      <span>{label}</span>
      <span className="pvnum">
        <button type="button" onClick={() => onChange(Math.max(min, +(v - step).toFixed(2)))} aria-label={`${label} earlier`}>−</button>
        <input key={v} type="number" step="0.1" min={min} defaultValue={v.toFixed(1)} onBlur={(e) => Number.isFinite(parseFloat(e.target.value)) && onChange(Math.max(min, parseFloat(e.target.value)))} onKeyDown={(e) => e.key === "Enter" && e.target.blur()} />
        <button type="button" onClick={() => onChange(+(v + step).toFixed(2))} aria-label={`${label} later`}>+</button>
        {now != null && <button type="button" className="pvnow" onClick={() => onChange(+now.toFixed(2))} title="Use the viewer's time">⤓ now</button>}
      </span>
      {unit === "s" && label !== "Length" && <small>{fmt(v)} in the video</small>}
    </label>
  );
}

const cuesIn = (cues, start, end) => cues.filter((c) => (c[0] + c[1]) / 2 >= start && (c[0] + c[1]) / 2 <= end);
// the captions a piece shows: its own edited lines, else the transcript's
function capLinesOf(cues, start, end, captionText) {
  const list = cuesIn(cues, start, end);
  const own = captionText ? captionText.split("\n") : null;
  return list.map((c, k) => ({ start: c[0], end: c[1], text: own ? own[k] ?? "" : c[2].replace(/\s+/g, " ").trim(), said: c[2].replace(/\s+/g, " ").trim() }));
}

function CaptionLines({ cues, start, end, captionText, onChange, onSeekTo }) {
  const lines = capLinesOf(cues, start, end, captionText);
  if (!lines.length) return <p className="pvinote">No transcript lines in this piece, so it has no captions.</p>;
  const put = (k, v) => {
    const next = lines.map((l, i) => (i === k ? v.replace(/\n/g, " ") : l.text));
    onChange(next.every((x, i) => x === lines[i].said) ? "" : next.join("\n"));
  };
  return (
    <div className="pvcaps">
      <div className="pvcapshead">
        <span>Captions <small>{lines.length} line{lines.length === 1 ? "" : "s"}</small></span>
        {captionText && <button type="button" onClick={() => onChange("")}>Back to the transcript</button>}
      </div>
      {lines.map((l, k) => (
        <div key={k} className={`pvcapline${l.text !== l.said ? " edited" : ""}`}>
          <button type="button" className="pvcapt" onClick={() => onSeekTo(l.start)} title="Show this line in the viewer">{fmt(l.start)}</button>
          <textarea rows={Math.min(3, Math.ceil((l.text.length || 1) / 34))} value={l.text} onChange={(e) => put(k, e.target.value)} placeholder="(no caption)" />
        </div>
      ))}
      <small className="pvinote">Fix spelling or names here. The times stay as spoken; an empty box shows no caption.</small>
    </div>
  );
}

function PieceEditor({ b, short, setShort, look, setLook, viewerAt, onSeek, cues, onSeekSrc }) {
  const seg = b.sid ? short.segments.find((x) => x.id === b.sid) : null;
  const q = b.qid ? (short.quotes || []).find((x) => x.id === b.qid) : null;
  const setSeg = (patch) => setShort((s) => ({ ...s, segments: s.segments.map((x) => (x.id === b.sid ? { ...x, ...patch } : x)) }));
  const setQ = (patch) => setShort((s) => ({ ...s, quotes: (s.quotes || []).map((x) => (x.id === b.qid ? { ...x, ...patch } : x)) }));
  const setCard = (patch) => setShort((s) => ({ ...s, [b.list]: s[b.list].map((x, k) => (k === b.idx ? { ...x, ...patch } : x)) }));
  const setSpk = (patch) => setShort((s) => ({ ...s, speakersCard: { ...(s.speakersCard || {}), ...patch } }));
  const text = (label, value, onChange, ph, rows) => (
    <label className="pvf">
      <span>{label}</span>
      {rows ? <textarea rows={rows} value={value || ""} onChange={(e) => onChange(e.target.value)} placeholder={ph} /> : <input value={value || ""} onChange={(e) => onChange(e.target.value)} placeholder={ph} />}
    </label>
  );
  const trims = (start, end, set) =>
    b.split ? (
      <p className="pvinote">This piece is cut into parts: change its parts in Moments.</p>
    ) : (
      <div className="pvtrim">
        <PvNum label="Start" value={start} now={viewerAt} onChange={(t) => (set({ start: Math.min(t, end - 0.5), end }), onSeek())} />
        <PvNum label="End" value={end} now={viewerAt} onChange={(t) => set({ start, end: Math.max(t, start + 0.5) })} />
      </div>
    );
  if (b.type === "clip" && seg)
    return (
      <div className="pvform">
        {trims(seg.start, seg.end, (x) => setSeg({ ...x, captionText: "" }))}
        {text("Speaker", seg.speaker, (v) => setSeg({ speaker: v }), "Name, role, company")}
        {seg.audio === "voice"
          ? text("Voice-over", seg.voiceText, (v) => setSeg({ voiceText: v }), "What the narrator says", 4)
          : b.split
            ? <p className="pvinote">Captions of a clip cut into parts are edited in Moments.</p>
            : <CaptionLines cues={cues} start={seg.start} end={seg.end} captionText={seg.captionText} onChange={(v) => setSeg({ captionText: v })} onSeekTo={onSeekSrc} />}
        <button type="button" className="pvdanger" onClick={() => ask("Remove this clip from the Short?", { ok: "Remove", danger: true }).then((yes) => yes && setShort((s) => ({ ...s, segments: s.segments.filter((x) => x.id !== b.sid) })))}>
          <Icon name="trash" size={14} /> Remove clip
        </button>
      </div>
    );
  if (b.type === "line" && q)
    return (
      <div className="pvform">
        {trims(b.src[0].start, b.src[0].end, (x) => setQ({ refined: "", parts: [], captionText: "", ...x }))}
        {text("Speaker", q.speaker, (v) => setQ({ speaker: v }), "Name, role, company")}
        {b.split
          ? <p className="pvinote">Captions of a line cut into parts are edited in Moments.</p>
          : <CaptionLines cues={cues} start={b.src[0].start} end={b.src[0].end} captionText={q.captionText} onChange={(v) => setQ({ captionText: v })} onSeekTo={onSeekSrc} />}
        <div className="pvleave">
          <button type="button" className="pvdanger" onClick={() => setQ({ off: true })}><Icon name="x" size={14} /> Leave this line out</button>
          <small>It disappears from the Short but stays in your list in Moments, where you can tick it back.</small>
        </div>
      </div>
    );
  if (b.type === "card" && b.list)
    return (
      <div className="pvform">
        {text("Title", b.card.title, (v) => setCard({ title: v }), "Card title")}
        <PvNum label="Length" value={b.card.seconds || 3} min={1} onChange={(v) => setCard({ seconds: Math.max(1, Math.min(10, v)) })} />
      </div>
    );
  if (b.type === "speakers")
    return (
      <div className="pvform">
        {text("Title", short.speakersCard?.title, (v) => setSpk({ title: v }), "Speakers")}
        <PvNum label="Length" value={short.speakersCard?.seconds || 4} min={2} onChange={(v) => setSpk({ seconds: Math.max(2, Math.min(10, v)) })} />
      </div>
    );
  if (b.type === "opener")
    return (
      <div className="pvform">
        {text("Headline", look.openerTitle, (v) => setLook("openerTitle", v), short.title || "The Short's title")}
        {text("Dateline", look.dateline, (v) => setLook("dateline", v), "SINGAPORE · 20 NOV 2026")}
        {text("Event", look.event, (v) => setLook("event", v), "Event name")}
      </div>
    );
  if (b.type === "closer")
    return (
      <div className="pvform">
        {text("Call to action", look.endText, (v) => setLook("endText", v), "Follow for more")}
        {text("Second line", look.endSub, (v) => setLook("endSub", v), "e.g. a website")}
      </div>
    );
  return null;
}

const tc = (x) => {
  const v = Math.max(0, x || 0);
  return `${String(Math.floor(v / 60)).padStart(2, "0")}:${(v % 60).toFixed(1).padStart(4, "0")}`;
};
const SCREEN = { "9:16": "9 / 16", "4:5": "4 / 5", "1:1": "1 / 1", "16:9": "16 / 9" };

// Preview: an edit page like DaVinci Resolve's. The pieces of the Short on the left, a viewer that
// plays them in order (clips and lines from the video, cards as slides, with the flag, name strap
// and captions drawn over), the chosen piece and checks on the right, and a timeline below with a
// track each for video, graphics, captions and music. The finished render draws the real graphics.
// Play / stop the chosen background track here, at the Volume setting
function MusicPlay({ src, volume }) {
  const ref = useRef(null);
  const [on, setOn] = useState(false);
  const [wait, setWait] = useState(false);
  useEffect(() => {
    if (ref.current) ref.current.volume = Math.max(0, Math.min(1, volume));
  }, [volume, src]);
  useEffect(() => () => ref.current?.pause(), []);
  useEffect(() => {
    setOn(false);
    ref.current?.pause();
  }, [src]);
  if (!src) return null;
  const toggle = () => {
    const a = ref.current;
    if (!a) return;
    if (on) return a.pause();
    setWait(true);
    a.play().catch(() => setWait(false));
  };
  return (
    <span className="musicplay">
      <audio ref={ref} src={src} preload="none" loop onPlaying={() => (setOn(true), setWait(false))} onPause={() => setOn(false)} onError={() => (setOn(false), setWait(false))} />
      <button type="button" className={`ghost sm${on ? " on" : ""}`} onClick={toggle} aria-label={on ? "Stop the music" : "Play the music"}>
        <Icon name={on ? "pause" : "play"} size={14} /> {wait ? "Loading…" : on ? "Stop" : "Play"}
      </button>
    </span>
  );
}

// The same "next step" button at the foot of every step
function NextStep({ step, what, onClick }) {
  return (
    <button type="button" className="nextstep" onClick={onClick}>
      <span><small>Next · {step}</small><b>{what[0].toUpperCase() + what.slice(1)}</b></span>
      <Icon name="next" size={18} />
    </button>
  );
}

// A sketch of the style's opener or closer, after signals1-graphics.js (opener(), closer(), bgFor()).
const readableOn = (hex) => (lum(hex || "#000000") > 0.55 ? "#141414" : "#FFFFFF");
function StyleSlide({ which, st, look, title, frame, logo }) {
  const C = st?.colors || { primary: "#F08A3C", secondary: "#FFFFFF", ink: "#111111", text: "#FFFFFF", light: "#F4F4F4" };
  const kind = (which === "opener" ? st?.opener : st?.closer) || "wire";
  const font = st?.font ? `"${st.font}", system-ui` : undefined;
  const sub2 = C.secondary === "#FFFFFF" ? C.primary : C.secondary;
  const own = which === "closer" && /^#[0-9a-f]{6}$/i.test(look.closerBgColor || "") ? look.closerBgColor : "";
  const bg = own
    ? own
    : kind === "news" || kind === "breaking"
      ? `linear-gradient(rgba(0,0,0,0.55), rgba(0,0,0,0.55)), center / cover no-repeat url("${frame}")`
      : kind === "corporate" || kind === "lines" || kind === "data"
        ? `linear-gradient(160deg, ${C.ink}, ${kind === "data" ? C.ink : C.primary})`
        : kind === "documentary"
          ? "#000"
          : kind === "minimal"
            ? st?.id === "editorial" ? C.light : C.ink
            : kind === "kinetic"
              ? C.ink
              : `linear-gradient(160deg, ${C.ink}, #3A3A3A)`;
  const ink = own ? readableOn(own) : kind === "minimal" && st?.id === "editorial" ? C.text : "#FFFFFF";
  const sub = [look.dateline, look.event].filter(Boolean).join(" · ") || "DATELINE · EVENT";
  if (which === "closer") {
    const line = look.endText || "Follow for more";
    return (
      <div className={`stsl closer k-${kind}`} style={{ background: bg, color: ink, fontFamily: font }}>
        {logo && kind === "logo" && <img className="stlogo c" src={logo} alt="" />}
        {(kind === "wire" || kind === "lines") && <i className="strule" style={{ background: C.primary }} />}
        {kind === "lines" && <i className="strule two" style={{ background: C.secondary }} />}
        <b className="stclose">{line}</b>
        {look.endSub && <small className="stclosesub" style={{ color: own && lum(own) > 0.55 ? C.primary : st?.id === "editorial" ? C.primary : sub2 }}>{look.endSub}</small>}
      </div>
    );
  }
  const words = String(title).split(/\s+/).filter(Boolean);
  return (
    <div className={`stsl opener k-${kind}`} style={{ background: bg, color: ink, fontFamily: font }}>
      {kind === "wire" && (
        <>
          {logo && <img className="stlogo" src={logo} alt="" />}
          <small className="stdate" style={{ color: C.primary }}>{sub}</small>
          <i className="strule" style={{ background: C.primary }} />
          <b className="sttitle left">{title}</b>
        </>
      )}
      {(kind === "news" || kind === "breaking") && (
        <>
          <span className="stbars">{[C.primary, C.secondary === "#FFFFFF" ? "#FFFFFF" : C.secondary, C.primary].map((c, k) => <i key={k} style={{ background: c, animationDelay: `${k * 70}ms` }} />)}</span>
          {kind === "breaking" && <span className="stbreak" style={{ background: C.primary }}>{String(st?.label || "").toUpperCase().includes("BREAKING") || !st?.label ? "BREAKING NEWS" : st.label}</span>}
          <b className="sttitle left big">{title}</b>
          <small className="stdate" style={{ color: C.primary }}>{sub}</small>
        </>
      )}
      {(kind === "corporate" || kind === "data") && (
        <>
          {kind === "data" && <span className="stgrid" style={{ "--g": C.secondary }} />}
          <b className="sttitle">{title}</b>
          <i className="strule mid" style={{ background: C.primary }} />
          <i className="strule mid two" style={{ background: C.secondary }} />
          <small className="stsub" style={{ color: readableOn(C.ink) === "#FFFFFF" ? C.secondary : C.primary }}>{sub}</small>
        </>
      )}
      {kind === "kinetic" && (
        <span className="stkin">{words.slice(0, 6).map((w, k) => <b key={k} style={{ color: k % 2 ? C.primary : "#FFFFFF", animationDelay: `${120 + k * 260}ms` }}>{w.toUpperCase()}</b>)}</span>
      )}
      {kind === "documentary" && (
        <>
          <b className="sttitle doc" style={{ color: C.primary }}>{title}</b>
          <small className="stsub spaced" style={{ color: sub2 }}>{sub}</small>
        </>
      )}
      {kind === "minimal" && (
        <>
          <b className="sttitle">{title}</b>
          <i className="strule tiny" style={{ background: C.primary }} />
          <small className="stsub" style={{ color: st?.id === "editorial" ? C.primary : sub2 }}>{sub}</small>
        </>
      )}
      {kind === "none" && <span className="stnone">This style has no opener</span>}
    </div>
  );
}

function PreviewStudio({ id, p, short, setShort, look, setLook, linesInfo, cues, frameUrl, goTab, make, canMake, busy }) {
  const assetUrl = (a) => (!a ? "" : a.startsWith("tpl/") ? `/shorts-tpl/${a.slice(4)}` : `${p.base}${a}`);
  const vids = p.sources || [];
  const vkey = encodeURIComponent(vids.map((v) => v.id).join("."));
  const [styles, setStyles] = useState([]);
  useEffect(() => {
    api.get("/api/shorts-styles").then(setStyles).catch(() => {});
  }, []);
  const st = styles.find((x) => x.id === look.style) || styles[0];
  const sc = st?.colors || { primary: "#F08A3C", ink: "#111111", text: "#FFFFFF" };
  const gparts = look.parts || {};
  const openerOn = typeof gparts.opener === "boolean" ? gparts.opener : st ? st.opener !== "none" : false;
  const closerOn = typeof gparts.closer === "boolean" ? gparts.closer : st ? st.closer !== "none" : false;

  // the pieces in the order they play
  const blocks = [];
  const add = (b) => blocks.push(b);
  if (openerOn) add({ type: "opener", label: "Opener", sec: 3.4, tab: ["style", "graphics"] });
  if (look.introCards !== false) short.intro.forEach((c, k) => add({ type: "card", label: c.title || "Card", sec: c.seconds || 3, card: c, list: "intro", idx: k, at: c.bg?.type === "frame" ? c.bg.at : null, tab: ["style", "cards"] }));
  if (short.speakersCard?.on) add({ type: "speakers", label: short.speakersCard.title || "Speakers", sec: short.speakersCard.seconds || 4, tab: ["style", "cards"] });
  (linesInfo.ranges || []).forEach((r) => {
    const q = (short.quotes || []).find((x) => x.id === r.qid);
    add({ type: "line", kind: r.kind, qid: r.qid, split: r.split, label: `${KIND_NAME[r.kind] || "Line"} line`, src: [{ start: r.start, end: r.end }], at: r.start, speaker: q?.speaker || "", text: q?.refined || q?.text || "", tab: ["moments"] });
  });
  short.segments.forEach((x, i) => add({ type: "clip", sid: x.id, split: x.parts?.length >= 2, label: (x.speaker || "").split(",")[0] || `Clip ${i + 1}`, src: x.parts?.length >= 2 ? x.parts : [{ start: x.start, end: x.end }], at: x.start, speaker: x.speaker, text: captionsOf(cues, x), voice: x.audio === "voice" ? x.voiceText : "", tab: ["moments"] }));
  if (look.outroCards !== false) short.outro.forEach((c, k) => add({ type: "card", label: c.title || "Card", sec: c.seconds || 2.5, card: c, list: "outro", idx: k, at: c.bg?.type === "frame" ? c.bg.at : null, tab: ["style", "cards"] }));
  if (closerOn) add({ type: "closer", label: "Closer", sec: 3, tab: ["style", "graphics"] });
  // pieces to play: one per part of the video, or one per slide
  const pieces = [];
  let T = 0;
  blocks.forEach((b, i) => {
    b.from = T;
    if (b.src) for (const r of b.src) pieces.push({ b: i, from: T, start: r.start, end: r.end }), (T += Math.max(0, r.end - r.start));
    else pieces.push({ b: i, from: T, still: b.sec }), (T += b.sec);
    b.sec = T - b.from;
  });
  const total = T;
  const pieceAt = (t) => {
    let k = 0;
    for (let j = 0; j < pieces.length; j++) if (pieces[j].from <= t + 1e-6) k = j;
    return pieces[k];
  };

  // playback
  const videoRef = useRef(null);
  const [vidIdx, setVidIdx] = useState(0);
  const vidIdxRef = useRef(0);
  vidIdxRef.current = vidIdx;
  const pending = useRef(null);
  const [t, setT] = useState(0);
  const tRef = useRef(0);
  const [playing, setPlaying] = useState(false);
  // where the speaker is in each piece (found ahead of Make, so the viewer can follow them)
  const follows = ["speaker", "split"].includes(look.framing || "speaker");
  const [framing, setFraming] = useState(null);
  const [fjob, setFjob] = useState(null); // { step, progress } while finding, { error } when it failed
  const findFramingNow = async () => {
    setFjob({ step: "Starting…", progress: 0 });
    try {
      const { jobId } = await api.post(`/api/signals1/${id}/find-framing`, {});
      const r = await waitForJob(jobId, (j) => setFjob({ step: j.step, progress: j.progress || 0 }));
      setFraming(r);
      setFjob(null);
    } catch (e) {
      setFjob({ error: e.message });
    }
  };
  useEffect(() => {
    let off = false;
    api.get(`/api/signals1/${id}/framing`).then((r) => {
      if (off) return;
      setFraming(r.framing);
      if (follows && (!r.framing || r.framing.stale)) findFramingNow();
    }).catch(() => {});
    return () => (off = true);
  }, [id]);
  const playingRef = useRef(false);
  const raf = useRef(0);
  const last = useRef(0);
  const piecesRef = useRef(pieces);
  piecesRef.current = pieces;
  const totalRef = useRef(total);
  totalRef.current = total;

  const loadVideo = (gt, play) => {
    const i = Math.max(0, videoIndex(vids, gt));
    const local = Math.max(0, gt - (vids[i]?.offset || 0));
    const v = videoRef.current;
    if (i !== vidIdxRef.current || !v) {
      pending.current = { local, play };
      setVidIdx(i);
      return;
    }
    v.currentTime = local;
    if (play) v.play().catch(() => {});
    else v.pause();
  };
  const seekTo = (x) => {
    const tt = Math.max(0, Math.min(totalRef.current, x));
    tRef.current = tt;
    setT(tt);
    const pc = pieceAt(tt);
    if (!pc) return;
    if (pc.still) videoRef.current?.pause();
    else loadVideo(pc.start + (tt - pc.from), playingRef.current);
  };
  const stop = () => {
    playingRef.current = false;
    setPlaying(false);
    cancelAnimationFrame(raf.current);
    videoRef.current?.pause();
  };
  const loop = (now) => {
    if (!playingRef.current) return;
    const dt = last.current ? (now - last.current) / 1000 : 0;
    last.current = now;
    const pc = pieceAt(tRef.current);
    if (!pc) return stop();
    let nt = tRef.current;
    if (pc.still) nt += dt;
    else if (!pending.current && videoRef.current) {
      const gt = videoRef.current.currentTime + (vids[vidIdxRef.current]?.offset || 0);
      nt = pc.from + Math.max(0, gt - pc.start);
      if (gt >= pc.end - 0.04) nt = pc.from + (pc.end - pc.start) + 0.001;
    }
    if (nt >= totalRef.current) {
      tRef.current = totalRef.current;
      setT(totalRef.current);
      return stop();
    }
    const next = pieceAt(nt);
    if (next !== pc) seekTo(nt);
    else {
      tRef.current = nt;
      setT(nt);
    }
    raf.current = requestAnimationFrame(loop);
  };
  const play = () => {
    if (!pieces.length) return;
    playingRef.current = true;
    setPlaying(true);
    last.current = 0;
    seekTo(tRef.current >= total - 0.05 ? 0 : tRef.current);
    raf.current = requestAnimationFrame(loop);
  };
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  useEffect(() => {
    const onKey = (e) => {
      if (e.target.closest?.("input, textarea, select")) return;
      if (e.code === "Space") (e.preventDefault(), playingRef.current ? stop() : play());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  const onLoaded = () => {
    const v = videoRef.current;
    const go = pending.current;
    if (!v || !go) return;
    pending.current = null;
    v.currentTime = go.local;
    if (go.play) v.play().catch(() => {});
  };
  // the first frame shows without pressing play
  useEffect(() => {
    if (pieces.length) seekTo(0);
  }, [pieces.length]);

  const curPiece = pieceAt(t);
  const bi = curPiece ? curPiece.b : -1;
  const cur = blocks[bi];
  const gt = curPiece && !curPiece.still ? curPiece.start + (t - curPiece.from) : null;
  const ownCaps = cur?.type === "clip" ? short.segments.find((x) => x.id === cur.sid)?.captionText : cur?.type === "line" ? (short.quotes || []).find((x) => x.id === cur.qid)?.captionText : "";
  const cap = (() => {
    if (!look.captions || gt == null) return "";
    if (ownCaps && !cur.split) {
      const l = capLinesOf(cues, cur.src[0].start, cur.src[0].end, ownCaps).find((c) => c.start <= gt && c.end > gt);
      if (l) return { text: l.text, start: l.start, end: l.end };
    }
    const c = cues.find((c) => c[0] <= gt && c[1] > gt);
    return c ? { text: c[2], start: c[0], end: c[1] } : "";
  })();
  // the words of the caption, timed evenly across its line (the finished Short uses the real word times)
  const capWords = (() => {
    if (!cap) return [];
    const ws = String(cap.text).replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
    const total = ws.reduce((n, w) => n + w.length + 1, 0) || 1;
    let at = cap.start;
    return ws.map((w) => {
      const d = ((cap.end - cap.start) * (w.length + 1)) / total;
      const x = { w, start: at, end: at + d };
      at += d;
      return x;
    });
  })();
  const nowWord = capWords.findIndex((x) => gt >= x.start && gt < x.end);
  // the music: the same track the Short will use, looped, softer while someone talks
  const musicSrc = look.music === false ? "" : look.musicMood === "lib" ? (look.musicLib ? `/music-library/${encodeURIComponent(look.musicLib)}` : "") : look.musicMood === "file" ? assetUrl(look.musicFile) : `/api/signals1-music-preview/${!look.musicMood || look.musicMood === "auto" ? st?.music || "news" : look.musicMood}`;
  const musicRef = useRef(null);
  // where the speaker is, when it was clicked by hand in Moments (else the middle)
  const focusAt = (look.framing || "speaker") === "speaker" ? (cur?.type === "clip" ? short.segments.find((x) => x.id === cur.sid)?.focus : cur?.type === "line" ? (short.quotes || []).find((x) => x.id === cur.qid)?.focus : null) : null;
  // the found speaker at this moment: a place across the frame, or "wide" (nobody clear: whole frame)
  const found = (() => {
    if (!follows || focusAt || gt == null || !framing) return null;
    const it = framing.items?.[cur?.sid || cur?.qid];
    if (!it) return null;
    const rel = gt - it.start;
    const sh = it.shots.find((x) => rel >= x.a && rel < x.b) || it.shots[it.shots.length - 1];
    if (!sh || sh.wide) return { wide: true };
    const u = rel - sh.a;
    let j = 0;
    while (j + 1 < sh.t.length && sh.t[j + 1] <= u) j += 1;
    const k = Math.min(j + 1, sh.t.length - 1);
    const f = k === j || sh.t[k] === sh.t[j] ? 0 : Math.max(0, Math.min(1, (u - sh.t[j]) / (sh.t[k] - sh.t[j])));
    return { x: sh.x[j] + (sh.x[k] - sh.x[j]) * f };
  })();
  // object-position for a place across the frame: the crop's left edge, as a share of the room to move
  const [vw, vh] = [videoRef.current?.videoWidth || 16, videoRef.current?.videoHeight || 9];
  const [sw, sh2] = String(SCREEN[look.aspect] || "9 / 16").split("/").map(Number);
  const cropW = Math.min(1, sw / sh2 / (vw / vh));
  const posOf = (x) => (cropW >= 1 ? 50 : Math.max(0, Math.min(1, (x - cropW / 2) / (1 - cropW))) * 100);
  const talking = !!curPiece && !curPiece.still;
  useEffect(() => {
    const m = musicRef.current;
    if (!m || !musicSrc) return;
    const vol = Math.max(0, Math.min(1, look.musicVolume ?? 0.35));
    m.volume = talking ? vol * 0.4 : vol;
    if (!playing) {
      if (!m.paused) m.pause();
      if (m.duration && Math.abs(m.currentTime - (t % m.duration)) > 0.3) m.currentTime = t % m.duration;
      return;
    }
    if (m.duration && Math.abs(m.currentTime - (t % m.duration)) > 0.5) m.currentTime = t % m.duration;
    if (m.paused) m.play().catch(() => {});
  }, [playing, t, talking, musicSrc, look.musicVolume]);
  const hlOn = hlOnOf(look.wordHighlight);
  const hlCol = look.highlightColor || "#FFD400";
  const capInk = look.captionColor || "#fff";
  // the style's parts, as set in Style → Graphics
  const parts = look.parts || {};
  const partOn = (k) => (typeof parts[k] === "boolean" ? parts[k] : !!st?.[k]);
  const bug = parts.bug || st?.bug || "dateline";
  const strapCol = look.accent || sc.primary;
  const [sname, ...srole] = String(cur?.speaker || "").split(",").map((x) => x.trim());
  const flag = cur?.kind ? { text: look.flags?.[cur.kind]?.text || KIND_NAME[cur.kind]?.toUpperCase(), color: look.flags?.[cur.kind]?.color || KIND_COLOR[cur.kind], ink: look.flags?.[cur.kind]?.ink || "#fff" } : null;
  const capScale = (look.captionScale || 100) / 100;
  const jump = (d) => {
    const i = Math.max(0, Math.min(blocks.length - 1, bi + d));
    if (blocks[i]) seekTo(blocks[i].from);
  };

  const checks = [];
  if (!p.transcript) checks.push(["err", "No transcript yet: lines and captions come from it.", "source", null, "Add"]);
  if (!canMake) checks.push(["err", "Nothing to play yet: add a clip or a line.", "moments", null, "Pick"]);
  const unnamed = short.segments.filter((x) => !x.speaker).length;
  if (look.strap && unnamed) checks.push(["warn", `${unnamed} clip${unnamed === 1 ? " has" : "s have"} no speaker name.`, "moments", null, "Name"]);
  if (!look.captions) checks.push(["warn", "Captions are off.", "style", "captions", "Turn on"]);
  if ((look.aspect || "9:16") === "9:16" && total > 180) checks.push(["warn", `${fmt(total)} is over the 3-minute Shorts limit.`, "moments", null, "Shorten"]);
  if (!checks.length) checks.push(["ok", "Ready to make.", null, null, ""]);

  const slideBg = (b) => (b?.card?.bg?.type === "color" ? b.card.bg.color : b?.at != null ? `center / cover no-repeat url("${frameUrl(b.at)}")` : sc.ink);
  return (
    <div className="pved">
      <div className="pvwork">
        <aside className="pvbin">
          <div className="pvpanehead">Pieces <span>{blocks.length}</span></div>
          <ol>
            {blocks.map((b, i) => (
              <li key={i}>
                <button className={i === bi ? "on" : ""} onClick={() => seekTo(b.from)}>
                  <span className={`pvbthumb t-${b.type}`} style={b.kind ? { "--k": KIND_COLOR[b.kind] } : undefined}>
                    {b.at != null && <img src={frameUrl(b.at)} alt="" loading="lazy" />}
                  </span>
                  <span className="pvbtext">
                    <b>{b.label}</b>
                    <small>{BLOCK_NAME[b.type]} · {b.sec.toFixed(1)} s</small>
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </aside>

        <div className="pvviewer">
          {musicSrc && <audio ref={musicRef} src={musicSrc} loop preload="auto" />}
          <div className="pvscreen" style={{ aspectRatio: SCREEN[look.aspect] || "9 / 16" }}>
            <video ref={videoRef} src={vids.length ? `/api/signals1/${id}/video?src=${vids[vidIdx]?.id || ""}&v=${vkey}` : undefined} onLoadedMetadata={onLoaded} playsInline preload="auto" className={(look.framing || "speaker") === "full" || found?.wide ? "fit" : ""} style={focusAt ? { objectPosition: `${posOf(focusAt.x)}% ${focusAt.y * 100}%` } : found && !found.wide ? { objectPosition: `${posOf(found.x)}% 50%` } : undefined} />
            {follows && (fjob || !framing || framing.stale) && (
              <span className={`pvfollow${fjob?.error ? " err" : ""}`}>
                {fjob?.error ? (
                  <>Can't follow the speaker: {fjob.error} <button type="button" onClick={findFramingNow}>Try again</button></>
                ) : fjob ? (
                  <>
                    <i style={{ width: `${Math.round((fjob.progress || 0) * 100)}%` }} />
                    Finding the speaker… {fjob.step}
                  </>
                ) : (
                  <>{framing?.stale ? "Pieces changed since the speaker was found." : "The speaker isn't found yet."} <button type="button" onClick={findFramingNow}>Find the speaker</button></>
                )}
              </span>
            )}
            {cur && !cur.src && (cur.type === "opener" || cur.type === "closer") && (
              <StyleSlide key={`${bi}-${st?.id}`} which={cur.type} st={st} look={look} title={look.openerTitle || short.title || p.title} frame={frameUrl(blocks.find((x) => x.src)?.src[0].start ?? 0)} logo={look.eventLogo ? assetUrl(look.eventLogo) : ""} />
            )}
            {cur && !cur.src && cur.type !== "opener" && cur.type !== "closer" && (
              <div className={`pvslide t-${cur.type}`} style={{ background: slideBg(cur), fontFamily: st?.font ? `"${st.font}", system-ui` : undefined }}>
                <span className="pvslidebar" style={{ background: sc.primary }} />
                <b>{cur.type === "speakers" ? short.speakersCard.title || "Speakers" : cur.card?.title || ""}</b>
                {cur.type === "speakers" && <ul>{(short.speakersCard.people || []).filter((x) => x.include !== false).slice(0, 6).map((x, k) => <li key={k}>{String(x.speaker || x.name || "").split(",")[0]}</li>)}</ul>}
              </div>
            )}
            {flag && <span className="pvflag" style={{ background: flag.color, color: flag.ink }}>{flag.text}</span>}
            {cur?.src && look.strap && sname && (
              <span className={`pvstrap p-${look.strapPos || "bl"}`} style={{ "--p": strapCol, background: sc.panel || sc.ink, fontFamily: st?.font ? `"${st.font}", system-ui` : undefined }}>
                <b>{sname}</b>
                {srole.length > 0 && <small>{srole.join(", ")}</small>}
              </span>
            )}
            {cur?.src && bug !== "none" && (bug !== "dateline" || look.dateline || look.event) && (
              <span className={`pvbug b-${bug}`} style={{ background: bug === "live" ? "#E11D2E" : bug === "dateline" ? sc.panel || sc.ink : "transparent", color: bug === "dateline" ? sc.text || "#fff" : "#fff" }}>
                {bug === "logo" ? look.eventLogo ? <img src={assetUrl(look.eventLogo)} alt="" /> : "LOGO" : bug === "live" ? "● LIVE" : look.dateline || look.event}
              </span>
            )}
            {cur?.src && partOn("headline") && (
              <span className="pvheadline" style={{ background: sc.panel || sc.ink, color: sc.text || "#fff", fontFamily: st?.font ? `"${st.font}", system-ui` : undefined }}>
                <i style={{ background: sc.primary, color: sc.ink || "#111" }}>{look.label || st?.label || "LIVE"}</i>
                {look.openerTitle || short.title || p.title}
              </span>
            )}
            {cur?.src && partOn("ticker") && (
              <span className="pvticker" style={{ background: sc.primary, color: sc.ink || "#111" }}>
                <span>{(look.tickerText || [short.title || p.title, look.event, look.dateline].filter(Boolean).join(" • ")).replace(/\n/g, " • ")}</span>
              </span>
            )}
            {cap && capWords.length > 0 && (
              <span className={`pvcap${look.captionWords ? " oneword" : ""}`} style={{ top: look.captionPos ? `${look.captionPos}%` : "72%", fontSize: `${15 * capScale * (look.captionWords ? 1.35 : 1)}px`, fontFamily: look.captionFont ? `"${look.captionFont}", system-ui` : undefined, color: capInk, "--base": look.unsaidColor || capInk, background: look.captionBg === "none" ? "transparent" : look.captionBg === "box" ? `${look.captionBgColor || "#000000"}${Math.round(((look.captionBgOpacity ?? 70) / 100) * 255).toString(16).padStart(2, "0")}` : "rgba(0,0,0,0.5)" }}>
                {look.captionWords
                  ? <span key={nowWord} className={`pvword${look.wordHighlight === "bounce" ? " pvhl-bounce" : ""}`} style={look.wordHighlight === "box" ? { background: hlCol, color: lum(hlCol) > 0.55 ? "#141414" : "#fff", padding: "0 0.2em", borderRadius: "0.12em" } : { color: hlOn ? hlCol : undefined }}>{capWords[Math.max(0, nowWord)]?.w}</span>
                  : capWords.map((x, k) => (
                      <Fragment key={k}>
                        {k > 0 && " "}
                        <span
                          key={look.wordHighlight === "bounce" && k === nowWord ? `b${nowWord}` : undefined}
                          className={hlOn && k === nowWord ? `pvhl-${look.wordHighlight}` : undefined}
                          style={(() => {
                            if (!hlOn) return undefined;
                            const hw = look.wordHighlight;
                            if (hw === "karaoke") return k < nowWord ? { color: hlCol } : k === nowWord ? { "--hl": hlCol } : look.unsaidColor ? { color: look.unsaidColor } : undefined;
                            if (k === nowWord) return hw === "box" ? { background: hlCol, color: lum(hlCol) > 0.55 ? "#141414" : "#fff" } : { color: hlCol };
                            return k > nowWord && look.unsaidColor ? { color: look.unsaidColor } : undefined;
                          })()}
                        >
                          {x.w}
                        </span>
                      </Fragment>
                    ))}
              </span>
            )}
            {!pieces.length && <span className="pvnone">Nothing to preview yet</span>}
          </div>
          <div className="pvtransport">
            <span className="pvtc"><b>{tc(t)}</b> / {tc(total)}</span>
            <span className="pvbtns">
              <button className="pvbtn" onClick={() => jump(-1)} disabled={bi <= 0} aria-label="Previous piece"><Icon name="prev" /></button>
              <button className="pvbtn big" onClick={() => (playing ? stop() : play())} disabled={!pieces.length} aria-label={playing ? "Pause" : "Play"}><Icon name={playing ? "pause" : "play"} size={18} /></button>
              <button className="pvbtn" onClick={() => jump(1)} disabled={bi >= blocks.length - 1} aria-label="Next piece"><Icon name="next" /></button>
            </span>
            <span className="pvtc right">{cur ? `${bi + 1} / ${blocks.length}` : ""}</span>
          </div>
        </div>

        <aside className="pvinsp">
          <div className="pvpanehead">Inspector</div>
          {cur ? (
            <div className="pvinspbody">
              <span className="pvtype">{BLOCK_NAME[cur.type]}{cur.kind ? ` · ${KIND_NAME[cur.kind]}` : ""}</span>
              <b className="pvititle">{cur.label}</b>
              <span className="pvimeta">{tc(cur.from)} – {tc(cur.from + cur.sec)} · {cur.sec.toFixed(1)} s</span>
              <PieceEditor key={`${bi}-${cur.sid || cur.qid || cur.idx || cur.type}`} b={cur} short={short} setShort={setShort} look={look} setLook={setLook} viewerAt={gt} onSeek={() => seekTo(cur.from)} cues={cues} onSeekSrc={(src) => { const pc = pieces.find((x) => x.b === bi && !x.still && src >= x.start && src < x.end); if (pc) seekTo(pc.from + (src - pc.start)); }} />
              <button className="pvlink" onClick={() => goTab(cur.tab[0], cur.tab[1])}>All options in {cur.tab[0] === "moments" ? "Moments" : "Style"} →</button>
            </div>
          ) : (
            <p className="pvinspbody muted">Pick a piece.</p>
          )}
          <details className="pvcapset" open>
            <summary className="pvpanehead">Captions <span>{look.captions ? (look.captionWords ? "word by word" : "whole line") : "off"}</span></summary>
            <div className="pvform">
              <label className="pvcheck"><input type="checkbox" checked={!!look.captions} onChange={(e) => setLook("captions", e.target.checked)} /> Show captions</label>
              {look.captions && (
                <>
                  <div className="pvseg">
                    <button type="button" className={!look.captionWords ? "on" : ""} onClick={() => setLook("captionWords", false)}>Whole line</button>
                    <button type="button" className={look.captionWords ? "on" : ""} onClick={() => setLook("captionWords", true)}>One word</button>
                  </div>
                  <label className="pvf">
                    <span>Size {look.captionScale || 100}%</span>
                    <input type="range" min="50" max="180" step="5" value={look.captionScale || 100} onChange={(e) => setLook("captionScale", Number(e.target.value))} />
                  </label>
                  <label className="pvf">
                    <span>Font</span>
                    <select value={look.captionFont || ""} onChange={(e) => setLook("captionFont", e.target.value)}>
                      {CAPTION_FONTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                  </label>
                  <label className="pvf">
                    <span>Word being said</span>
                    <select value={look.wordHighlight || "none"} onChange={(e) => setLook("wordHighlight", e.target.value)}>
                      {WORD_HL.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                  </label>
                  <div className="pvcolors">
                    <label><input type="color" value={look.captionColor || "#FFFFFF"} onChange={(e) => setLook("captionColor", e.target.value)} /> Text</label>
                    {hlOnOf(look.wordHighlight) && <label><input type="color" value={look.highlightColor || "#FFD400"} onChange={(e) => setLook("highlightColor", e.target.value)} /> Said now</label>}
                    {hlOnOf(look.wordHighlight) && !look.captionWords && <label><input type="color" value={look.unsaidColor || look.captionColor || "#FFFFFF"} onChange={(e) => setLook("unsaidColor", e.target.value)} /> Not said yet</label>}
                  </div>
                  <label className="pvf">
                    <span>Height on screen</span>
                    <input type="range" min="10" max="90" step="1" value={look.captionPos || 72} onChange={(e) => setLook("captionPos", Number(e.target.value))} />
                  </label>
                  <button className="pvlink" onClick={() => goTab("style", "captions")}>More caption options →</button>
                </>
              )}
            </div>
          </details>
          <div className="pvpanehead">Checks</div>
          <ul className="pvchk">
            {checks.map(([lvl, msg, tab, sec, act], i) => (
              <li key={i} className={lvl}>
                <span className="pvdot" />
                <span>{msg}</span>
                {tab && <button onClick={() => goTab(tab, sec)}>{act}</button>}
              </li>
            ))}
          </ul>
          <div className="pvmakebox">
            <button className="primary" onClick={make} disabled={!!busy || !canMake || !p.videoOk}><Icon name="play" /> Make the Short</button>
            <small>{(look.makeAspects?.length ? look.makeAspects : [look.aspect || "9:16"]).join(" · ")} · {st?.name || ""}</small>
          </div>
        </aside>
      </div>

      <PvTimeline blocks={blocks} pieces={pieces} total={total} t={t} seekTo={seekTo} bi={bi} gt={gt} short={short} setShort={setShort} look={look} cues={cues} frameUrl={frameUrl} playing={playing} srcMax={p.duration || 1e9} play={play} stop={stop} musicSrc={musicSrc} styleTransition={st?.transition} />
      <div className="pvfoot">
        <p className="pvnote">Changes in Style show here straight away. Edit on the timeline: drag edges to trim, drag clips to move, S splits, ⌫ deletes, ⌘Z undoes, arrows step. This is a sketch: the camera following the speaker, transitions and exact word timing are done when you make the Short. Space plays and pauses.</p>
        <NextStep step="Make" what="make the Short" onClick={() => goTab("make")} />
      </div>
    </div>
  );
}

// The timeline under the viewer, an editor: drag a piece's edges to trim it, drag a clip or card to move
// it, split a clip at the playhead, delete, undo / redo, snap to caption edges, zoom in on a moment.
const TL_NAME = 96;
const clampN = (v, a, b) => Math.max(a, Math.min(b, v));
const blockKey = (b) => (b.type === "clip" ? b.sid : b.type === "line" ? b.qid : b.type === "card" ? `${b.list}:${b.idx}` : b.type);
const waveCache = new Map();
// the music bed drawn as a waveform, looped to the Short's length; lower (ducked) wherever someone talks
function PvWave({ wave, total, width, talk, vol }) {
  const H = 26;
  const n = Math.max(2, Math.min(4000, Math.floor(width / 2)));
  let full = "", duck = "";
  for (let k = 0; k < n; k++) {
    const tt = (k / n) * total;
    const pk = wave.peaks[Math.floor(((tt % wave.dur) / wave.dur) * wave.peaks.length)] || 0;
    const talking = talk.some(([a, b]) => tt >= a && tt < b);
    const h = Math.max(0.5, pk * (H / 2 - 1) * Math.min(1, 0.45 + vol));
    const x = (k / n) * width;
    full += `M${x.toFixed(1)} ${(H / 2 - h).toFixed(1)}v${(2 * h).toFixed(1)}`;
    const hd = talking ? h * 0.4 : h;
    duck += `M${x.toFixed(1)} ${(H / 2 - hd).toFixed(1)}v${(2 * hd).toFixed(1)}`;
  }
  return (
    <svg className="pvwave" width={width} height={H} viewBox={`0 0 ${width} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <path d={full} className="w0" />
      <path d={duck} className="w1" />
    </svg>
  );
}
function PvTimeline({ blocks, pieces, total, t, seekTo, bi, gt, short, setShort, look, cues, frameUrl, playing, srcMax, play, stop, musicSrc, styleTransition }) {
  const scrollRef = useRef(null);
  const rulerRef = useRef(null);
  const [fitW, setFitW] = useState(800);
  const [zoom, setZoom] = useState(1);
  const [snap, setSnap] = useState(true);
  const [drag, setDrag] = useState(null);
  const [msg, setMsg] = useState("");
  const [hover, setHover] = useState(null);
  const [pendingSeek, setPendingSeek] = useState(null);
  const [trOpen, setTrOpen] = useState(null); // the cut whose transition menu is open
  const [capEdit, setCapEdit] = useState(null); // { j, text } a caption being retyped
  const [wave, setWave] = useState(null); // { dur, peaks } of the music
  const clip = useRef(null); // copied piece
  const msgTimer = useRef(null);
  const say = (m) => (setMsg(m), clearTimeout(msgTimer.current), (msgTimer.current = setTimeout(() => setMsg(""), 2600)));
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setFitW(Math.max(200, el.clientWidth - TL_NAME - 18)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // the music's waveform, read once per track
  useEffect(() => {
    if (!musicSrc) return setWave(null);
    if (waveCache.has(musicSrc)) return setWave(waveCache.get(musicSrc));
    let dead = false;
    (async () => {
      try {
        const buf = await (await fetch(musicSrc)).arrayBuffer();
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const au = await ctx.decodeAudioData(buf);
        ctx.close();
        const ch = au.getChannelData(0);
        const step = Math.max(1, Math.floor(au.sampleRate / 20)); // 20 a second
        const peaks = new Float32Array(Math.ceil(ch.length / step));
        let top = 0;
        for (let k = 0; k < peaks.length; k++) {
          let m = 0;
          for (let i = k * step, e = Math.min(ch.length, i + step); i < e; i += 8) m = Math.max(m, Math.abs(ch[i]));
          peaks[k] = m;
          top = Math.max(top, m);
        }
        for (let k = 0; k < peaks.length; k++) peaks[k] /= top || 1;
        const w = { dur: au.duration, peaks };
        waveCache.set(musicSrc, w);
        if (!dead) setWave(w);
      } catch {
        if (!dead) setWave(null);
      }
    })();
    return () => (dead = true);
  }, [musicSrc]);
  // the scale holds still while dragging, so a piece stays under the mouse
  const ppsRef = useRef(1);
  if (!drag) ppsRef.current = (fitW / Math.max(1, total)) * zoom;
  const pps = ppsRef.current;
  const px = (x) => x * pps;
  const laneW = Math.max(fitW, total * pps);
  // a seek asked for by an edit waits for the edit to show (fresh pieces)
  useEffect(() => {
    if (pendingSeek != null) (seekTo(pendingSeek), setPendingSeek(null));
  }, [pendingSeek, total]);
  // keep the playhead in view while playing
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !playing) return;
    const x = TL_NAME + px(t);
    if (x > el.scrollLeft + el.clientWidth - 40 || x < el.scrollLeft + TL_NAME) el.scrollLeft = x - TL_NAME - 40;
  }, [t, playing]);

  // undo / redo (timeline edits)
  const hist = useRef({ past: [], future: [] });
  const shortRef = useRef(short);
  shortRef.current = short;
  const snapshot = () => {
    const h = hist.current;
    h.past.push(shortRef.current);
    if (h.past.length > 60) h.past.shift();
    h.future = [];
  };
  const undo = () => {
    const h = hist.current;
    if (!h.past.length) return say("Nothing to undo");
    h.future.push(shortRef.current);
    setShort(h.past.pop());
    say("Undone");
  };
  const redo = () => {
    const h = hist.current;
    if (!h.future.length) return say("Nothing to redo");
    h.past.push(shortRef.current);
    setShort(h.future.pop());
    say("Redone");
  };
  const edit = (fn, m) => (snapshot(), setShort(fn), m && say(m));

  const segOf = (b) => b && b.sid && short.segments.find((x) => x.id === b.sid);
  const canTrim = (b) => (b.type === "clip" || b.type === "line" ? !b.split : b.type === "card" || b.type === "speakers");
  const canMove = (b) => b.type === "clip" || b.type === "card";
  const timeAt = (clientX) => (clientX - rulerRef.current.getBoundingClientRect().left) / pps;

  // snapping: an edge in the source video lands on a caption's start or end, if one is near
  const edges = useMemo(() => (cues || []).flatMap((c) => [c[0], c[1]]).sort((a, b) => a - b), [cues]);
  const snapSrc = (v, p0) => {
    if (!snap || !edges.length) return v;
    const tol = 8 / p0;
    let best = v, bd = tol;
    for (const e of edges) {
      const d = Math.abs(e - v);
      if (d < bd) (bd = d), (best = e);
      if (e > v + tol) break;
    }
    return best;
  };

  // ---- trim: drag an edge
  const startTrim = (e, i, side) => {
    e.stopPropagation();
    e.preventDefault();
    const b = blocks[i];
    const x0 = e.clientX;
    const p0 = pps;
    const seg = segOf(b);
    const o = b.type === "clip" ? { start: seg.start, end: seg.end } : b.type === "line" ? { ...b.src[0] } : { sec: b.sec };
    let res = null;
    snapshot();
    setDrag({ mode: "trim", bi: i, side });
    const move = (ev) => {
      const d = (ev.clientX - x0) / p0;
      if (Math.abs(ev.clientX - x0) < 2 && !res) return;
      if (b.type === "card" || b.type === "speakers") {
        const sec = Math.round(clampN(o.sec + (side === "r" ? d : -d), 1, 10) * 10) / 10;
        res = { sec };
        if (b.type === "card") setShort((s) => ({ ...s, [b.list]: s[b.list].map((x, k) => (k === b.idx ? { ...x, seconds: sec } : x)) }));
        else setShort((s) => ({ ...s, speakersCard: { ...(s.speakersCard || {}), seconds: sec } }));
        setDrag((dd) => dd && { ...dd, label: `${sec.toFixed(1)} s` });
        return;
      }
      const v = snapSrc(side === "l" ? o.start + d : o.end + d, p0);
      const start = side === "l" ? clampN(v, 0, o.end - 0.5) : o.start;
      const end = side === "r" ? clampN(v, o.start + 0.5, srcMax) : o.end;
      res = { start, end };
      if (b.type === "clip") setShort((s) => ({ ...s, segments: s.segments.map((x) => (x.id === b.sid ? { ...x, start, end, captionText: "" } : x)) }));
      setDrag((dd) => dd && { ...dd, ghost: b.type === "line" ? end - start : null, label: `${side === "l" ? "In" : "Out"} ${tc(side === "l" ? start : end)} · ${(end - start).toFixed(1)} s` });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setDrag(null);
      if (!res) {
        hist.current.past.pop();
        return setPendingSeek(b.from + 0.01);
      }
      if (b.type === "line") setShort((s) => ({ ...s, quotes: (s.quotes || []).map((x) => (x.id === b.qid ? { ...x, refined: "", parts: [], captionText: "", ...res } : x)) }));
      const len = res.sec ?? res.end - res.start;
      setPendingSeek(side === "l" ? b.from + 0.01 : b.from + Math.max(0.01, len - 0.15));
      say(b.type === "line" ? "Line trimmed (shows once it's saved)" : "Trimmed");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // ---- move: drag a clip among the clips, a card among its cards; a click seeks
  const startBody = (e, i) => {
    e.stopPropagation();
    e.preventDefault();
    const b = blocks[i];
    const x0 = e.clientX;
    const p0 = pps;
    const group = blocks.map((x, k) => ({ ...x, k })).filter((x) => x.k !== i && x.type === b.type && (b.type !== "card" || x.list === b.list));
    let to = null;
    const move = (ev) => {
      const dx = ev.clientX - x0;
      if (to == null && Math.abs(dx) < 5) return;
      if (!canMove(b) || !group.length) return;
      const mid = b.from + b.sec / 2 + dx / p0;
      to = group.filter((x) => x.from + x.sec / 2 < mid).length;
      const at = to < group.length ? group[to].from : group[group.length - 1].from + group[group.length - 1].sec;
      setDrag({ mode: "move", bi: i, dx, drop: at });
    };
    const up = (ev) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setDrag(null);
      if (to == null) return seekTo(timeAt(ev.clientX));
      const order = group.map((x) => (b.type === "clip" ? x.sid : x.idx));
      order.splice(to, 0, b.type === "clip" ? b.sid : b.idx);
      if (b.type === "clip") edit((s) => ({ ...s, segments: order.map((id) => s.segments.find((x) => x.id === id)) }), "Clip moved");
      else edit((s) => ({ ...s, [b.list]: order.map((k) => s[b.list][k]) }), "Card moved");
      // the moved piece starts where it landed
      const before = group.slice(0, to).reduce((a, x) => a + x.sec, 0);
      const first = Math.min(b.from, group[0]?.from ?? b.from);
      setPendingSeek(first + before + 0.01);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // ---- scrub: drag along the ruler or an empty lane
  const startScrub = (e) => {
    e.preventDefault();
    seekTo(timeAt(e.clientX));
    const move = (ev) => seekTo(timeAt(ev.clientX));
    const up = () => (window.removeEventListener("pointermove", move), window.removeEventListener("pointerup", up));
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // ---- split, delete
  const cur = blocks[bi];
  const split = () => {
    if (!cur) return;
    if (cur.type !== "clip") return say(cur.type === "line" ? "Lines can't be split: trim them instead" : "Only clips can be split");
    if (cur.split) return say("This clip is already in parts: edit its parts in Moments");
    const seg = segOf(cur);
    if (!seg || gt == null || gt < seg.start + 0.3 || gt > seg.end - 0.3) return say("Put the playhead inside the clip, away from its ends");
    const nid = Math.random().toString(36).slice(2, 10);
    edit((s) => {
      const k = s.segments.findIndex((x) => x.id === seg.id);
      const a = s.segments[k];
      return { ...s, segments: [...s.segments.slice(0, k), { ...a, end: gt, captionText: "" }, { ...a, id: nid, start: gt, captionText: "" }, ...s.segments.slice(k + 1)] };
    }, "Split at the playhead");
  };
  const del = () => {
    if (!cur) return;
    const b = cur;
    if (b.type === "clip") edit((s) => ({ ...s, segments: s.segments.filter((x) => x.id !== b.sid) }), "Clip deleted · ⌘Z to undo");
    else if (b.type === "line") edit((s) => ({ ...s, quotes: (s.quotes || []).map((x) => (x.id === b.qid ? { ...x, off: true } : x)) }), "Line left out (tick it back in Moments) · ⌘Z to undo");
    else if (b.type === "card") edit((s) => ({ ...s, [b.list]: s[b.list].filter((_, k) => k !== b.idx) }), "Card deleted · ⌘Z to undo");
    else if (b.type === "speakers") edit((s) => ({ ...s, speakersCard: { ...(s.speakersCard || {}), on: false } }), "Speakers card off · ⌘Z to undo");
    else edit((s) => ({ ...s, look: { ...s.look, parts: { ...(s.look?.parts || {}), [b.type]: false } } }), `${b.type === "opener" ? "Opener" : "Closer"} off · ⌘Z to undo`);
    setPendingSeek(b.from);
  };
  const zoomBy = (f) => setZoom((z) => clampN(z * f, 1, 40));
  // duplicate, copy, paste (clips and cards)
  const insertAfter = (item, type, list) => {
    if (type === "clip") {
      const at = cur?.type === "clip" ? short.segments.findIndex((x) => x.id === cur.sid) + 1 : short.segments.length;
      edit((s) => ({ ...s, segments: [...s.segments.slice(0, at), { ...item, id: newId() }, ...s.segments.slice(at)] }), "Clip pasted after this one");
    } else {
      const l = cur?.type === "card" ? cur.list : list || "intro";
      const at = cur?.type === "card" ? cur.idx + 1 : (short[l] || []).length;
      edit((s) => ({ ...s, [l]: [...s[l].slice(0, at), { ...item }, ...s[l].slice(at)] }), "Card pasted");
    }
  };
  const copy = () => {
    if (cur?.type === "clip") clip.current = { type: "clip", item: segOf(cur) };
    else if (cur?.type === "card") clip.current = { type: "card", item: short[cur.list][cur.idx], list: cur.list };
    else return say("Only clips and cards can be copied");
    say(`${cur.type === "clip" ? "Clip" : "Card"} copied · ⌘V pastes it after the piece at the playhead`);
  };
  const paste = () => (clip.current ? insertAfter(clip.current.item, clip.current.type, clip.current.list) : say("Copy a clip or card first (⌘C)"));
  const duplicate = () => {
    if (cur?.type === "clip") insertAfter(segOf(cur), "clip");
    else if (cur?.type === "card") insertAfter(short[cur.list][cur.idx], "card", cur.list);
    else return say("Only clips and cards can be duplicated");
    say("Duplicated");
  };
  // a caption line retyped on the track
  const saveCap = (x, text) => {
    const b = blocks[x.b];
    const own = b.type === "clip" ? segOf(b)?.captionText : (short.quotes || []).find((q) => q.id === b.qid)?.captionText;
    const lines = capLinesOf(cues, b.src[0].start, b.src[0].end, own || "").map((c) => c.text);
    lines[x.k] = text.trim();
    const captionText = lines.join("\n");
    if (b.type === "clip") edit((s) => ({ ...s, segments: s.segments.map((q) => (q.id === b.sid ? { ...q, captionText } : q)) }), "Caption changed");
    else edit((s) => ({ ...s, quotes: (s.quotes || []).map((q) => (q.id === b.qid ? { ...q, captionText } : q)) }), "Caption changed");
  };
  // a transition for one cut
  const cutTr = look.cutTransitions || {};
  const setCutTr = (key, v) => {
    edit((s) => {
      const m = { ...(s.look?.cutTransitions || {}) };
      if (v === "auto") delete m[key];
      else m[key] = v;
      return { ...s, look: { ...s.look, cutTransitions: m } };
    }, v === "auto" ? "Transition: the Style's own" : `Transition: ${(TRANSITIONS.find((x) => x[0] === v) || [])[1]}`);
    setTrOpen(null);
  };

  useEffect(() => {
    const onKey = (e) => {
      if (e.target.closest?.("input, textarea, select, [contenteditable]")) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "z") return e.preventDefault(), e.shiftKey ? redo() : undo();
      if (mod && e.key.toLowerCase() === "y") return e.preventDefault(), redo();
      if (mod && e.key.toLowerCase() === "c") return e.preventDefault(), copy();
      if (mod && e.key.toLowerCase() === "v") return e.preventDefault(), paste();
      if (mod && e.key.toLowerCase() === "d") return e.preventDefault(), duplicate();
      if (mod) return;
      if (e.key === "Escape") return setTrOpen(null), setCapEdit(null);
      if (e.key === "k" || e.key === "K") return e.preventDefault(), stop();
      if (e.key === "l" || e.key === "L") return e.preventDefault(), play();
      if (e.key === "j" || e.key === "J") return e.preventDefault(), seekTo(t - 2);
      if (e.key === "," || e.key === ".") return e.preventDefault(), stop(), seekTo(t + (e.key === "," ? -1 : 1) / 30);
      if (e.key === "d" || e.key === "D") return e.preventDefault(), duplicate();
      if (e.key === "s" || e.key === "S" || e.key === "b" || e.key === "B") return e.preventDefault(), split();
      if (e.key === "Delete" || e.key === "Backspace") return e.preventDefault(), del();
      if (e.key === "=" || e.key === "+") return e.preventDefault(), zoomBy(1.5);
      if (e.key === "-" || e.key === "_") return e.preventDefault(), zoomBy(1 / 1.5);
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") return e.preventDefault(), seekTo(t + (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 1 : 0.1));
      if (e.key === "Home") return e.preventDefault(), seekTo(0);
      if (e.key === "End") return e.preventDefault(), seekTo(total - 0.05);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // ruler: a label every 60+ px
  const major = [0.5, 1, 2, 5, 10, 15, 30, 60, 120].find((s) => s * pps >= 64) || 120;
  const minor = major / 5;
  const ticks = [];
  for (let x = 0; x <= total + 1e-6; x += minor) ticks.push(Math.round(x * 100) / 100);

  // captions: each line where it plays
  const capItems = [];
  if (look.captions)
    pieces.forEach((pc) => {
      if (pc.still) return;
      const b = blocks[pc.b];
      const own = b.type === "clip" ? segOf(b)?.captionText : b.type === "line" ? (short.quotes || []).find((x) => x.id === b.qid)?.captionText : "";
      const lines = own && !b.split ? capLinesOf(cues, b.src[0].start, b.src[0].end, own) : capLinesOf(cues, pc.start, pc.end, "");
      const editable = !b.split && (b.type === "line" || (b.type === "clip" && !b.voice));
      lines.forEach((c, k) => {
        const a = Math.max(c.start, pc.start), z = Math.min(c.end, pc.end);
        if (z - a > 0.05) capItems.push({ from: pc.from + a - pc.start, sec: z - a, label: c.text, b: pc.b, k, editable, said: c.said });
      });
    });
  const gItems = [
    ...blocks.filter((b) => b.type === "opener" || b.type === "closer").map((b) => ({ from: b.from, sec: b.sec, cls: "g-open", label: b.label })),
    ...blocks.filter((b) => b.kind).map((b) => ({ from: b.from, sec: b.sec, cls: "g-flag", k: b.kind, label: `Flag · ${KIND_NAME[b.kind] || ""}` })),
    ...(look.strap ? blocks.filter((b) => b.type === "clip" && b.speaker).map((b) => ({ from: b.from, sec: Math.min(b.sec, look.strapSeconds || 4.5), cls: "g-strap", label: `Name · ${(b.speaker || "").split(",")[0]}` })) : []),
  ];
  const moodName = look.musicMood === "lib" ? (look.musicLib || "").replace(/\.[^.]+$/, "") : look.musicMood === "file" ? "Your music file" : look.musicMood && look.musicMood !== "auto" ? look.musicMood : "Style's own";
  const hint = drag?.label || msg || (hover != null ? `${tc(hover)}` : "Drag edges to trim · drag to move · S split · D duplicate · ⌫ delete · J K L play · , . frame · double-click a caption to retype it");

  return (
    <div className="pvtl">
      <div className="pvtlbar">
        <span className="pvtlgrp">
          <button type="button" onClick={split} disabled={cur?.type !== "clip"} title="Split the clip at the playhead (S)"><Icon name="scissors" size={15} /> Split</button>
          <button type="button" onClick={duplicate} disabled={cur?.type !== "clip" && cur?.type !== "card"} title="Duplicate the clip or card (D)"><Icon name="plus" size={15} /> Duplicate</button>
          <button type="button" onClick={del} disabled={!cur} title="Delete the piece at the playhead (⌫)"><Icon name="trash" size={15} /> Delete</button>
        </span>
        <span className="pvtlgrp">
          <button type="button" className="ico" onClick={undo} title="Undo (⌘Z)" aria-label="Undo"><Icon name="undo" size={15} /></button>
          <button type="button" className="ico" onClick={redo} title="Redo (⇧⌘Z)" aria-label="Redo"><Icon name="redo" size={15} /></button>
        </span>
        <button type="button" className={`pvtlsnap${snap ? " on" : ""}`} onClick={() => setSnap(!snap)} title="Snap trims to caption edges"><Icon name="magnet" size={15} /> Snap</button>
        <span className={`pvtlhint${drag?.label || msg ? " live" : ""}`}>{hint}</span>
        <span className="pvtlgrp zoom">
          <button type="button" className="ico" onClick={() => zoomBy(1 / 1.5)} disabled={zoom <= 1} title="Zoom out (−)" aria-label="Zoom out"><Icon name="zoomout" size={15} /></button>
          <input type="range" min="0" max="1" step="0.01" value={Math.log(zoom) / Math.log(40)} onChange={(e) => setZoom(Math.pow(40, +e.target.value))} aria-label="Zoom" />
          <button type="button" className="ico" onClick={() => zoomBy(1.5)} disabled={zoom >= 40} title="Zoom in (+)" aria-label="Zoom in"><Icon name="zoomin" size={15} /></button>
          <button type="button" className="ico" onClick={() => setZoom(1)} disabled={zoom === 1} title="Fit the whole Short" aria-label="Fit"><Icon name="fit" size={15} /></button>
        </span>
      </div>
      <div className="pvtlscroll" ref={scrollRef}>
        <div className={`pvtlgrid${drag ? ` dragging ${drag.mode}` : ""}`} style={{ gridTemplateColumns: `${TL_NAME}px ${laneW}px` }}>
          <span className="pvtrackname ruler">{tc(t)}</span>
          <div className="pvruler2" ref={rulerRef} onPointerDown={startScrub} onPointerMove={(e) => setHover(timeAt(e.clientX))} onPointerLeave={() => setHover(null)}>
            {ticks.map((x) => {
              const big = Math.abs(x / major - Math.round(x / major)) < 1e-6;
              return <span key={x} className={big ? "big" : ""} style={{ left: px(x) }}>{big ? (major < 1 ? `${x.toFixed(1)}s` : x >= 60 ? `${Math.floor(x / 60)}:${String(Math.round(x % 60)).padStart(2, "0")}` : `${Math.round(x)}s`) : ""}</span>;
            })}
          </div>

          <span className="pvtrackname"><b>V1</b> Video</span>
          <div className="pvlane v1" onPointerDown={startScrub}>
            {blocks.map((b, i) => {
              const trim = canTrim(b);
              const moving = drag?.mode === "move" && drag.bi === i;
              return (
                <span
                  key={`${b.type}-${b.sid || b.qid || b.idx || ""}-${i}`}
                  className={`pvclip t-${b.type}${i === bi ? " on" : ""}${canMove(b) ? " movable" : ""}${moving ? " lifted" : ""}${drag?.bi === i && drag.mode === "trim" ? " trimming" : ""}`}
                  style={{ left: px(b.from), width: px(b.sec), ...(moving ? { transform: `translateX(${drag.dx}px)` } : {}), ...(b.kind ? { "--k": KIND_COLOR[b.kind] } : {}) }}
                  title={`${b.label} · ${b.sec.toFixed(1)} s${trim ? " · drag an edge to trim" : ""}${canMove(b) ? " · drag to move" : ""}`}
                  onPointerDown={(e) => startBody(e, i)}
                >
                  {b.at != null && <img src={frameUrl(b.at)} alt="" loading="lazy" draggable="false" />}
                  <em>{b.label}</em>
                  {px(b.sec) > 64 && <small>{b.sec.toFixed(1)}s</small>}
                  {trim && <i className="pvh l" onPointerDown={(e) => startTrim(e, i, "l")} />}
                  {trim && <i className="pvh r" onPointerDown={(e) => startTrim(e, i, "r")} />}
                  {b.split && <i className="pvsplitmark" title="Cut into parts" />}
                </span>
              );
            })}
            {drag?.ghost != null && <span className="pvghost" style={{ left: px(blocks[drag.bi].from), width: px(drag.ghost) }} />}
            {drag?.mode === "move" && <span className="pvdrop" style={{ left: px(drag.drop) }} />}
            {!drag && blocks.slice(1).map((b, j) => {
              const key = blockKey(b);
              const v = cutTr[key];
              return (
                <button key={`tr-${key}-${j}`} type="button" className={`pvtr${v ? " set" : ""}${trOpen === key ? " open" : ""}`} style={{ left: px(b.from) }} title={`Transition: ${v ? (TRANSITIONS.find((x) => x[0] === v) || [])[1] : "the Style's own"} · click to change`} onPointerDown={(e) => e.stopPropagation()} onClick={() => setTrOpen(trOpen === key ? null : key)}>
                  {v === "cut" ? "|" : "◆"}
                </button>
              );
            })}
            {trOpen && blocks.some((b) => blockKey(b) === trOpen) && (
              <div className="pvtrmenu" style={{ left: px(blocks.find((b) => blockKey(b) === trOpen).from) }} onPointerDown={(e) => e.stopPropagation()}>
                <b>Transition into “{blocks.find((b) => blockKey(b) === trOpen).label}”</b>
                {TRANSITIONS.map(([k, l]) => (
                  <button key={k} type="button" className={(cutTr[trOpen] || "auto") === k ? "on" : ""} onClick={() => setCutTr(trOpen, k)}>
                    {k === "auto" ? `Style's own${styleTransition ? ` (${(TRANSITIONS.find((x) => x[0] === (look.transition && look.transition !== "auto" ? look.transition : styleTransition)) || [])[1] || ""})` : ""}` : l}
                  </button>
                ))}
                <small>Plays in the made Short.</small>
              </div>
            )}
          </div>

          <span className="pvtrackname"><b>G1</b> Graphics</span>
          <div className="pvlane" onPointerDown={startScrub}>
            {gItems.map((x, j) => (
              <span key={j} className={`pvclip ${x.cls}`} style={{ left: px(x.from), width: px(x.sec), ...(x.k ? { "--k": KIND_COLOR[x.k] } : {}) }} title={`${x.label} · ${x.sec.toFixed(1)} s`}><em>{x.label}</em></span>
            ))}
            {!gItems.length && <span className="pvempty">no graphics</span>}
          </div>

          <span className="pvtrackname"><b>T1</b> Captions</span>
          <div className="pvlane caps" onPointerDown={startScrub}>
            {capItems.map((x, j) =>
              capEdit?.j === j ? (
                <input
                  key={j}
                  className="pvcapinput"
                  autoFocus
                  style={{ left: px(x.from), minWidth: Math.max(160, px(x.sec)) }}
                  value={capEdit.text}
                  onPointerDown={(e) => e.stopPropagation()}
                  onChange={(e) => setCapEdit({ j, text: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (saveCap(x, capEdit.text), setCapEdit(null));
                    if (e.key === "Escape") setCapEdit(null);
                  }}
                  onBlur={() => (capEdit.text !== x.label && saveCap(x, capEdit.text), setCapEdit(null))}
                />
              ) : (
                <span
                  key={j}
                  className={`pvclip c-cap${x.editable ? " edit" : ""}${x.label !== x.said ? " changed" : ""}${!x.label ? " blank" : ""}`}
                  style={{ left: px(x.from), width: px(x.sec) }}
                  title={x.editable ? `${x.label || "(hidden)"} · double-click to retype` : `${x.label} · captions of a piece in parts are edited in Moments`}
                  onDoubleClick={() => x.editable && setCapEdit({ j, text: x.label })}
                >
                  <em>{x.label || "—"}</em>
                </span>
              ),
            )}
            {!look.captions && <span className="pvempty">captions off</span>}
          </div>

          <span className="pvtrackname"><b>A1</b> Music</span>
          <div className="pvlane mus" onPointerDown={startScrub}>
            {look.music !== false && total ? (
              <span className="pvclip a-mus" style={{ left: 0, width: px(total) }} title={`${moodName} · lower under speech`}>
                {wave && <PvWave wave={wave} total={total} width={px(total)} talk={pieces.filter((pc) => !pc.still).map((pc) => [pc.from, pc.from + pc.end - pc.start])} vol={look.musicVolume ?? 0.35} />}
                <em>♪ {moodName} · {Math.round((look.musicVolume ?? 0.35) * 100)}%</em>
              </span>
            ) : (
              <span className="pvempty">no music</span>
            )}
          </div>

          <span className="pvplayhead" style={{ left: TL_NAME + px(t) }}><i /></span>
          {hover != null && !drag && <span className="pvhoverline" style={{ left: TL_NAME + px(hover) }} />}
        </div>
      </div>
    </div>
  );
}

// how the word being said stands out (server/signals1-graphics.js wordTags)
const WORD_HL = [
  ["none", "Not highlighted"],
  ["color", "Colour"],
  ["pop", "Colour + grows"],
  ["bounce", "Colour + bounce"],
  ["box", "Box behind the word"],
  ["karaoke", "Karaoke fill (stays coloured)"],
];
const hlOnOf = (v) => WORD_HL.some(([k]) => k === v && k !== "none");
const CAPTION_FONTS = [
  ["", "The style's own"],
  ["Helvetica Neue", "Helvetica Neue"],
  ["Arial", "Arial"],
  ["Arial Black", "Arial Black (heavy)"],
  ["Avenir Next", "Avenir Next"],
  ["Futura", "Futura"],
  ["DIN Alternate", "DIN Alternate"],
  ["Georgia", "Georgia (serif)"],
  ["Tamil Sangam MN", "Tamil Sangam MN (Tamil)"],
];
const CAPTION_SIZES = [[70, "Small"], [100, "Medium"], [130, "Large"], [160, "Extra large"]];

// Captions: on or off, and how they look, with a sketch on a frame of the video.
function CaptionSettings({ look, setLook, bg }) {
  const on = !!look.captions;
  const scale = look.captionScale || 100;
  const pos = look.captionPos || 0;
  const box = look.captionBg === "box";
  const none = look.captionBg === "none";
  const ink = look.captionColor || (box && /^#[0-9a-f]{6}$/i.test(look.captionBgColor || "") && lum(look.captionBgColor) > 0.6 && (look.captionBgOpacity ?? 70) > 45 ? "#141414" : "#FFFFFF");
  const hl = hlOnOf(look.wordHighlight) ? look.highlightColor || "#FFD400" : "";
  const alpha = Math.round(((look.captionBgOpacity ?? 70) / 100) * 255).toString(16).padStart(2, "0");
  return (
    <section className="card capset">
      <div className="caphead">
        <div>
          <h2><Icon name="script" size={18} /> Captions</h2>
          <p className="hint">What is said, as text on screen. Most people watch Shorts with the sound off, so captions are recommended.</p>
        </div>
        <label className="switch">
          <input type="checkbox" checked={on} onChange={(e) => setLook("captions", e.target.checked)} />
          <span className="switchtrack" aria-hidden="true" />
          <b>{on ? "On" : "Off"}</b>
        </label>
      </div>
      <div className={`capgrid${on ? "" : " dim"}`}>
        <div className="capprev" style={{ backgroundImage: bg ? `url("${bg}")` : undefined }} aria-label="Caption preview">
          {on && (
            <span className="capline" style={{ top: pos ? `${pos}%` : "70%", fontFamily: look.captionFont ? `"${look.captionFont}", system-ui, sans-serif` : undefined, fontSize: `${(13 * scale) / 100}px`, color: ink, "--base": look.unsaidColor || ink, background: box ? `${look.captionBgColor || "#000000"}${alpha}` : none ? "transparent" : "rgba(0,0,0,0.45)", textShadow: none ? "0 0 3px #000, 0 1px 2px #000" : "none" }}>
              {look.captionWords ? (
                <span style={{ color: hl || undefined, fontSize: "1.35em" }}>captions</span>
              ) : (
                <>
                  <span style={{ color: look.wordHighlight === "karaoke" ? hl : undefined }}>This is how your</span>{" "}
                  <span className={hl ? `capdemo pvhl-${look.wordHighlight}` : undefined} style={hl ? (look.wordHighlight === "box" ? { background: hl, color: lum(hl) > 0.55 ? "#141414" : "#fff" } : look.wordHighlight === "karaoke" ? { "--hl": hl } : { color: hl }) : undefined}>captions</span>{" "}
                  <span style={{ color: hl && look.unsaidColor ? look.unsaidColor : undefined }}>look</span>
                </>
              )}
            </span>
          )}
          {!on && <span className="capoff">Captions off</span>}
        </div>
        <fieldset className="capfields" disabled={!on}>
          <div className="capfield">
            <span>Size</span>
            <div className="seg capsizes">
              {CAPTION_SIZES.map(([v, l]) => (
                <button key={v} type="button" className={Math.abs(scale - v) < 15 ? "on" : ""} onClick={() => setLook("captionScale", v)}>{l}</button>
              ))}
            </div>
            <span className="row tightrow">
              <input type="range" min="50" max="180" step="5" value={scale} onChange={(e) => setLook("captionScale", Number(e.target.value))} aria-label="Caption size" />
              <span className="hint capnum">{scale}%</span>
            </span>
          </div>
          <div className="capfield two">
            <label>
              <span>Font</span>
              <select value={look.captionFont || ""} onChange={(e) => setLook("captionFont", e.target.value)}>
                {CAPTION_FONTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
            <label>
              <span>Text colour</span>
              <span className="row tightrow">
                <input type="color" value={look.captionColor || "#FFFFFF"} onChange={(e) => setLook("captionColor", e.target.value)} />
                {look.captionColor ? <button type="button" className="ghost xs" onClick={() => setLook("captionColor", "")}>Reset</button> : <span className="hint">white</span>}
              </span>
            </label>
          </div>
          <div className="capfield">
            <span>Show</span>
            <div className="seg capshow">
              <button type="button" className={!look.captionWords ? "on" : ""} onClick={() => setLook("captionWords", false)}>The whole line</button>
              <button type="button" className={look.captionWords ? "on" : ""} onClick={() => setLook("captionWords", true)}>One word at a time</button>
            </div>
            <span className="hint">{look.captionWords ? "Only the word being said is on screen, bigger, in the middle." : "The sentence is on screen while it is said."}</span>
          </div>
          <div className="capfield two">
            <label>
              <span>Word being said</span>
              <select value={look.wordHighlight || "none"} onChange={(e) => setLook("wordHighlight", e.target.value)}>
                {WORD_HL.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
            {hl && (
              <label>
                <span>Highlight colour</span>
                <input type="color" value={look.highlightColor || "#FFD400"} onChange={(e) => setLook("highlightColor", e.target.value)} />
              </label>
            )}
            {hl && !look.captionWords && (
              <label>
                <span>Words not said yet</span>
                <span className="row tightrow">
                  <input type="color" value={look.unsaidColor || look.captionColor || "#FFFFFF"} onChange={(e) => setLook("unsaidColor", e.target.value)} />
                  {look.unsaidColor ? <button type="button" className="ghost xs" onClick={() => setLook("unsaidColor", "")}>Reset</button> : <span className="hint">same as the text</span>}
                </span>
              </label>
            )}
          </div>
          <div className="capfield two">
            <label>
              <span>Background</span>
              <select value={look.captionBg || "style"} onChange={(e) => setLook("captionBg", e.target.value)}>
                <option value="style">Style's own</option>
                <option value="box">A box in my colour</option>
                <option value="none">None (outlined text)</option>
              </select>
            </label>
            {box && (
              <label>
                <span>Box colour</span>
                <input type="color" value={look.captionBgColor || "#000000"} onChange={(e) => setLook("captionBgColor", e.target.value)} />
              </label>
            )}
          </div>
          {box && (
            <div className="capfield">
              <span>Box strength</span>
              <span className="row tightrow">
                <span className="hint">see-through</span>
                <input type="range" min="0" max="100" step="5" value={look.captionBgOpacity ?? 70} onChange={(e) => setLook("captionBgOpacity", Number(e.target.value))} />
                <span className="hint">solid · {look.captionBgOpacity ?? 70}%</span>
              </span>
            </div>
          )}
          <div className="capfield">
            <span>Position</span>
            <div className="seg">
              {[[0, "Auto"], [20, "Top"], [50, "Middle"], [80, "Bottom"]].map(([v, l]) => (
                <button key={v} type="button" className={pos === v ? "on" : ""} onClick={() => setLook("captionPos", v)}>{l}</button>
              ))}
            </div>
            {pos > 0 && (
              <span className="row tightrow">
                <span className="hint">top</span>
                <input type="range" min="10" max="90" step="1" value={pos} onChange={(e) => setLook("captionPos", Number(e.target.value))} aria-label="Caption height" />
                <span className="hint">bottom · {pos}%</span>
              </span>
            )}
          </div>
          <label className="check">
            <input type="checkbox" checked={look.wordTimes !== false} onChange={(e) => setLook("wordTimes", e.target.checked)} /> Time each word to the voice (Whisper)
          </label>
        </fieldset>
      </div>
      <p className="hint">The preview is a sketch; the finished Short uses the same size, font, colours and position.</p>
    </section>
  );
}

// A ready-made preview of a graphics style: a frame of this video in 9:16 with the style's own
// colours, font, tags, name strap, headline and ticker drawn over it (no render needed).
const lum = (hex) => {
  const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})/i.exec(hex || "");
  return m ? (0.299 * parseInt(m[1], 16) + 0.587 * parseInt(m[2], 16) + 0.114 * parseInt(m[3], 16)) / 255 : 0;
};
function StyleThumb({ x, bg, title }) {
  const c0 = x.colors || {};
  const pnl = c0.panel || c0.ink;
  // the strap's words in a colour that reads on its panel
  const tx = Math.abs(lum(c0.text || "#fff") - lum(pnl)) > 0.45 ? c0.text || "#fff" : lum(pnl) > 0.55 ? "#111111" : "#FFFFFF";
  const c = { ...c0, panel: pnl, text: tx, secondary: Math.abs(lum(c0.secondary) - lum(pnl)) > 0.3 ? c0.secondary : tx };
  return (
    <span
      className="gfxthumb"
      style={{ "--p": c.primary, "--s": c.secondary, "--ink": c.ink, "--pnl": c.panel || c.ink, "--tx": c.text || "#fff", fontFamily: `"${x.font}", system-ui, sans-serif`, backgroundImage: bg ? `url("${bg}")` : undefined }}
      aria-hidden="true"
    >
      <span className="gt-top">
        {x.bug === "live" && <i className="gt-live">LIVE</i>}
        {x.bug === "dateline" && <i className="gt-date">SINGAPORE · 20 NOV</i>}
        {x.bug === "logo" && <i className="gt-logo" />}
        {x.label && <i className="gt-label">{x.label}</i>}
      </span>
      <span className="gt-bottom">
        {x.headline && <i className="gt-head">{title}</i>}
        <i className="gt-strap">
          <b>Speaker Name</b>
          <small>Role, Company</small>
        </i>
        <i className="gt-cap">“the line they say”</i>
        {x.ticker && <i className="gt-ticker"><em>{x.label || "LATEST"}</em> Markets · Payments · AI</i>}
      </span>
    </span>
  );
}

function Graphics({ id, p, canMake, short, setShort, look, setLook, upload, assetUrl, flush, busy, job, fillAI, frameUrl }) {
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
  // one frame of this video behind every preview: the first clip, or a third of the way in
  const thumbBg = frameUrl ? frameUrl(short.segments[0]?.start ?? (p.duration || 0) / 3) : "";
  const thumbTitle = look.openerTitle || short.title || p.title || "The headline";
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
                <StyleThumb x={x} bg={thumbBg} title={thumbTitle} />
                <span className="gfxname">{x.name}</span>
                {look.style === x.id && <span className="gfxtick"><Icon name="check" size={12} /></span>}
              </button>
            ))}
          </div>
        </div>
      ))}
      {st && (
        <div className="gfxchosen">
          <b>{st.name}</b>
          <span className="hint">{st.desc}</span>
          <span className="hint">The pictures above are quick sketches on a frame of your video. Preview this style for the real thing.</span>
        </div>
      )}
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
        <p className="hint">Name straps are set in Framing &amp; sound; captions in the Captions tab.</p>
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

      <div className="audset">
        <label className="audhead">
          <span><b>Background music</b><small>Soft, under the whole Short; it dips while someone talks.</small></span>
          <input type="checkbox" className="switchbox" checked={look.music !== false} onChange={(e) => setLook("music", e.target.checked)} />
        </label>
        {look.music !== false && (
          <div className="audrows">
            <span className="audlab">Track</span>
            <span className="audctl">
              <select value={look.musicMood === "lib" ? `lib:${look.musicLib}` : look.musicMood || "auto"} onChange={(e) => { const v = e.target.value; setShort({ ...short, look: { ...look, musicMood: v.startsWith("lib:") ? "lib" : v, ...(v.startsWith("lib:") ? { musicLib: v.slice(4) } : {}) } }); }}>
                {library.length > 0 && (
                  <optgroup label="Music library">
                    {library.map((f) => <option key={f} value={`lib:${f}`}>{f.replace(/\.[^.]+$/, "")}</option>)}
                  </optgroup>
                )}
                <optgroup label="Made by the app">
                  <option value="auto">Style's own ({MOODS[st?.music] || "Newsroom pulse"})</option>
                  {Object.entries(MOODS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </optgroup>
                <option value="file">My own music file</option>
              </select>
              <MusicPlay src={look.musicMood === "lib" ? (look.musicLib ? `/music-library/${encodeURIComponent(look.musicLib)}` : "") : look.musicMood === "file" ? (look.musicFile ? assetUrl(look.musicFile) : "") : `/api/signals1-music-preview/${!look.musicMood || look.musicMood === "auto" ? st?.music || "news" : look.musicMood}`} volume={look.musicVolume ?? 0.35} />
            </span>
            {library.length === 0 && (
              <>
                <span className="audlab" />
                <small className="muted audnote">No tracks in the music library yet: put MP3 / M4A / WAV files in <code>workspace/music-library</code> and they appear here, or pick “My own music file”.</small>
              </>
            )}
            {look.musicMood === "file" && (
              <>
                <span className="audlab">Music file</span>
                <span className="audctl impick">
                  {look.musicFile && <audio src={assetUrl(look.musicFile)} controls preload="none" />}
                  <label className="btn ghost xs">
                    <Icon name="folder" /> {look.musicFile ? "Change" : "Add music"}
                    <input type="file" accept="audio/*" hidden onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ""; const a = await upload(f); if (a) setLook("musicFile", a); }} />
                  </label>
                  <small className="muted">MP3, M4A or WAV; loops if short</small>
                </span>
              </>
            )}
            <span className="audlab">Volume</span>
            <span className="audctl audvol">
              <input type="range" min={0.05} max={1} step={0.05} value={look.musicVolume ?? 0.35} onChange={(e) => setLook("musicVolume", Number(e.target.value))} />
              <b>{Math.round((look.musicVolume ?? 0.35) * 100)}%</b>
            </span>
            <span className="audlab">Timing</span>
            <span className="audctl audchecks">
              <label><input type="checkbox" checked={look.beatSync !== false} onChange={(e) => setLook("beatSync", e.target.checked)} /> Line up the beats with the cuts</label>
              <label><input type="checkbox" checked={look.cutOnBeat === true} onChange={(e) => setLook("cutOnBeat", e.target.checked)} /> Cut every scene on a beat <small className="muted">(a scene can run up to one beat longer)</small></label>
            </span>
          </div>
        )}
      </div>
      <div className="audset">
        <div className="audhead">
          <span><b>Extra flair</b><small>Optional effects that make the Short feel punchier. All are off unless you tick them.</small></span>
        </div>
        <div className="flairgrid">
          {[
            ["punchLines", "Punch lines", "The key words of a line flash up in huge type while they're said."],
            ["coldOpen", "Cold open", "The Short starts with quick flashes of its strongest words, before the opener."],
            ["pushIn", "Slow push-in", "The camera slowly zooms in during each shot, for a sense of movement."],
            ["sfx", "Sound effects", "Soft whooshes and hits when graphics appear and on cuts."],
          ].map(([k, t, d]) => (
            <label key={k} className={`flair${look[k] === true ? " on" : ""}`}>
              <input type="checkbox" checked={look[k] === true} onChange={(e) => setLook(k, e.target.checked)} />
              <span><b>{t}</b><small>{d}</small></span>
            </label>
          ))}
        </div>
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
// A video's picture: GFTN's thumbnail when it loads (some of their links are refused), else a
// frame from the video itself, a little way in.
function VidThumb({ v, id, vkey }) {
  const frame = `/api/signals1/${id}/frame?t=${((v.offset || 0) + Math.min(60, (v.duration || 0) * 0.2)).toFixed(1)}&v=${vkey}`;
  const [src, setSrc] = useState(v.gftn?.thumbnail || frame);
  const [failed, setFailed] = useState(false);
  if (failed || !v.exists && src === frame) return <span className="vidthumb empty"><Icon name="film" /></span>;
  return <img className="vidthumb" src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => (src === frame ? setFailed(true) : setSrc(frame))} />;
}

function VideosCard({ p, id, setP, busy, job, run, setError }) {
  const list = p.sources || [];
  const [names, setNames] = useState({});
  const [adding, setAdding] = useState(false);
  const order = (i, d) => {
    const ids = list.map((v) => v.id);
    [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
    return run("sources", () => api.put(`/api/signals1/${id}/sources/order`, { ids }));
  };
  const remove = async (v) => {
    if (!(await ask(`Remove “${v.title}” from this project? Its clips and Signals lines are removed, and the clips of the videos after it move up. The video file itself is kept.`, { ok: "Remove", danger: true }))) return;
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
  const vkey = encodeURIComponent(list.map((v) => v.id).join("."));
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
            <VidThumb v={v} id={id} vkey={vkey} />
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
        <h3><span className="snum"><Icon name="calendar" size={14} /></span> Event <span className="muted evopt">optional</span></h3>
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

