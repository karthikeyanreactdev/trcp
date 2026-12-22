// Signals v1 · Graphic video: the talk as animated scenes. The AI plans the scenes from the
// transcript (templates: hero, cards, merge, orbit, checklist, counter, speed, features); you
// edit them, pick a layout (graphics only, corner inset, split screen), make a quick preview,
// then the final video. Everything is saved in the project (graphic/).
import { ask } from "./dialog.jsx";
import { useEffect, useRef, useState } from "react";
import { api, fmt, waitForJob } from "./api.js";
import Icon from "./Icon.jsx";
import { AiChip, JobStatus } from "./App.jsx";
import "./signals1-graphic.css";

export const TYPE_INFO = {
  slide: { label: "Slide", hint: "A presentation slide: pick its layout below" },
  live: { label: "Live", hint: "Built from what is said: each graphic comes in on its word" },
  session: { label: "Event intro", hint: "The session, its date and its speakers' photos" },
  hero: { label: "Hero", hint: "A big opening idea" },
  cards: { label: "Cards", hint: "2-4 things, one card each" },
  merge: { label: "Merge", hint: "Many versions become one" },
  orbit: { label: "Orbit", hint: "One thing, others around it" },
  checklist: { label: "Checklist", hint: "Does / doesn't (✓ / ✗)" },
  counter: { label: "Counter", hint: "A number that counts up" },
  speed: { label: "Speed", hint: "Fast, real time" },
  features: { label: "Features", hint: "Two capabilities and what they rest on" },
};
export const LAYOUT_INFO = {
  graphics: { label: "Graphics only", hint: "Full-screen scenes, the speaker's voice" },
  inset: { label: "Corner inset", hint: "Scenes full screen, the speaker in a corner" },
  split: { label: "Split screen", hint: "Speaker on top, scenes below" },
  custom: { label: "Your own", hint: "Put the video where you want, any size and shape" },
  cutout: { label: "Speaker cut-out", hint: "The speaker without their background, in front of the scenes (made by Concat)" },
};
const PIP_SHAPES = { rounded: ["Rounded", 1], circle: ["Circle", 1], square: ["Square", 1], wide: ["Wide 16:9", 16 / 9], tall: ["Tall 3:4", 3 / 4] };
export const PIP_PRESETS = {
  "Top right": { x: 0.92, y: 0.04 }, "Top left": { x: 0.08, y: 0.04 }, "Middle": { x: 0.5, y: 0.5 },
  "Bottom right": { x: 0.92, y: 0.86 }, "Bottom left": { x: 0.08, y: 0.86 },
};

// A live picture of "Your own": the phone frame with the speaker's video placed and cropped as
// it will be in the video (same maths as the server's pipCrop).

// One switch: a checkbox with its name and a short line under it.
function Opt({ on, onChange, name, desc, disabled }) {
  return (
    <label className={`sgopt ${disabled ? "dis" : ""}`}>
      <input type="checkbox" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span><b>{name}</b>{desc && <small>{desc}</small>}</span>
    </label>
  );
}

// How much of the video the picture shows at this shape and zoom, and so how far it can be aimed
// (0 = it already shows the whole width / height: aiming that way does nothing).
export function aimRoom(nat, pip) {
  if (!nat) return { x: 1, y: 1 };
  const aspect = PIP_SHAPES[pip.shape]?.[1] || 1;
  let cw = nat.w, ch = nat.w / aspect;
  if (ch > nat.h) { ch = nat.h; cw = nat.h * aspect; }
  cw /= pip.zoom; ch /= pip.zoom;
  return { x: Math.max(0, 1 - cw / nat.w), y: Math.max(0, 1 - ch / nat.h) };
}

function PipPreview({ id, pip, cutout = false, src = "", land = false, onSize }) {
  const [nat, setNat] = useState(null);
  const PW = land ? 384 : 216, PH = land ? 216 : 384;
  const aspect = PIP_SHAPES[pip.shape]?.[1] || 1;
  const bw = Math.min(PW, PH) * pip.size, bh = Math.min(PH, bw / aspect);
  const left = (PW - bw) * pip.x, top = (PH - bh) * pip.y;
  let vid = null;
  if (nat) {
    let cw = nat.w, ch = nat.w / aspect;
    if (ch > nat.h) { ch = nat.h; cw = nat.h * aspect; }
    cw /= pip.zoom; ch /= pip.zoom;
    const cx = (nat.w - cw) * pip.focusX, cy = (nat.h - ch) * pip.focusY;
    const k = bw / cw;
    vid = { width: nat.w * k, height: nat.h * k, left: -cx * k, top: -cy * k };
  }
  const radius = pip.shape === "circle" ? "50%" : pip.shape === "square" ? 0 : Math.min(bw, bh) * 0.12;
  return (
    <div className="sgpipphone" style={{ width: PW, height: PH }}>
      <span className="sggfx"><i /><i /><i /></span>
      <div className={`sgpipbox${cutout ? " sgcutbox" : ""}`} style={{ left, top, width: bw, height: bh, borderRadius: cutout ? 0 : radius, outline: pip.border && !cutout ? "2px solid #fff" : "none" }}>
        <video key={src || "whole"} src={`${src || `/api/signals1/${id}/video`}#t=${src ? 5 : 20}`} muted playsInline preload="metadata" style={vid || { width: "100%" }}
          onLoadedMetadata={(e) => { const n = { w: e.target.videoWidth, h: e.target.videoHeight }; setNat(n); onSize?.(n); }}
          onMouseEnter={(e) => e.target.play().catch(() => {})} onMouseLeave={(e) => e.target.pause()} />
      </div>
    </div>
  );
}
const ITEM_TYPES = { cards: 4, orbit: 6, checklist: 4, features: 2 };
export const SLIDE_LAYOUTS = {
  hero: "Hero: one big idea", bullets: "List", steps: "Steps (in order)", options: "Choices (radio, one answer)", bar: "Bar chart", donut: "Donut chart",
  stats: "Number tiles", compare: "This vs that", analysis: "Pros and cons", icons: "Icon grid", quote: "Quote with the speaker's photo",
};
// what each layout's items carry
const SLIDE_ITEMS = { hero: 0, bullets: 5, steps: 5, options: 4, bar: 5, donut: 5, stats: 4, compare: 8, analysis: 8, icons: 6, quote: 1 };
const usesValue = (l) => ["bar", "donut", "stats"].includes(l);
const usesIcon = (l) => ["bullets", "stats", "icons"].includes(l);
const usesSide = (l) => ["compare", "analysis"].includes(l);
const BEAT_KINDS = { word: "Key word", stat: "Number", list: "List item", quote: "Quote", vs: "This vs that", icon: "Icon" };
const BEAT_ICONS = ["bulb", "gear", "chart", "box", "star", "shield", "lock", "wallet", "card", "cart", "coin", "globe", "bolt", "person", "people", "chat", "clock", "heart", "check", "warn", "rocket", "target"];
const blankBeat = (at) => ({ at, kind: "word", text: "", sub: "", value: 0, prefix: "", suffix: "", icon: "star" });
const blankScene = (start) => ({ type: "slide", layout: "bullets", left: "", right: "", icon: "", items: [{ text: "First point", sub: "", ok: true, on: false, value: 0, icon: "check", at: +(start + 0.6).toFixed(1) }], start, kicker: "", title: "New scene", sub: "", count: 5, result: "", center: "", value: 0, prefix: "", suffix: "", label: "", highlight: "", footer: "", at: null });

