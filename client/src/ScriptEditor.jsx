import { useEffect, useMemo, useRef, useState } from "react";
import { api, fmt, parseTs } from "./api.js";
import Icon from "./Icon.jsx";
import { JobStatus, WPS, words } from "./App.jsx";

const QUICK = [
  "Make it shorter",
  "Make it longer with more detail",
  "More dramatic and exciting",
  "Simpler, everyday words",
  "Connect it smoothly to the previous scene",
  "Remove copied dialogue and wrong words",
];

function clipsToText(clips) {
  return (clips || []).map((c) => `${fmt(c.start)}-${fmt(c.end)}`).join(", ");
}
function textToClips(t) {
  return t
    .split(/[,\n]/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const [a, b] = p.split("-");
      return { start: parseTs(a), end: parseTs(b) };
    })
    .filter((c) => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start);
}

export function ScriptEditor({ script, setScript, undo, canUndo, estSeconds, target, speed, wps = WPS, movieDuration, ai, busy, runJob, job, setError }) {
  const [aiAt, setAiAt] = useState(null); // index of the scene the AI is working on
  const [proposal, setProposal] = useState(null); // { index, scene, isNew }
  const [openTools, setOpenTools] = useState(null); // index with the rewrite panel open
  const [inserting, setInserting] = useState(null); // index to insert at, with "write with AI" box open
  const [finding, setFinding] = useState(false);
  const n = script.scenes.length;
  const diff = estSeconds - target;
  const secs = (t) => Math.round(words(t) / wps / (1 + speed / 100));

  // Proposals refer to positions; drop them when scenes are added, removed or moved.
  useEffect(() => setProposal(null), [n]);

  const update = (patch) => setScript({ ...script, ...patch });
  const setScenes = (scenes) => update({ scenes });
  const updScene = (i, patch, undoable = true) =>
    setScript({ ...script, scenes: script.scenes.map((s, k) => (k === i ? { ...s, ...patch } : s)) }, { undoable });
  const move = (i, d) => {
    const scenes = [...script.scenes];
    [scenes[i], scenes[i + d]] = [scenes[i + d], scenes[i]];
    setScenes(scenes);
  };
  const remove = (i) => setScenes(script.scenes.filter((_, k) => k !== i));
  const insertBlank = (i) => {
    const scenes = [...script.scenes];
    scenes.splice(i, 0, { heading: "New scene", narration: "", clips: [] });
    setScenes(scenes);
    setInserting(null);
  };

  async function askAI(index, instruction, isNew = false) {
    setError("");
    setAiAt(index);
    try {
      let s = script;
      if (isNew) {
        const scenes = [...script.scenes];
        scenes.splice(index, 0, { heading: "New scene", narration: "", clips: [] });
        s = { ...script, scenes };
      }
      const scene = await api.post("/api/scene/rewrite", { ...ai, script: s, index, instruction, isNew });
      if (isNew) {
        setScript({ ...s, scenes: s.scenes.map((x, k) => (k === index ? { ...x, heading: scene.heading, narration: scene.narration, clips: scene.clips } : x)) });
        setInserting(null);
      } else {
        setProposal({ index, scene });
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setAiAt(null);
    }
  }

  function accept() {
    const { index, scene } = proposal;
    updScene(index, { heading: scene.heading, narration: scene.narration, clips: scene.clips });
    setProposal(null);
    setOpenTools(null);
  }

  const polish = () =>
    runJob("polish", "/api/script/polish", { ...ai, script }, (r) => setScript(r.script));
  const findSpeakers = () =>
    runJob("speakers", "/api/script/speakers", { ...ai, script }, (r) => setScript(r.script));
  // Fixing a name's spelling once fixes it in every clip where that person speaks.
  const renameSpeaker = (from, to) =>
    setScript(
      { ...script, scenes: script.scenes.map((sc) => ({ ...sc, clips: (sc.clips || []).map((c) => (c.speaker === from ? { ...c, speaker: to } : c)) })) },
      { undoable: true }
    );
  const hasSpeakers = script.scenes.some((s) => (s.clips || []).some((c) => c.speaker));
  const showSpeakers = hasSpeakers || String(ai?.style || "").startsWith("conversation");

  const aiBusy = aiAt !== null || !!busy;

  // Cmd/Ctrl+F opens Find & replace while the scene editor is on screen.
  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setFinding(true);
        setTimeout(() => document.querySelector(".findbar input")?.select(), 0);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <div className="toolbar">
        <div className="stats">
          <span><b>{n}</b> scenes</span>
          <span><b>{fmt(estSeconds)}</b> spoken · target {fmt(target)}</span>
          {Math.abs(diff) > target * 0.15 && (
            <span className="warn">
              {diff > 0 ? `${fmt(diff)} too long (voice will speed up)` : `${fmt(-diff)} short: add or lengthen scenes`}
            </span>
          )}
        </div>
        <div className="row">
          <button className={`ghost sm${finding ? " on" : ""}`} onClick={() => setFinding(!finding)} title="Find & replace words in all scenes (⌘F)">
            <Icon name="search" /> Find & replace
          </button>
          <button className="ghost sm" onClick={undo} disabled={!canUndo || aiBusy} title="Undo last change">
            <Icon name="undo" /> Undo
          </button>
          {showSpeakers && (
            <button className="ghost sm" onClick={findSpeakers} disabled={aiBusy || !ai?.srtText} title={ai?.srtText ? "The AI reads the transcript and names who is talking in every clip" : "Needs the subtitles or transcript from step 1"}>
              <Icon name="mic" /> {busy === "speakers" ? "Finding speakers…" : hasSpeakers ? "Find speakers again" : "Find who's speaking"}
            </button>
          )}
          <button className="sm" onClick={polish} disabled={aiBusy} title="Rewrite all scenes so the story flows as one">
            <Icon name="sparkle" /> {busy === "polish" ? "Polishing…" : "Polish story flow"}
          </button>
        </div>
      </div>
      {finding && <FindReplace script={script} setScript={setScript} onClose={() => setFinding(false)} disabled={aiBusy} />}
      {(busy === "polish" || busy === "speakers") && job && <JobStatus job={job} />}

      <div className="card bookend">
        <label>Opening hook</label>
        <textarea className="ta" data-field="hook" rows={2} value={script.hook} onChange={(e) => update({ hook: e.target.value })} />
      </div>

      <InsertBar
        index={0}
        open={inserting === 0}
        setOpen={setInserting}
        insertBlank={insertBlank}
        askAI={askAI}
        working={aiAt === 0 && inserting === 0}
        disabled={aiBusy}
      />
      {script.scenes.map((s, i) => (
        <div key={i}>
          <article className={`scene${aiAt === i && inserting === null ? " working" : ""}`}>
            <div className="scene-head">
              <span className="snum">{i + 1}</span>
              <input className="heading" value={s.heading} onChange={(e) => updScene(i, { heading: e.target.value }, false)} />
              <span className="muted">≈ {secs(s.narration)} s{s.movieMoment?.seconds > 0 ? ` + ${s.movieMoment.seconds} s movie` : ""}</span>
              <div className="tools">
                <button className="iconbtn" onClick={() => move(i, -1)} disabled={i === 0 || aiBusy} title="Move up"><Icon name="up" /></button>
                <button className="iconbtn" onClick={() => move(i, 1)} disabled={i === n - 1 || aiBusy} title="Move down"><Icon name="down" /></button>
                <button
                  className={`iconbtn ai${openTools === i ? " on" : ""}`}
                  onClick={() => setOpenTools(openTools === i ? null : i)}
                  disabled={aiBusy && aiAt !== i}
                  title="Rewrite with AI"
                >
                  <Icon name="sparkle" />
                </button>
                <button className="iconbtn danger" onClick={() => remove(i)} disabled={aiBusy} title="Delete scene"><Icon name="trash" /></button>
              </div>
            </div>
            <textarea
              className="ta"
              data-field={i}
              rows={Math.min(8, Math.max(3, Math.ceil((s.narration || "").length / 90)))}
              value={s.narration}
              placeholder="Write the narration, or use the AI button to write it"
              onChange={(e) => updScene(i, { narration: e.target.value }, false)}
              onBlur={() => setScript({ ...script }, { undoable: true })}
            />
            <ClipField clips={s.clips} onChange={(clips) => updScene(i, { clips })} movieDuration={movieDuration} />
            {showSpeakers && <SpeakerField clips={s.clips} onChange={(clips) => updScene(i, { clips })} onRenameAll={renameSpeaker} />}
            <MomentField moment={s.movieMoment} onChange={(movieMoment) => updScene(i, { movieMoment })} movieDuration={movieDuration} />

            {openTools === i && (
              <RewritePanel
                working={aiAt === i}
                disabled={aiBusy}
                onRun={(instr) => askAI(i, instr)}
                proposal={proposal?.index === i ? proposal.scene : null}
                current={s}
                onAccept={accept}
                onDiscard={() => setProposal(null)}
              />
            )}
          </article>
          <InsertBar
            index={i + 1}
            open={inserting === i + 1}
            setOpen={setInserting}
            insertBlank={insertBlank}
            askAI={askAI}
            working={aiAt === i + 1 && inserting === i + 1}
            disabled={aiBusy}
          />
        </div>
      ))}

      <div className="card bookend">
        <label>Closing line</label>
        <textarea className="ta" data-field="outro" rows={2} value={script.outro} onChange={(e) => update({ outro: e.target.value })} />
      </div>

      <details className="card yt">
        <summary>YouTube title, description & hashtags</summary>
        <div className="field">
          <label>Title</label>
          <input value={script.youtube?.title || ""} onChange={(e) => update({ youtube: { ...script.youtube, title: e.target.value } })} />
        </div>
        <div className="field">
          <label>Description</label>
          <textarea rows={4} value={script.youtube?.description || ""} onChange={(e) => update({ youtube: { ...script.youtube, description: e.target.value } })} />
        </div>
        <div className="field">
          <label>Hashtags</label>
          <input
            value={(script.youtube?.hashtags || []).join(" ")}
            onChange={(e) => update({ youtube: { ...script.youtube, hashtags: e.target.value.split(/\s+/).filter(Boolean) } })}
          />
        </div>
      </details>
    </>
  );
}

