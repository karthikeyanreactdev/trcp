// Shorts v5 · Graphic video: the talk as animated scenes. The AI plans the scenes from the
// transcript (templates: hero, cards, merge, orbit, checklist, counter, speed, features); you
// edit them, pick a layout (graphics only, corner inset, split screen), make a quick preview,
// then the final video. Everything is saved in the project (graphic/).
import { useEffect, useRef, useState } from "react";
import { api, fmt, waitForJob } from "./api.js";
import Icon from "./Icon.jsx";
import { EnginePicker, JobStatus } from "./App.jsx";
import "./graphic5.css";

const TYPE_INFO = {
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
const LAYOUT_INFO = {
  graphics: { label: "Graphics only", hint: "Full-screen scenes, the speaker's voice" },
  inset: { label: "Corner inset", hint: "Scenes full screen, the speaker in a corner" },
  split: { label: "Split screen", hint: "Speaker on top, scenes below" },
  custom: { label: "Your own", hint: "Put the video where you want, any size and shape" },
  cutout: { label: "Speaker cut-out", hint: "The speaker without their background, in front of the scenes (made by Concat)" },
};
const PIP_SHAPES = { rounded: ["Rounded", 1], circle: ["Circle", 1], square: ["Square", 1], wide: ["Wide 16:9", 16 / 9], tall: ["Tall 3:4", 3 / 4] };
const PIP_PRESETS = {
  "Top right": { x: 0.92, y: 0.04 }, "Top left": { x: 0.08, y: 0.04 }, "Middle": { x: 0.5, y: 0.5 },
  "Bottom right": { x: 0.92, y: 0.86 }, "Bottom left": { x: 0.08, y: 0.86 },
};

// A live picture of "Your own": the phone frame with the speaker's video placed and cropped as
// it will be in the video (same maths as the server's pipCrop).
function PipPreview({ id, pip, cutout = false, src = "" }) {
  const [nat, setNat] = useState(null);
  const PW = 216, PH = 384;
  const aspect = PIP_SHAPES[pip.shape]?.[1] || 1;
  const bw = PW * pip.size, bh = bw / aspect;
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
    <div className="g5pipphone" style={{ width: PW, height: PH }}>
      <span className="g5gfx"><i /><i /><i /></span>
      <div className={`g5pipbox${cutout ? " g5cutbox" : ""}`} style={{ left, top, width: bw, height: bh, borderRadius: cutout ? 0 : radius, outline: pip.border && !cutout ? "2px solid #fff" : "none" }}>
        <video key={src || "whole"} src={`${src || `/api/shorts5/${id}/video`}#t=${src ? 5 : 20}`} muted playsInline preload="metadata" style={vid || { width: "100%" }}
          onLoadedMetadata={(e) => setNat({ w: e.target.videoWidth, h: e.target.videoHeight })}
          onMouseEnter={(e) => e.target.play().catch(() => {})} onMouseLeave={(e) => e.target.pause()} />
      </div>
    </div>
  );
}
const ITEM_TYPES = { cards: 4, orbit: 6, checklist: 4, features: 2 };
const blankScene = (start) => ({ type: "cards", start, kicker: "", title: "New scene", sub: "", items: [{ text: "First point", sub: "", ok: true, at: null }], count: 5, result: "", center: "", value: 0, prefix: "", suffix: "", label: "", highlight: "", footer: "", at: null });

function LayoutThumb({ kind }) {
  return (
    <span className={`g5thumb g5thumb-${kind}`} aria-hidden="true">
      {kind === "split" && <span className="g5face" />}
      <span className="g5gfx"><i /><i /><i /></span>
      {kind === "inset" && <span className="g5face g5corner" />}
      {kind === "custom" && <span className="g5face g5free" />}
      {kind === "cutout" && <span className="g5cut" />}
    </span>
  );
}