function LayoutThumb({ kind }) {
  return (
    <span className={`sgthumb sgthumb-${kind}`} aria-hidden="true">
      {kind === "split" && <span className="sgface" />}
      <span className="sggfx"><i /><i /><i /></span>
      {kind === "inset" && <span className="sgface sgcorner" />}
      {kind === "custom" && <span className="sgface sgfree" />}
      {kind === "cutout" && <span className="sgcut" />}
    </span>
  );
}

// The layouts as picture tiles, and for "Your own" and "Speaker cut-out" where the speaker goes
// (position, shape, size, zoom, follow the face), with a live picture. Used by the Graphic video
// tab and by Ask AI's graphic video card. place: { pip, cut }; onPlace(key, patch).
export function LayoutPicker({ id, layout, onLayout, place = {}, onPlace, aspect, srcUrl = "", locked = false, concatInstalled = false, concatModels = {} }) {
  const [vidSize, setVidSize] = useState(null); // the source video's size, for how far the picture can be aimed
  return (
    <>
        <div className={`sglayouts${aspect === "16:9" ? " land" : ""}`} role="radiogroup">
          {Object.entries(LAYOUT_INFO).map(([v, l]) => (
            <button key={v} role="radio" aria-checked={layout === v} className={`sglayout${layout === v ? " on" : ""}`} onClick={() => onLayout(v)} disabled={locked}>
              <LayoutThumb kind={v} />
              <b>{l.label}</b>
              <small>{l.hint}</small>
            </button>
          ))}
        </div>
        {(layout === "custom" || layout === "cutout") && (() => {
          const key = layout === "custom" ? "pip" : "cut";
          const pl = place[key];
          const setPip = (patch) => onPlace(key, patch);
          if (!pl) return null;
          return (
          <div className="sgpip">
            <PipPreview id={id} pip={pl} cutout={key === "cut"} src={srcUrl} land={aspect === "16:9"} onSize={setVidSize} />
            <div className="sgpipctl">
              {key === "cut" && (
                <p className={`hint${concatInstalled && concatModels?.cutout ? "" : " warn"}`}>
                  {!concatInstalled
                    ? "Needs Concat (free, concatapp.com)."
                    : concatModels?.cutout
                    ? "Concat's AI cuts the speaker out of their background, so they stand in front of the scenes. Place the box around them."
                    : "Download the cut-out model once in Concat › Settings (AI models). Until then the speaker keeps their background."}
                </p>
              )}
              <div className="row wrap">
                {Object.entries(key === "cut" ? { "Bottom right": { x: 1, y: 1 }, "Bottom left": { x: 0, y: 1 }, "Bottom middle": { x: 0.5, y: 1 } } : PIP_PRESETS).map(([k, v]) => (
                  <button key={k} className="ghost sm" onClick={() => setPip(v)} disabled={locked}>{k}</button>
                ))}
              </div>
              {key === "pip" && (
                <label className="field">
                  <span>Shape</span>
                  <select value={pl.shape} onChange={(e) => setPip({ shape: e.target.value })} disabled={locked}>
                    {Object.entries(PIP_SHAPES).map(([v, [l]]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                </label>
              )}
              <label className="row sgfollow">
                <input type="checkbox" checked={pl.follow !== false} onChange={(e) => setPip({ follow: e.target.checked })} disabled={locked} />
                <span><b>Follow the speaker's face</b> <small className="hint">The picture finds each speaker's face and keeps their whole head in it. Off: aim it yourself.</small></span>
              </label>
              {[
                ["size", "Size", 0.15, 1, (v) => `${Math.round(v * 100)}% of the ${aspect === "16:9" ? "height" : "width"}`],
                ["x", "Left ↔ right", 0, 1, (v) => `${Math.round(v * 100)}%`],
                ["y", "Top ↕ bottom", 0, 1, (v) => `${Math.round(v * 100)}%`],
                ["zoom", "Zoom into the video", 1, 3, (v) => `${v.toFixed(1)}×`],
                ["focusX", "Aim left ↔ right", 0, 1, (v) => `${Math.round(v * 100)}%`],
                ["focusY", "Aim up ↕ down", 0, 1, (v) => `${Math.round(v * 100)}%`],
              ].filter(([k]) => !(pl.follow !== false && k.startsWith("focus"))).map(([k, label, min, max, show]) => {
                const room = aimRoom(vidSize, pl);
                const stuck = (k === "focusX" && room.x < 0.01) || (k === "focusY" && room.y < 0.01);
                return (
                  <label key={k} className={`field sgslider${stuck ? " stuck" : ""}`}>
                    <span>{label} <em>{stuck ? "nothing to aim at" : show(pl[k])}</em></span>
                    <input type="range" min={min} max={max} step="0.01" value={pl[k]} onChange={(e) => setPip({ [k]: Number(e.target.value) })} disabled={locked || stuck} />
                    {stuck && <small className="hint">The picture already shows the video's whole {k === "focusX" ? "width" : "height"}. Zoom in{k === "focusX" ? " or pick a wider shape" : ""} to aim {k === "focusX" ? "left or right" : "up or down"}.</small>}
                  </label>
                );
              })}
              {key === "pip" && (
                <label className="row">
                  <input type="checkbox" checked={pl.border} onChange={(e) => setPip({ border: e.target.checked })} disabled={locked} /> White edge
                </label>
              )}
              <span className="hint">Hover the picture to play the video. {pl.follow !== false ? "This picture shows the shape and size; the face-following is in the preview." : ""} Make a preview to see it with the scenes.</span>
            </div>
          </div>
          );
        })()}
    </>
  );
}

export function SignalsGraphicVideo1({ id, p, cfg, setCfg, engines, ollama, setError, setNotice, outerBusy, aiPicker }) {
  const [g, setG] = useState(null);
  const [playing, setPlaying] = useState(null);
  const [isPlaying, setIsPlaying] = useState(false); // is the player running right now
  const playerRef = useRef(null);
  const [busy, setBusy] = useState("");
  const [job, setJob] = useState(null);
  const [open, setOpen] = useState(0);
  const [saved, setSaved] = useState("saved");
  const timer = useRef(null);
  const pending = useRef(null);
  const pipTimer = useRef(null);

  const load = () => api.get(`/api/signals1/${id}/graphic`).then(setG).catch((e) => setError(e.message));
  useEffect(() => {
    load();
  }, [id]);

  // edits are saved a moment after you stop typing
  const save = async (body) => {
    setSaved("saving");
    try {
      const r = await api.put(`/api/signals1/${id}/graphic`, body);
      setG((cur) => ({ ...cur, ...r, scenes: body.scenes ? cur.scenes : r.scenes }));
      setSaved("saved");
    } catch (e) {
      setSaved("error");
      setError(e.message);
    }
  };
  const flush = async () => {
    if (!pending.current) return;
    clearTimeout(timer.current);
    const body = pending.current;
    pending.current = null;
    await save(body);
    await load();
  };
  const setScenes = (scenes) => {
    setG((cur) => ({ ...cur, scenes }));
    pending.current = { scenes };
    setSaved("saving");
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 700);
  };
  // the placement of "Your own" (pip) or of the cut-out speaker (cut)
  const setPlace = (key, patch) => {
    setG((cur) => {
      const v = { ...cur[key], ...patch };
      clearTimeout(pipTimer.current);
      pipTimer.current = setTimeout(() => save({ [key]: v }), 400);
      return { ...cur, [key]: v };
    });
  };
  const setFx = (patch) => {
    const fx = { ...g.fx, ...patch };
    setG((cur) => ({ ...cur, fx }));
    save({ fx });
  };
  const setSource = async (source, shortId) => {
    if (source === (g.source?.choice || "clips") && (!shortId || shortId === g.source?.shortId)) return;
    try {
      setError("");
      const r = await api.put(`/api/signals1/${id}/graphic`, shortId ? { source, shortId } : { source });
      setG((cur) => ({ ...cur, ...r }));
      // a video planned before gets its own scenes back (nothing to do); a new one is planned, then
      // a preview is made
      if (r.stale && p.transcript) plan(false, (res) => res && !res.stale && setTimeout(() => make(true), 0));
      else if (!r.stale) setNotice("This video's scenes are back as you left them. Plan again to start over.");
    } catch (e) {
      setError(e.message);
    }
  };
  const toggleClip = (cid, on) => {
    const off = (g.source?.items || []).filter((x) => (x.id === cid ? !on : !x.on)).map((x) => x.id);
    if (off.length >= (g.source?.items || []).length) return; // keep at least one
    setG((cur) => ({ ...cur, source: { ...cur.source, items: cur.source.items.map((x) => (x.id === cid ? { ...x, on } : x)) } }));
    api.put(`/api/signals1/${id}/graphic`, { clipsOff: off }).then((r) => setG((cur) => ({ ...cur, ...r, scenes: cur.scenes }))).catch((e) => setError(e.message));
  };
  const setShow = (patch) => {
    const show = { ...g.show, ...patch };
    setG((cur) => ({ ...cur, show }));
    save({ show });
  };
  const setBookends = (patch) => {
    const bookends = { ...g.bookends, ...patch };
    setG((cur) => ({ ...cur, bookends }));
    save({ bookends });
  };
  const setAspect = (aspect) => {
    setG((cur) => ({ ...cur, aspect }));
    save({ aspect });
  };
  const setLayout = (layout) => {
    setG((cur) => ({ ...cur, layout }));
    save({ layout });
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  async function run(kind, url, body, done) {
    try {
      setError("");
      await flush();
      setBusy(kind);
      const { jobId } = await api.post(url, body);
      const result = await waitForJob(jobId, setJob);
      if (result) setG((cur) => ({ ...cur, ...result }));
      done?.(result);
    } catch (e) {
      if (/Stopped/.test(e.message)) setNotice("Stopped: nothing was saved.");
      else setError(e.message);
    } finally {
      setBusy("");
      setJob(null);
    }
  }
  const plan = async (askFirst = true, then) => {
    if (askFirst && g?.scenes?.length && !g.stale && !(await ask("Replace your scenes with a new plan from the AI?", { ok: "Replace" }))) return;
    run("plan", `/api/signals1/${id}/graphic/plan`, { engine: cfg.engine, ollamaModel: cfg.ollamaModel }, (r) => {
      setOpen(0);
      setNotice(`The AI planned ${r?.scenes?.length || 0} scenes. Check the words, then make a preview.`);
      then?.(r);
    });
  };
  const make = (preview) => run(preview ? "preview" : "final", `/api/signals1/${id}/graphic/render`, { layout: g.layout, preview }, () => setNotice(preview ? "Preview ready: it plays below." : "Your graphic video is ready."));
  const toConcat = () => run("concat", `/api/signals1/${id}/graphic/concat`, {}, () => setNotice("Opened in Concat: edit it there, then export from Concat."));
  const stop = () => job?.id && api.post(`/api/jobs/${job.id}/stop`, {}).catch(() => {});
  const delRender = async (r) => {
    if (!(await ask("Delete this video?", { ok: "Delete", danger: true }))) return;
    try {
      setG({ ...g, ...(await api.del(`/api/signals1/${id}/graphic/renders/${r.id}`)) });
    } catch (e) {
      setError(e.message);
    }
  };

  const addIntro = async () => {
    setBusy("intro");
    try {
      setG(await api.post(`/api/signals1/${id}/graphic/session`, {}));
      setOpen(0);
      setNotice("Added the event intro: the session, its date and its speakers.");
    } catch (e) {
      setError(e.message);
    }
    setBusy("");
  };

  if (!g) return <section className="card"><p className="muted">Loading…</p></section>;
  const scenes = g.scenes || [];
  const latest = (g.renders || [])[0];
  // the video in the player: the one you pressed Play on, else the newest
  const shown = (g.renders || []).find((r) => r.id === playing) || latest;
  const play = (r) => {
    const v = playerRef.current;
    if (v && r.id === shown?.id) { // the one in the player: play / pause it
      if (v.paused) v.play().catch(() => {}); else v.pause();
      return;
    }
    setPlaying(r.id);
    setTimeout(() => { const v = playerRef.current; if (v) { v.currentTime = 0; v.play().catch(() => {}); v.scrollIntoView({ behavior: "smooth", block: "nearest" }); } }, 50);
  };
  const locked = !!busy || !!outerBusy;
  const upd = (i, patch) => setScenes(scenes.map((s, k) => (k === i ? { ...s, ...patch } : s)));
  const updItem = (i, j, patch) => upd(i, { items: scenes[i].items.map((it, k) => (k === j ? { ...it, ...patch } : it)) });
  const end = (i) => (i < scenes.length - 1 ? scenes[i + 1].start : g.source?.duration || g.duration || p.duration);

  return (
    <div className="sg">
      <section className="card chstep">
        <div className="chstephead">
          <h3><span className="snum">1</span> Scenes from the talk</h3>
          <span className="hint">The AI reads the transcript and turns each key point into an animated scene, timed to when it's said.</span>
        </div>
        {!p.transcript && <p className="hint warn">Add the transcript in step 1 (Source) first.</p>}
        <div className="sgsource">
          <span className="lbl">Make it from</span>
          <div className="sgflows">
            <button className={`sgflow ${g.source?.choice !== "short" ? "on" : ""}`} disabled={locked} onClick={() => setSource(g.source?.clips ? "clips" : "whole")}>
              <b>Graphic flow</b>
              <span>The talk itself, cut clean: animated scenes with captions and name straps drawn here.</span>
            </button>
            <button className={`sgflow ${g.source?.choice === "short" ? "on" : ""}`} disabled={locked || !g.source?.shorts?.length} onClick={() => setSource("short")}>
              <b>From a made Short</b>
              <span>{g.source?.shorts?.length ? "Your finished Short as it is (its cards, captions and straps), with the animated scenes added." : "Make a Short first (Make step)."}</span>
            </button>
          </div>
          {g.source?.choice !== "short" ? (
            <div className="seg">
              <button className={g.source?.choice === "clips" ? "on" : ""} disabled={locked || !g.source?.clips} onClick={() => setSource("clips")}>
                The Short's clips{g.source?.clips ? ` (${g.source.clips}${g.source.kind === "clips" ? ` · ${Math.round(g.source.duration)} s` : ""})` : ""}
              </button>
              <button className={g.source?.choice === "whole" ? "on" : ""} disabled={locked} onClick={() => setSource("whole")}>The whole talk</button>
            </div>
          ) : g.source.shorts.length > 1 ? (
            <select value={g.source.shortId} disabled={locked} onChange={(e) => setSource("short", e.target.value)}>
              {g.source.shorts.map((r) => <option key={r.id} value={r.id}>{r.title} · {Math.round(r.duration)} s · {new Date(r.createdAt).toLocaleString()}</option>)}
            </select>
          ) : (
            <span className="muted">{g.source.shorts[0] ? `${g.source.shorts[0].title} · ${Math.round(g.source.shorts[0].duration)} s` : "The made Short was deleted. Make it again, or pick Graphic flow."}</span>
          )}
          <span className="hint">{g.source?.kind === "short"
            ? "The Short already has captions, so the Graphic video adds none of its own."
            : g.source?.kind === "clips" ? "The clips picked for the Short, cut clean from the talk and played back to back." : g.source?.clips ? "Every minute of the talk." : "Pick the Short's clips (Moments step) to make it from just those; until then it uses the whole talk."}</span>
        </div>
        {g.source?.choice === "clips" && g.source?.items?.length > 0 && (
          <div className="sgclips">
            <span className="hint">Which clips go in ({g.source.items.filter((x) => x.on).length} of {g.source.items.length} · {Math.round(g.source.duration)} s):</span>
            {g.source.items.map((x) => (
              <label key={x.id} className={`sgclip ${x.on ? "" : "off"}`}>
                <input type="checkbox" checked={x.on} disabled={locked || (x.on && g.source.items.filter((y) => y.on).length === 1)} onChange={(e) => toggleClip(x.id, e.target.checked)} />
                <span className="n">{x.n}</span>
                <span className="grow"><b>{x.speaker || "Clip"}</b> <span className="muted">{fmt(x.start)} · {x.length} s</span>{x.note && <span className="hint">{x.note}</span>}</span>
              </label>
            ))}
          </div>
        )}
        {g.stale && scenes.length > 0 && busy !== "plan" && (
          <div className="sgstale">
            <span>The scenes were planned for another video ({g.source?.kind === "short" ? "now: the made Short" : g.source?.kind === "clips" ? "now: the picked clips" : "now: the whole talk"}), so their times don't fit.</span>
            <button onClick={() => plan(false)} disabled={locked || !p.transcript}><Icon name="wand" /> Plan again for this video</button>
          </div>
        )}
        {g.event ? (
          <div className="sgevent">
            <Icon name="check" size={14} />
            <div className="grow">
              <b>{g.event.session}</b>
              <span className="muted">{[g.event.dateline, g.event.stage].filter(Boolean).join(" · ")} · {g.event.people.length} speakers</span>
              <span className="hint">The AI uses the session's names and topics, adds an event intro, and puts a name strap on who's speaking.</span>
            </div>
            {scenes.length > 0 && (
              <button className="ghost sm" onClick={addIntro} disabled={locked}>
                <Icon name="image" /> {scenes[0]?.type === "session" ? "Refresh the intro" : "Add the event intro"}
              </button>
            )}
          </div>
        ) : (
          <p className="hint">Tip: pick this video's session from the event data in step 1 (Source), and the scenes get the speakers' real names, photos and an event intro.</p>
        )}
        {aiPicker || <AiChip cfg={cfg} engines={engines} ollama={ollama} />}
        <div className="row wrap">
          <button onClick={plan} disabled={locked || !p.transcript}>
            <Icon name="wand" /> {busy === "plan" ? "Planning…" : scenes.length ? "Plan again with AI" : "Plan scenes with AI"}
          </button>
          {scenes.length > 0 && (
            <button className="ghost sm" onClick={() => { const at = scenes.length ? Math.min(end(scenes.length - 1) - 3, scenes[scenes.length - 1].start + 4) : 0; setScenes([...scenes, blankScene(Math.max(0, Math.round(at * 10) / 10))]); setOpen(scenes.length); }} disabled={locked}>
              <Icon name="plus" /> Add a scene
            </button>
          )}
          <span className={`savestate ${saved}`}>{saved === "saving" ? "Saving…" : saved === "error" ? "Not saved" : scenes.length ? "Saved" : ""}</span>
        </div>
        {busy === "plan" && job && <JobStatus job={job} />}

        {scenes.length > 0 && (
          <ol className="sgscenes">
            {scenes.map((s, i) => {
              const info = TYPE_INFO[s.type] || TYPE_INFO.hero;
              const isOpen = open === i;
              return (
                <li key={i} className={`sgscene${isOpen ? " open" : ""}`}>
                  <button className="sgscenehead" onClick={() => setOpen(isOpen ? -1 : i)} aria-expanded={isOpen}>
                    <span className="sgtime">{fmt(s.start).slice(3)}–{fmt(end(i)).slice(3)}</span>
                    <span className={`sgtype t-${s.type}`}>{info.label}</span>
                    <span className="sgtitle">{s.title || s.kicker || s.items?.[0]?.text || s.beats?.[0]?.text || "(no text)"}</span>
                    <span className="sgbeatcount">{s.type === "slide" ? SLIDE_LAYOUTS[s.layout]?.split(":")[0].split(" (")[0] : s.type === "live" ? `${(s.beats || []).length} graphics` : ""}</span>
                    <Icon name={isOpen ? "x" : "edit"} size={14} />
                  </button>
                  {isOpen && (
                    <div className="sgedit">
                      <div className="sggrid">
                        <label className="field">
                          <span>Template</span>
                          <select value={s.type} onChange={(e) => upd(i, { type: e.target.value })} disabled={locked}>
                            {Object.entries(TYPE_INFO).map(([v, t]) => <option key={v} value={v}>{t.label}: {t.hint}</option>)}
                          </select>
                        </label>
                        <label className="field">
                          <span>Starts at (seconds)</span>
                          <input type="number" step="0.1" min="0" value={s.start} onChange={(e) => upd(i, { start: Number(e.target.value) })} disabled={locked || i === 0} />
                        </label>
                        <label className="field">
                          <span>Small heading</span>
                          <input value={s.kicker} maxLength={40} onChange={(e) => upd(i, { kicker: e.target.value })} disabled={locked} />
                        </label>
                        <label className={`field${s.type === "session" ? " wide" : ""}`}>
                          <span>{s.type === "session" ? "Session title" : "Title"}</span>
                          <input value={s.title} maxLength={s.type === "session" ? 110 : 70} onChange={(e) => upd(i, { title: e.target.value })} disabled={locked} />
                        </label>
                        {g.event && s.type !== "session" && (
                          <label className="field wide">
                            <span>Who's speaking (name strap)</span>
                            <select value={s.speaker || ""} onChange={(e) => upd(i, { speaker: e.target.value })} disabled={locked}>
                              <option value="">No name strap</option>
                              {g.event.people.map((x) => <option key={x} value={x}>{x}</option>)}
                            </select>
                          </label>
                        )}
                        {["hero", "merge", "speed", "session", "slide"].includes(s.type) && (
                          <label className="field wide">
                            <span>Line under it</span>
                            <input value={s.sub} maxLength={70} onChange={(e) => upd(i, { sub: e.target.value })} disabled={locked} />
                          </label>
                        )}
                        {s.type === "merge" && (
                          <>
                            <label className="field"><span>How many versions</span><input type="number" min="2" max="7" value={s.count} onChange={(e) => upd(i, { count: Number(e.target.value) })} disabled={locked} /></label>
                            <label className="field"><span>They become</span><input value={s.result} maxLength={50} onChange={(e) => upd(i, { result: e.target.value })} disabled={locked} /></label>
                          </>
                        )}
                        {s.type === "orbit" && (
                          <label className="field"><span>In the middle</span><input value={s.center} maxLength={14} onChange={(e) => upd(i, { center: e.target.value })} disabled={locked} /></label>
                        )}
                        {s.type === "counter" && (
                          <>
                            <label className="field"><span>Number</span><input type="number" value={s.value} onChange={(e) => upd(i, { value: Number(e.target.value) })} disabled={locked} /></label>
                            <label className="field narrow"><span>Before</span><input value={s.prefix} maxLength={4} placeholder="$" onChange={(e) => upd(i, { prefix: e.target.value })} disabled={locked} /></label>
                            <label className="field narrow"><span>After</span><input value={s.suffix} maxLength={6} placeholder="%" onChange={(e) => upd(i, { suffix: e.target.value })} disabled={locked} /></label>
                            <label className="field"><span>Under the number</span><input value={s.label} maxLength={30} onChange={(e) => upd(i, { label: e.target.value })} disabled={locked} /></label>
                            <label className="field wide"><span>Takeaway</span><input value={s.highlight} maxLength={40} onChange={(e) => upd(i, { highlight: e.target.value })} disabled={locked} /></label>
                          </>
                        )}
                        {s.type === "features" && (
                          <label className="field wide"><span>Built on (the bar at the bottom)</span><input value={s.footer} maxLength={40} onChange={(e) => upd(i, { footer: e.target.value })} disabled={locked} /></label>
                        )}
                        {["merge", "counter", "features"].includes(s.type) && (
                          <label className="field">
                            <span>{s.type === "merge" ? "Come together at (s)" : s.type === "counter" ? "Count up at (s)" : "Bar appears at (s)"}</span>
                            <input type="number" step="0.1" value={s.at ?? ""} placeholder="auto" onChange={(e) => upd(i, { at: e.target.value === "" ? null : Number(e.target.value) })} disabled={locked} />
                          </label>
                        )}
                      </div>
                      {s.type === "slide" && (() => {
                        const lay = s.layout || "bullets", max = SLIDE_ITEMS[lay] ?? 5;
                        const updIt = (j, patch) => upd(i, { items: s.items.map((x, k) => (k === j ? { ...x, ...patch } : x)) });
                        return (
                          <div className="sgitems sgbeats">
                            <div className="sggrid">
                              <label className="field">
                                <span>Layout</span>
                                <select value={lay} onChange={(e) => upd(i, { layout: e.target.value })} disabled={locked}>
                                  {Object.entries(SLIDE_LAYOUTS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                                </select>
                              </label>
                              {lay === "hero" && (
                                <label className="field"><span>Icon</span>
                                  <select value={s.icon || "bulb"} onChange={(e) => upd(i, { icon: e.target.value })} disabled={locked}>{BEAT_ICONS.map((v) => <option key={v} value={v}>{v}</option>)}</select>
                                </label>
                              )}
                              {usesSide(lay) && <label className="field"><span>Left column</span><input value={s.left || ""} maxLength={30} placeholder={lay === "analysis" ? "Pros" : "This"} onChange={(e) => upd(i, { left: e.target.value })} disabled={locked} /></label>}
                              {usesSide(lay) && <label className="field"><span>Right column</span><input value={s.right || ""} maxLength={30} placeholder={lay === "analysis" ? "Cons" : "That"} onChange={(e) => upd(i, { right: e.target.value })} disabled={locked} /></label>}
                              {usesValue(lay) && <label className="field narrow"><span>Before numbers</span><input value={s.prefix || ""} maxLength={4} placeholder="$" onChange={(e) => upd(i, { prefix: e.target.value })} disabled={locked} /></label>}
                              {usesValue(lay) && <label className="field narrow"><span>After numbers</span><input value={s.suffix || ""} maxLength={6} placeholder="%" onChange={(e) => upd(i, { suffix: e.target.value })} disabled={locked} /></label>}
                              {lay === "options" && (
                                <label className="field"><span>Answer shown at (s)</span><input type="number" step="0.1" value={s.at ?? ""} placeholder="after the last choice" onChange={(e) => upd(i, { at: e.target.value === "" ? null : Number(e.target.value) })} disabled={locked} /></label>
                              )}
                            </div>
                            {max > 0 && <span className="sgitemshead">{lay === "quote" ? "The quote (its words appear as they are said)" : "Items, in the order they come in (each at the second it is said)"}</span>}
                            {max > 0 && s.items.slice(0, max).map((it, j) => (
                              <div key={j} className="sgbeat">
                                <input className="sgat" type="number" step="0.1" value={it.at ?? ""} placeholder="auto" title="When it comes in (seconds)" onChange={(e) => updIt(j, { at: e.target.value === "" ? null : Number(e.target.value) })} disabled={locked} />
                                {lay === "options" && <label className="sgradio" title="The answer"><input type="radio" name={`ans-${i}`} checked={!!it.on} onChange={() => upd(i, { items: s.items.map((x, k) => ({ ...x, on: k === j })) })} disabled={locked} /> answer</label>}
                                {usesSide(lay) && <button className={`sgok ${it.ok ? "yes" : "no"}`} onClick={() => updIt(j, { ok: !it.ok })} disabled={locked} title="Which column">{it.ok ? "Left" : "Right"}</button>}
                                {usesValue(lay) && <input className="sgnum" type="number" value={it.value ?? 0} onChange={(e) => updIt(j, { value: Number(e.target.value) })} disabled={locked} title="The number" />}
                                <input value={it.text} maxLength={90} placeholder={lay === "quote" ? "Their words" : "Text"} onChange={(e) => updIt(j, { text: e.target.value })} disabled={locked} />
                                {lay === "bullets" && <input value={it.sub || ""} maxLength={50} placeholder="Small line (optional)" onChange={(e) => updIt(j, { sub: e.target.value })} disabled={locked} />}
                                {usesIcon(lay) && <select value={it.icon || "star"} onChange={(e) => updIt(j, { icon: e.target.value })} disabled={locked} title="Icon">{BEAT_ICONS.map((v) => <option key={v} value={v}>{v}</option>)}</select>}
                                <button className="iconbtn danger" onClick={() => upd(i, { items: s.items.filter((_, k) => k !== j) })} disabled={locked} title="Remove"><Icon name="trash" /></button>
                              </div>
                            ))}
                            {s.items.length < max && (
                              <button className="ghost sm" onClick={() => { const last = s.items[s.items.length - 1]; upd(i, { items: [...s.items, { text: "", sub: "", ok: true, on: false, value: 0, icon: "star", at: +Math.min(end(i) - 0.5, (last?.at ?? s.start) + 1.5).toFixed(1) }] }); }} disabled={locked}><Icon name="plus" /> Add an item</button>
                            )}
                          </div>
                        );
                      })()}
                      {s.type === "live" && (
                        <div className="sgitems sgbeats">
                          <span className="sgitemshead">Graphics, in the order they come in (each at the second its word is said)</span>
                          {(s.beats || []).map((b, j) => {
                            const updBeat = (patch) => upd(i, { beats: s.beats.map((x, k) => (k === j ? { ...x, ...patch } : x)) });
                            return (
                              <div key={j} className="sgbeat">
                                <input className="sgat" type="number" step="0.1" value={b.at} title="When it comes in (seconds)" onChange={(e) => updBeat({ at: Number(e.target.value) })} disabled={locked} />
                                <select value={b.kind} onChange={(e) => updBeat({ kind: e.target.value })} disabled={locked} title="What it is">
                                  {Object.entries(BEAT_KINDS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                                </select>
                                {b.kind === "stat" && <input className="sgnum" type="number" value={b.value} onChange={(e) => updBeat({ value: Number(e.target.value) })} disabled={locked} title="The number" />}
                                {b.kind === "stat" && <input className="sgfix" value={b.prefix} maxLength={4} placeholder="$" onChange={(e) => updBeat({ prefix: e.target.value })} disabled={locked} title="Before the number" />}
                                {b.kind === "stat" && <input className="sgfix" value={b.suffix} maxLength={8} placeholder="%" onChange={(e) => updBeat({ suffix: e.target.value })} disabled={locked} title="After the number" />}
                                <input value={b.text} maxLength={60} placeholder={b.kind === "stat" ? "Label" : b.kind === "vs" ? "This" : "Text"} onChange={(e) => updBeat({ text: e.target.value })} disabled={locked} />
                                {["word", "vs"].includes(b.kind) && <input value={b.sub} maxLength={60} placeholder={b.kind === "vs" ? "That" : "Small line (optional)"} onChange={(e) => updBeat({ sub: e.target.value })} disabled={locked} />}
                                {["list", "icon"].includes(b.kind) && (
                                  <select value={b.icon || "star"} onChange={(e) => updBeat({ icon: e.target.value })} disabled={locked} title="Icon">
                                    {BEAT_ICONS.map((v) => <option key={v} value={v}>{v}</option>)}
                                  </select>
                                )}
                                <button className="iconbtn danger" onClick={() => upd(i, { beats: s.beats.filter((_, k) => k !== j) })} disabled={locked} title="Remove"><Icon name="trash" /></button>
                              </div>
                            );
                          })}
                          {(s.beats || []).length < 8 && (
                            <button className="ghost sm" onClick={() => { const last = s.beats?.[s.beats.length - 1]; upd(i, { beats: [...(s.beats || []), blankBeat(+(Math.min(end(i) - 0.5, (last?.at ?? s.start) + 1.5)).toFixed(1))] }); }} disabled={locked}><Icon name="plus" /> Add a graphic</button>
                          )}
                        </div>
                      )}
                      {ITEM_TYPES[s.type] && (
                        <div className="sgitems">
                          <span className="sgitemshead">{s.type === "checklist" ? "Rows (✓ or ✗)" : s.type === "orbit" ? "Words around it" : s.type === "features" ? "The two capabilities" : "Cards"}</span>
                          {s.items.map((it, j) => (
                            <div key={j} className="sgitem">
                              {s.type === "checklist" && (
                                <button className={`sgok ${it.ok ? "yes" : "no"}`} onClick={() => updItem(i, j, { ok: !it.ok })} disabled={locked} title="Switch ✓ / ✗">{it.ok ? "✓" : "✗"}</button>
                              )}
                              <input value={it.text} maxLength={50} placeholder="Text" onChange={(e) => updItem(i, j, { text: e.target.value })} disabled={locked} />
                              {["checklist", "features"].includes(s.type) && (
                                <input value={it.sub} maxLength={50} placeholder={s.type === "checklist" ? "Small note" : "Line under it"} onChange={(e) => updItem(i, j, { sub: e.target.value })} disabled={locked} />
                              )}
                              {s.type !== "orbit" && (
                                <input className="sgat" type="number" step="0.1" value={it.at ?? ""} placeholder="at (s)" title="When it appears (seconds); empty: spread out" onChange={(e) => updItem(i, j, { at: e.target.value === "" ? null : Number(e.target.value) })} disabled={locked} />
                              )}
                              <button className="iconbtn danger" onClick={() => upd(i, { items: s.items.filter((_, k) => k !== j) })} disabled={locked} title="Remove"><Icon name="trash" /></button>
                            </div>
                          ))}
                          {s.items.length < ITEM_TYPES[s.type] && (
                            <button className="ghost sm" onClick={() => upd(i, { items: [...s.items, { text: "", sub: "", ok: true, at: null }] })} disabled={locked}><Icon name="plus" /> Add</button>
                          )}
                        </div>
                      )}
                      <div className="row">
                        <span className="grow" />
                        <button className="ghost sm danger" onClick={() => { setScenes(scenes.filter((_, k) => k !== i)); setOpen(-1); }} disabled={locked || scenes.length < 2}><Icon name="trash" /> Delete scene</button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <section className="card chstep">
        <div className="chstephead">
          <h3><span className="snum">2</span> Layout</h3>
          <div className="seg sgaspect" role="radiogroup" aria-label="Video shape">
            {[["9:16", "9:16 Portrait", "Phones: Shorts, Reels, TikTok"], ["16:9", "16:9 Landscape", "YouTube, slides, screens"]].map(([v, l, h]) => (
              <button key={v} role="radio" aria-checked={(g.aspect || "9:16") === v} className={(g.aspect || "9:16") === v ? "on" : ""} onClick={() => setAspect(v)} disabled={locked} title={h}>{l}</button>
            ))}
          </div>
        </div>
        <LayoutPicker id={id} layout={g.layout} onLayout={setLayout} place={{ pip: g.pip, cut: g.cut }} onPlace={setPlace} aspect={g.aspect} srcUrl={g.source?.url || ""}
          locked={locked} concatInstalled={g.concatInstalled} concatModels={g.concatModels} />
      </section>

      <section className="card chstep">
        <div className="chstephead">
          <h3><span className="snum">3</span> Preview, then make it</h3>
          <span className="hint">The preview is quick and small (540p, 15 fps). The final video is {g.aspect === "16:9" ? "1920×1080" : "1080×1920"} at 30 fps.</span>
        </div>
        <div className="sgopts">
          <div className="sgoptgroup">
            <div className="sgoptlabel">In the video</div>
            {g.source?.kind === "short" && [["opener", "The Short's intro"], ["closer", "The Short's outro"]].map(([k, name]) => (
              <Opt key={k} on={g.bookends?.[k] !== false} disabled={locked} onChange={(v) => setBookends({ [k]: v })} name={name}
                desc={k === "opener" ? "The made Short's own intro cards, as they are, before the graphics." : "The made Short's own outro cards, as they are, at the end."} />
            ))}
            {g.source?.kind !== "short" && [["opener", "Opener"], ["closer", "Closer"]].map(([k, name]) => {
              const t = g.bookendText?.[k] || {};
              return (
                <Opt key={k} on={g.bookends?.[k] !== false} disabled={locked} onChange={(v) => setBookends({ [k]: v })} name={name}
                  desc={`${k === "opener" ? "3.5 s before the video" : "3 s at the end"}: ${[t.logo && (k === "opener" ? "event logo" : "end logo"), t.kicker, t.title && `"${t.title}"`, t.sub].filter(Boolean).join(" · ")}`} />
              );
            })}
            {g.source?.kind !== "short" && <Opt on={!!g.show?.speakers} disabled={locked} onChange={(v) => setShow({ speakers: v })} name="Speakers card" desc="The speakers' photos and names on the event intro. Off: just the event logo, date and session title." />}
            <Opt on={g.show?.straps !== false} disabled={locked} onChange={(v) => setShow({ straps: v })} name="Name straps" desc="Who's speaking, at the bottom; it changes when the speaker does." />
            <Opt on={!!g.show?.hyperframes} disabled={locked || !g.hyperframes} onChange={(v) => setShow({ hyperframes: v })} name="HyperFrames quotes (trial)"
              desc={g.hyperframes ? "Quote slides made as web pages and rendered by HyperFrames (smoother motion, real fonts); every other slide is drawn as before." : "HyperFrames is not installed: run npm install."} />
            {g.source?.kind !== "short" && <p className="hint">The opener's and closer's words and logos come from the Style step.</p>}
          </div>
          <div className="sgoptgroup">
            <div className="sgoptlabel">Sound</div>
            <Opt on={!!g.fx?.voice} disabled={locked || !g.concatInstalled} onChange={(v) => setFx({ voice: v })} name="Clean the voice" desc="Concat takes out background noise, makes the voice clearer and evens out the loudness." />
            {g.needsConcat && <p className="hint">{g.layout === "cutout" && g.fx?.voice ? "The cut-out and the clean voice" : g.layout === "cutout" ? "The cut-out" : "The clean voice"} need Concat, so Concat makes this video (a little slower).</p>}
            {!g.concatInstalled && <p className="hint">Install Concat (free, offline) for the clean voice and to fine-tune by hand: concatapp.com.</p>}
          </div>
        </div>

        <div className="sgactions">
          <button className="ghost" onClick={() => make(true)} disabled={g.stale || locked || !scenes.length || !p.videoOk}>
            <Icon name="play" /> {busy === "preview" ? "Making preview…" : "Make a preview"}
          </button>
          <button onClick={() => make(false)} disabled={g.stale || locked || !scenes.length || !p.videoOk}>
            <Icon name="download" /> {busy === "final" ? "Making the video…" : "Make the final video"}
          </button>
          <span className="grow" />
          {(busy === "preview" || busy === "final" || busy === "concat") && <button className="ghost sm danger" onClick={stop}>Stop</button>}
          <button className="ghost" onClick={toConcat} disabled={g.stale || locked || !scenes.length || !p.videoOk || !g.concatInstalled} title={g.concatInstalled ? "The same layout as an editable Concat project (scenes, speaker and captions on their own lanes), to fine-tune and export there" : "Install Concat (free, concatapp.com) to use this"}>
            <Icon name="film" /> {busy === "concat" ? "Building for Concat…" : "Open in Concat"}
          </button>
        </div>
        <p className="hint sgacthint">Open in Concat: the same video as an editable project, to fine-tune by hand.</p>
        {(busy === "preview" || busy === "final" || busy === "concat") && job && <JobStatus job={job} />}

        {(latest || g.concat?.length > 0) && (
          <div className="sgout">
            {latest ? (
              <div className="sgplaying">
                <video ref={playerRef} key={shown.file} src={`${g.base}${shown.file}`} controls playsInline onPlay={() => setIsPlaying(true)} onPause={() => setIsPlaying(false)} onEnded={() => setIsPlaying(false)} onEmptied={() => setIsPlaying(false)} />
                <small className="muted">{shown.preview ? "Preview" : "Final"} · {LAYOUT_INFO[shown.layout]?.label || shown.layout} · {new Date(shown.createdAt).toLocaleString()}</small>
              </div>
            ) : <div />}
            <div className="sglist">
              {latest && (
                <>
                  <div className="sgoptlabel">Your videos ({g.renders.length})</div>
                  {g.renders.map((r) => (
                    <div key={r.id} className={`sgrender click ${r.id === shown.id ? "on" : ""}`} role="button" tabIndex={0} title={r.id === shown.id && isPlaying ? "Pause" : "Play this video in the player"}
                      onClick={(e) => { if (!e.target.closest("a, button")) play(r); }} onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) { e.preventDefault(); play(r); } }}>
                      {(() => { const on = r.id === shown.id && isPlaying; return (
                        <button className={`iconbtn ${on ? "playing" : ""}`} onClick={() => play(r)} title={on ? "Pause" : "Play this video in the player"} aria-label={on ? "Pause" : "Play this video"}><Icon name={on ? "pause" : "play"} /></button>
                      ); })()}
                      <span className={`sgtag ${r.preview ? "" : "final"}`}>{r.preview ? "Preview" : "Final"}</span>
                      <span className="sgrname">{LAYOUT_INFO[r.layout]?.label || r.layout} · {r.aspect || "9:16"}{r.from && <small className="muted"> · {r.from}</small>}</span>
                      <small className="muted">{new Date(r.createdAt).toLocaleString()}</small>
                      <a className="iconbtn" href={`${g.base}${r.file}`} download title="Download"><Icon name="download" /></a>
                      <button className="iconbtn danger" onClick={() => delRender(r)} disabled={locked} title="Delete"><Icon name="trash" /></button>
                    </div>
                  ))}
                </>
              )}
              {g.concat?.length > 0 && (
                <>
                  <div className="sgoptlabel">Concat projects</div>
                  {g.concat.slice(0, 5).map((c) => (
                    <div key={c.id} className="sgrender">
                      <span className="iconbtn" aria-hidden="true"><Icon name="film" /></span>
                      <span className="sgtag">Concat</span>
                      <span className="sgrname">{LAYOUT_INFO[c.layout]?.label || c.layout}</span>
                      <small className="muted">{new Date(c.createdAt).toLocaleString()}</small>
                      <button className="ghost sm" onClick={() => api.post(`/api/signals1/${id}/graphic/concat/${c.id}/open`, {}).catch((e) => setError(e.message))}>Open</button>
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