function RewritePanel({ working, disabled, onRun, proposal, current, onAccept, onDiscard }) {
  const [instr, setInstr] = useState("");
  if (proposal) {
    return (
      <div className="rewrite">
        <div className="compare">
          <div>
            <label>Before</label>
            <p className="ta">{current.narration || "(empty)"}</p>
          </div>
          <div className="new">
            <label>AI version · {proposal.heading}</label>
            <p className="ta">{proposal.narration}</p>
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
      <div className="chips">
        {QUICK.map((q) => (
          <button key={q} className="chip" disabled={disabled} onClick={() => onRun(q)}>{q}</button>
        ))}
      </div>
      <div className="row">
        <input
          value={instr}
          onChange={(e) => setInstr(e.target.value)}
          placeholder="Or tell the AI what to change, e.g. explain why the hero is angry"
          onKeyDown={(e) => e.key === "Enter" && !disabled && onRun(instr)}
        />
        <button className="sm" onClick={() => onRun(instr)} disabled={disabled}>
          <Icon name="sparkle" /> {working ? "Rewriting…" : "Rewrite"}
        </button>
      </div>
      {working && <p className="hint">The AI is rewriting this scene. With the local model this takes about 20-60 seconds.</p>}
    </div>
  );
}

function InsertBar({ index, open, setOpen, insertBlank, askAI, working, disabled }) {
  const [what, setWhat] = useState("");
  if (!open) {
    return (
      <div className="insert">
        <button className="insertbtn" onClick={() => setOpen(index)} disabled={disabled}>
          <Icon name="plus" size={14} /> Add scene here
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
          placeholder="What happens in this scene? e.g. the interval fight at the market"
          onKeyDown={(e) => e.key === "Enter" && !disabled && askAI(index, what, true)}
        />
        <div className="row">
          <button className="sm" onClick={() => askAI(index, what, true)} disabled={disabled}>
            <Icon name="sparkle" /> {working ? "Writing…" : "Write with AI"}
          </button>
          <button className="ghost sm" onClick={() => insertBlank(index)} disabled={disabled}>Blank scene</button>
          <button className="ghost sm" onClick={() => setOpen(null)} disabled={working}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

function ClipField({ clips, onChange, movieDuration }) {
  const [text, setText] = useState(clipsToText(clips));
  useEffect(() => setText(clipsToText(clips)), [clips]);
  const bad = (clips || []).some((c) => movieDuration && c.end > movieDuration + 1);
  return (
    <div className="clips">
      <label>Clips shown <span className="muted">HH:MM:SS-HH:MM:SS, comma separated</span></label>
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          // Keep each clip's speaker name when its times are edited (same start, or same position).
          const old = clips || [];
          onChange(
            textToClips(text).map((c, k) => {
              const was = old.find((o) => Math.abs(o.start - c.start) < 0.5) || old[k];
              return was?.speaker ? { ...c, speaker: was.speaker } : c;
            })
          );
        }}
        className={bad ? "bad" : ""}
      />
    </div>
  );
}

// Who is talking in each clip (talks, pitches, panels). Shown as a name tag in the video
// when "Name tags" is on in Voice & video. Write it as "Name, role or company".
function SpeakerField({ clips, onChange, onRenameAll }) {
  const list = clips || [];
  if (!list.length) return null;
  return (
    <div className="speakers">
      <label title="Fixing a name changes it in every clip where it appears. To give one clip a different person, clear it first, then type the new name.">
        Who's speaking <span className="muted">Name, company · fixing a name fixes it everywhere</span>
      </label>
      <div className="spklist">
        {list.map((c, k) => (
          <SpeakerInput
            key={`${c.start}-${k}`}
            at={fmt(c.start)}
            value={c.speaker || ""}
            onSave={(v) =>
              c.speaker && v
                ? onRenameAll(c.speaker, v)
                : onChange(list.map((x, j) => (j === k ? (v ? { ...x, speaker: v } : (({ speaker, ...rest }) => rest)(x)) : x)))
            }
          />
        ))}
      </div>
    </div>
  );
}
function SpeakerInput({ at, value, onSave }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <span className={`spk${v ? " on" : ""}`}>
      <small>{at}</small>
      <input value={v} placeholder="—" onChange={(e) => setV(e.target.value)} onBlur={() => v.trim() !== value && onSave(v.trim())} />
    </span>
  );
}

// A "movie moment": the voice-over stops and the movie plays with its own sound for a few
// seconds (a mass dialogue, a song line), then the next scene's narration starts.
const MOMENT_SECS = [0, 3, 5, 8, 10, 15, 20, 30];
function MomentField({ moment, onChange, movieDuration }) {
  const sec = Number(moment?.seconds) || 0;
  const [at, setAt] = useState(moment?.start ? fmt(moment.start) : "");
  useEffect(() => setAt(moment?.start != null && moment.start !== "" ? fmt(moment.start) : ""), [moment?.start]);
  const start = at.trim() && Number.isFinite(parseTs(at)) ? parseTs(at) : null;
  const bad = at.trim() && (start == null || (movieDuration && start > movieDuration));
  return (
    <div className={`moment${sec ? " on" : ""}`}>
      <Icon name="volume" size={14} />
      <label>Hear the movie after the voice</label>
      <select value={sec} onChange={(e) => onChange({ ...moment, seconds: Number(e.target.value) })}>
        {MOMENT_SECS.map((v) => <option key={v} value={v}>{v ? `${v} s` : "Off"}</option>)}
      </select>
      {sec > 0 && (
        <>
          <label>from</label>
          <input
            className={bad ? "bad" : ""}
            value={at}
            placeholder="where the clips end"
            onChange={(e) => setAt(e.target.value)}
            onBlur={() => onChange({ ...moment, seconds: sec, start: at.trim() && start != null ? start : "" })}
          />
          <span className="muted">The voice fades out, the movie's own sound comes up.</span>
        </>
      )}
    </div>
  );
}
// ---------- find & replace ----------
// Searches the spoken text: opening hook, every scene, closing line.
const fieldLabel = (f) => (f === "hook" ? "Opening hook" : f === "outro" ? "Closing line" : `Scene ${f + 1}`);
const getField = (script, f) => (f === "hook" ? script.hook : f === "outro" ? script.outro : script.scenes[f]?.narration) || "";
function setField(script, f, text) {
  if (f === "hook" || f === "outro") return { ...script, [f]: text };
  return { ...script, scenes: script.scenes.map((s, k) => (k === f ? { ...s, narration: text } : s)) };
}
// "Whole word" can't use \b: it only knows English letters, and Tamil vowel signs are marks (\p{M}).
function buildPattern(q, { word, matchCase }) {
  if (!q) return null;
  const esc = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const src = word ? `(?<![\\p{L}\\p{M}\\p{N}_])${esc}(?![\\p{L}\\p{M}\\p{N}_])` : esc;
  return new RegExp(src, matchCase ? "gu" : "giu");
}

function FindReplace({ script, setScript, onClose, disabled }) {
  const [q, setQ] = useState("");
  const [rep, setRep] = useState("");
  const [word, setWord] = useState(false);
  const [matchCase, setMatchCase] = useState(false);
  const [done, setDone] = useState("");
  const inputRef = useRef(null);
  const ours = useRef(null); // the script our last replace produced
  useEffect(() => inputRef.current?.focus(), []);
  // The "Replaced …" note goes once the text changes some other way (Undo, typing).
  useEffect(() => {
    if (script !== ours.current) setDone("");
  }, [script]);

  const fields = ["hook", ...script.scenes.map((_, i) => i), "outro"];
  const matches = useMemo(() => {
    const re = buildPattern(q, { word, matchCase });
    if (!re) return [];
    return fields.flatMap((f) => {
      const text = getField(script, f);
      return [...text.matchAll(re)].map((m) => ({ f, start: m.index, end: m.index + m[0].length, text }));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, word, matchCase, script]);
  const inScenes = new Set(matches.map((m) => m.f)).size;

  // Jump to a match: scroll its box into view and select the word there.
  function show(m) {
    const el = document.querySelector(`textarea[data-field="${m.f}"]`);
    if (!el) return;
    // Land just below the sticky find bar, which would otherwise cover the word.
    const bar = document.querySelector(".findbar");
    el.style.scrollMarginTop = `${(bar ? bar.getBoundingClientRect().bottom : 0) + 16}px`;
    el.scrollIntoView({ block: "start", behavior: "smooth" });
    el.focus({ preventScroll: true });
    el.setSelectionRange(m.start, m.end);
  }
  function replaceOne(m) {
    const t = getField(script, m.f);
    ours.current = setField(script, m.f, t.slice(0, m.start) + rep + t.slice(m.end));
    setScript(ours.current);
    setDone(`Replaced 1 in ${fieldLabel(m.f).toLowerCase()}.`);
  }
  function replaceAll() {
    const re = buildPattern(q, { word, matchCase });
    let next = script;
    for (const f of new Set(matches.map((m) => m.f))) next = setField(next, f, getField(next, f).replace(re, () => rep));
    ours.current = next;
    setScript(next); // one step, so Undo brings every scene back at once
    setDone(`Replaced ${matches.length} in ${inScenes} ${inScenes === 1 ? "place" : "places"}. Undo puts them back.`);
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
        <span className="findcount">
          {done || (q ? (matches.length ? `${matches.length} found in ${inScenes} ${inScenes === 1 ? "place" : "places"}` : "Not found") : "")}
        </span>
      </div>
      {matches.length > 0 && (
        <ul className="findlist">
          {matches.slice(0, 200).map((m, k) => (
            <li key={`${m.f}-${m.start}-${k}`}>
              <button className="findhit" onClick={() => show(m)} title="Show in the scene">
                <span className="where">{fieldLabel(m.f)}</span>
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
