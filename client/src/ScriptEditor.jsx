import { useEffect, useState } from "react";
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

export function ScriptEditor({ script, setScript, undo, canUndo, estSeconds, target, speed, movieDuration, ai, busy, runJob, job, setError }) {
  const [aiAt, setAiAt] = useState(null); // index of the scene the AI is working on
  const [proposal, setProposal] = useState(null); // { index, scene, isNew }
  const [openTools, setOpenTools] = useState(null); // index with the rewrite panel open
  const [inserting, setInserting] = useState(null); // index to insert at, with "write with AI" box open
  const n = script.scenes.length;
  const diff = estSeconds - target;
  const secs = (t) => Math.round(words(t) / WPS / (1 + speed / 100));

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
        setScript({ ...s, scenes: s.scenes.map((x, k) => (k === index ? { heading: scene.heading, narration: scene.narration, clips: scene.clips } : x)) });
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

  const aiBusy = aiAt !== null || !!busy;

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
          <button className="ghost sm" onClick={undo} disabled={!canUndo || aiBusy} title="Undo last change">
            <Icon name="undo" /> Undo
          </button>
          <button className="sm" onClick={polish} disabled={aiBusy} title="Rewrite all scenes so the story flows as one">
            <Icon name="sparkle" /> {busy === "polish" ? "Polishing…" : "Polish story flow"}
          </button>
        </div>
      </div>
      {busy === "polish" && job && <JobStatus job={job} />}

      <div className="card bookend">
        <label>Opening hook</label>
        <textarea className="ta" rows={2} value={script.hook} onChange={(e) => update({ hook: e.target.value })} />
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
              <span className="muted">≈ {secs(s.narration)} s</span>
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
              rows={Math.min(8, Math.max(3, Math.ceil((s.narration || "").length / 90)))}
              value={s.narration}
              placeholder="Write the narration, or use the AI button to write it"
              onChange={(e) => updScene(i, { narration: e.target.value }, false)}
              onBlur={() => setScript({ ...script }, { undoable: true })}
            />
            <ClipField clips={s.clips} onChange={(clips) => updScene(i, { clips })} movieDuration={movieDuration} />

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
        <textarea className="ta" rows={2} value={script.outro} onChange={(e) => update({ outro: e.target.value })} />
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
      <input value={text} onChange={(e) => setText(e.target.value)} onBlur={() => onChange(textToClips(text))} className={bad ? "bad" : ""} />
    </div>
  );
}