export function GraphicVideo5({ id, p, cfg, setCfg, engines, ollama, setError, setNotice, outerBusy }) {
  const [g, setG] = useState(null);
  const [busy, setBusy] = useState("");
  const [job, setJob] = useState(null);
  const [open, setOpen] = useState(0);
  const [saved, setSaved] = useState("saved");
  const timer = useRef(null);
  const pending = useRef(null);
  const pipTimer = useRef(null);

  const load = () => api.get(`/api/shorts5/${id}/graphic`).then(setG).catch((e) => setError(e.message));
  useEffect(() => {
    load();
  }, [id]);

  // edits are saved a moment after you stop typing
  const save = async (body) => {
    setSaved("saving");
    try {
      const r = await api.put(`/api/shorts5/${id}/graphic`, body);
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
  const setSource = async (source) => {
    if (source === (g.source?.choice || "clips")) return;
    if (g.scenes?.length && !confirm("The scenes are timed to the video they were planned for. Switch, and plan the scenes again?")) return;
    try {
      setError("");
      const r = await api.put(`/api/shorts5/${id}/graphic`, { source });
      setG((cur) => ({ ...cur, ...r }));
    } catch (e) {
      setError(e.message);
    }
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
  const plan = () => {
    if (g?.scenes?.length && !confirm("Replace your scenes with a new plan from the AI?")) return;
    run("plan", `/api/shorts5/${id}/graphic/plan`, { engine: cfg.engine, ollamaModel: cfg.ollamaModel }, (r) => {
      setOpen(0);
      setNotice(`The AI planned ${r?.scenes?.length || 0} scenes. Check the words, then make a preview.`);
    });
  };
  const make = (preview) => run(preview ? "preview" : "final", `/api/shorts5/${id}/graphic/render`, { layout: g.layout, preview }, () => setNotice(preview ? "Preview ready: it plays below." : "Your graphic video is ready."));
  const toConcat = () => run("concat", `/api/shorts5/${id}/graphic/concat`, {}, () => setNotice("Opened in Concat: edit it there, then export from Concat."));
  const stop = () => job?.id && api.post(`/api/jobs/${job.id}/stop`, {}).catch(() => {});
  const delRender = async (r) => {
    if (!confirm("Delete this video?")) return;
    try {
      setG({ ...g, ...(await api.del(`/api/shorts5/${id}/graphic/renders/${r.id}`)) });
    } catch (e) {
      setError(e.message);
    }
  };

  const addIntro = async () => {
    setBusy("intro");
    try {
      setG(await api.post(`/api/shorts5/${id}/graphic/session`, {}));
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
  const locked = !!busy || !!outerBusy;
  const upd = (i, patch) => setScenes(scenes.map((s, k) => (k === i ? { ...s, ...patch } : s)));
  const updItem = (i, j, patch) => upd(i, { items: scenes[i].items.map((it, k) => (k === j ? { ...it, ...patch } : it)) });
  const end = (i) => (i < scenes.length - 1 ? scenes[i + 1].start : g.source?.duration || g.duration || p.duration);

  return (
    <div className="g5">
      <section className="card chstep">
        <div className="chstephead">
          <h3><span className="snum">1</span> Scenes from the talk</h3>
          <span className="hint">The AI reads the transcript and turns each key point into an animated scene, timed to when it's said.</span>
        </div>
        {!p.transcript && <p className="hint warn">Add the transcript in step 1 (Source) first.</p>}
        <div className="g5source">
          <span className="lbl">Made from</span>
          <div className="seg">
            <button className={g.source?.choice !== "whole" ? "on" : ""} disabled={locked || !g.source?.clips} onClick={() => setSource("clips")}>
              Your Short's clips{g.source?.clips ? ` (${g.source.clips} · ${Math.round(g.source.kind === "clips" ? g.source.duration : 0)} s)` : ""}
            </button>
            <button className={g.source?.choice === "whole" ? "on" : ""} disabled={locked} onClick={() => setSource("whole")}>The whole talk</button>
          </div>
          <span className="hint">{g.source?.clips
            ? g.source.kind === "clips" ? "The clips you picked for the Short, cut clean from the talk (without the Short's cards and captions) and played back to back." : "Every minute of the talk."
            : "Make the Short's clips first (Clips step) to make a Graphic video of just those; until then it uses the whole talk."}</span>
        </div>
        {g.stale && <p className="hint warn">These scenes were planned for {g.source?.kind === "clips" ? "the whole talk (or other clips)" : "the Short's clips"}. Plan the scenes again.</p>}
        {g.event ? (
          <div className="g5event">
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
        <EnginePicker cfg={cfg} setCfg={setCfg} engines={engines} ollama={ollama} meta={{}} exclude={["chat"]} />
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
          <ol className="g5scenes">
            {scenes.map((s, i) => {
              const info = TYPE_INFO[s.type] || TYPE_INFO.hero;
              const isOpen = open === i;
              return (
                <li key={i} className={`g5scene${isOpen ? " open" : ""}`}>
                  <button className="g5scenehead" onClick={() => setOpen(isOpen ? -1 : i)} aria-expanded={isOpen}>
                    <span className="g5time">{fmt(s.start).slice(3)}–{fmt(end(i)).slice(3)}</span>
                    <span className={`g5type t-${s.type}`}>{info.label}</span>
                    <span className="g5title">{s.title || s.kicker || s.items?.[0]?.text || "(no text)"}</span>
                    <Icon name={isOpen ? "x" : "edit"} size={14} />
                  </button>
                  {isOpen && (
                    <div className="g5edit">
                      <div className="g5grid">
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
                        {["hero", "merge", "speed", "session"].includes(s.type) && (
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
                      {ITEM_TYPES[s.type] && (
                        <div className="g5items">
                          <span className="g5itemshead">{s.type === "checklist" ? "Rows (✓ or ✗)" : s.type === "orbit" ? "Words around it" : s.type === "features" ? "The two capabilities" : "Cards"}</span>
                          {s.items.map((it, j) => (
                            <div key={j} className="g5item">
                              {s.type === "checklist" && (
                                <button className={`g5ok ${it.ok ? "yes" : "no"}`} onClick={() => updItem(i, j, { ok: !it.ok })} disabled={locked} title="Switch ✓ / ✗">{it.ok ? "✓" : "✗"}</button>
                              )}
                              <input value={it.text} maxLength={50} placeholder="Text" onChange={(e) => updItem(i, j, { text: e.target.value })} disabled={locked} />
                              {["checklist", "features"].includes(s.type) && (
                                <input value={it.sub} maxLength={50} placeholder={s.type === "checklist" ? "Small note" : "Line under it"} onChange={(e) => updItem(i, j, { sub: e.target.value })} disabled={locked} />
                              )}
                              {s.type !== "orbit" && (
                                <input className="g5at" type="number" step="0.1" value={it.at ?? ""} placeholder="at (s)" title="When it appears (seconds); empty: spread out" onChange={(e) => updItem(i, j, { at: e.target.value === "" ? null : Number(e.target.value) })} disabled={locked} />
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
        </div>
        <div className="g5layouts" role="radiogroup">
          {Object.entries(LAYOUT_INFO).map(([v, l]) => (
            <button key={v} role="radio" aria-checked={g.layout === v} className={`g5layout${g.layout === v ? " on" : ""}`} onClick={() => setLayout(v)} disabled={locked}>
              <LayoutThumb kind={v} />
              <b>{l.label}</b>
              <small>{l.hint}</small>
            </button>
          ))}
        </div>
        {(g.layout === "custom" || g.layout === "cutout") && (() => {
          const key = g.layout === "custom" ? "pip" : "cut";
          const pl = g[key];
          const setPip = (patch) => setPlace(key, patch);
          if (!pl) return null;
          return (
          <div className="g5pip">
            <PipPreview id={id} pip={pl} cutout={key === "cut"} src={g.source?.file ? g.base + g.source.file : ""} />
            <div className="g5pipctl">
              {key === "cut" && (
                <p className={`hint${g.concatInstalled && g.concatModels?.cutout ? "" : " warn"}`}>
                  {!g.concatInstalled
                    ? "Needs Concat (free, concatapp.com)."
                    : g.concatModels?.cutout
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
              {[
                ["size", "Size", 0.15, 1, (v) => `${Math.round(v * 100)}% of the width`],
                ["x", "Left ↔ right", 0, 1, (v) => `${Math.round(v * 100)}%`],
                ["y", "Top ↕ bottom", 0, 1, (v) => `${Math.round(v * 100)}%`],
                ["zoom", "Zoom into the video", 1, 3, (v) => `${v.toFixed(1)}×`],
                ["focusX", "Aim left ↔ right", 0, 1, (v) => `${Math.round(v * 100)}%`],
                ["focusY", "Aim up ↕ down", 0, 1, (v) => `${Math.round(v * 100)}%`],
              ].map(([k, label, min, max, show]) => (
                <label key={k} className="field g5slider">
                  <span>{label} <em>{show(pl[k])}</em></span>
                  <input type="range" min={min} max={max} step="0.01" value={pl[k]} onChange={(e) => setPip({ [k]: Number(e.target.value) })} disabled={locked} />
                </label>
              ))}
              {key === "pip" && (
                <label className="row">
                  <input type="checkbox" checked={pl.border} onChange={(e) => setPip({ border: e.target.checked })} disabled={locked} /> White edge
                </label>
              )}
              <span className="hint">Hover the picture to play the video. Make a preview to see it with the scenes.</span>
            </div>
          </div>
          );
        })()}
      </section>

      <section className="card chstep">
        <div className="chstephead">
          <h3><span className="snum">3</span> Preview, then make it</h3>
          <span className="hint">The preview is quick and small (540p, 15 fps). The final video is 1080×1920 at 30 fps.</span>
        </div>
        <label className="row g5fx">
          <input type="checkbox" checked={!!g.fx?.voice} onChange={(e) => setFx({ voice: e.target.checked })} disabled={locked || !g.concatInstalled} />
          <span>
            <b>Clean the voice</b> <span className="muted">— Concat takes out background noise, makes the voice clearer and evens out the loudness. (Opened in Concat, its AI voice isolation also separates the speech from the hall.)</span>
          </span>
        </label>
        {g.needsConcat && <p className="hint">{g.layout === "cutout" && g.fx?.voice ? "The cut-out and the clean voice" : g.layout === "cutout" ? "The cut-out" : "The clean voice"} need Concat, so Concat makes this video (a little slower).</p>}
        <div className="row wrap">
          <button className="ghost" onClick={() => make(true)} disabled={locked || !scenes.length || !p.videoOk}>
            <Icon name="play" /> {busy === "preview" ? "Making preview…" : "Make a preview"}
          </button>
          <button onClick={() => make(false)} disabled={locked || !scenes.length || !p.videoOk}>
            <Icon name="download" /> {busy === "final" ? "Making the video…" : "Make the final video"}
          </button>
          <button className="ghost" onClick={toConcat} disabled={locked || !scenes.length || !p.videoOk || !g.concatInstalled} title={g.concatInstalled ? "Build an editable Concat project (scenes, speaker, captions on their own lanes) and open it" : "Install Concat (free, concatapp.com) to use this"}>
            <Icon name="film" /> {busy === "concat" ? "Building for Concat…" : "Open in Concat"}
          </button>
          {(busy === "preview" || busy === "final" || busy === "concat") && <button className="ghost sm danger" onClick={stop}>Stop</button>}
        </div>
        <p className="hint">
          {g.concatInstalled
            ? "Open in Concat: the same layout as an editable project in Concat (free, works offline): the scenes, the speaker's video and every caption on their own lanes, to fine-tune and export there."
            : "Install Concat (free, open source, offline) to fine-tune the video by hand: concatapp.com."}
        </p>
        {(busy === "preview" || busy === "final" || busy === "concat") && job && <JobStatus job={job} />}
        {g.concat?.length > 0 && (
          <div className="g5renders g5concat">
            {g.concat.slice(0, 5).map((c) => (
              <div key={c.id} className="g5render">
                <span className="pill">Concat</span>
                <span className="grow">{LAYOUT_INFO[c.layout]?.label || c.layout}</span>
                <span className="muted">{new Date(c.createdAt).toLocaleString()}</span>
                <button className="ghost sm" onClick={() => api.post(`/api/shorts5/${id}/graphic/concat/${c.id}/open`, {}).catch((e) => setError(e.message))}>Open</button>
              </div>
            ))}
          </div>
        )}
        {latest && (
          <div className="g5player">
            <video key={latest.file} src={`${g.base}${latest.file}`} controls playsInline />
            <div className="g5renders">
              {(g.renders || []).map((r) => (
                <div key={r.id} className="g5render">
                  <span className={`pill ${r.preview ? "" : "ok"}`}>{r.preview ? "Preview" : "Final"}</span>
                  <span>{LAYOUT_INFO[r.layout]?.label || r.layout}</span>
                  <small className="muted">{new Date(r.createdAt).toLocaleString()}</small>
                  <span className="grow" />
                  <a className="btn ghost sm" href={`${g.base}${r.file}`} download><Icon name="download" /></a>
                  <button className="iconbtn danger" onClick={() => delRender(r)} disabled={locked} title="Delete"><Icon name="trash" /></button>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
