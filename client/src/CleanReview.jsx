import { Fragment, useMemo, useState } from "react";
import Icon from "./Icon.jsx";

// The clean-up of a Short's clips, before its video is cut: each clip's words as the transcript
// has them, with every proposed change marked in place (red: taken out, green: put in). Each
// change is approved or rejected (its tick, or a click on its words); Apply makes the video with
// the approved ones.
const secs = (v) => `${Math.abs(v).toFixed(1)} s`;

function edgeText(x) {
  const m = x.moved || {};
  const bits = [];
  if (m.start > 0.2) bits.push(`starts ${secs(m.start)} earlier`);
  if (m.start < -0.2) bits.push(`starts ${secs(m.start)} later`);
  if (m.end > 0.2) bits.push(`ends ${secs(m.end)} later`);
  if (m.end < -0.2) bits.push(`ends ${secs(m.end)} earlier`);
  return bits.length ? bits.join(", ") : "moves to whole sentences";
}

function ClipDiff({ clip, on, toggle }) {
  const [ear, setEar] = useState(false);
  const edge = clip.changes.find((x) => x.kind === "edge");
  const edgeOn = edge && on.has(edge.id);
  // which proposed words are new with the sentence change (they play only when it is approved)
  const added = useMemo(() => new Set(clip.ops.filter((o) => o.op === "add").map((o) => o.b)), [clip]);
  const fixAt = useMemo(() => new Map(clip.changes.filter((x) => x.kind === "fix").map((x) => [x.at, x])), [clip]);
  const junkAt = useMemo(() => {
    const m = new Map();
    for (const x of clip.changes.filter((y) => y.kind === "junk")) for (let i = x.from; i <= x.to; i++) m.set(i, x);
    return m;
  }, [clip]);
  const needsEdge = (x) => (x.kind === "fix" ? added.has(x.at) : x.kind === "junk" ? added.has(x.from) : false);
  const live = (x) => on.has(x.id) && (!needsEdge(x) || edgeOn);
  const word = (b, k) => {
    const w = clip.words[b];
    const f = fixAt.get(b);
    const j = junkAt.get(b);
    if (j && live(j))
      return (
        <button type="button" key={k} className="qdw del junk" title="Junk: taken out (click to keep it)" onClick={() => toggle(j.id)}>
          {w}
        </button>
      );
    if (f && live(f))
      return (
        <button type="button" key={k} className="qdw fix" title={`Was “${f.from}”; Whisper heard “${f.to}” (click to keep “${f.from}”)`} onClick={() => toggle(f.id)}>
          <del>{f.from}</del>
          <ins>{f.to}</ins>
        </button>
      );
    if (f || j)
      return (
        <button type="button" key={k} className="qdw off" title="A change you rejected (click to approve it)" onClick={() => toggle((f || j).id)}>
          {f ? f.from : w}
        </button>
      );
    return <span key={k} className="qdw">{w}</span>;
  };
  // one word of the diff: as it is, taken out (red), put in (green), or corrected
  const piece = (o, k) => {
    if (o.op === "del")
      return edgeOn ? (
        <button type="button" key={k} className="qdw del" title="Taken out by the sentence fix (click to keep the clip's edges as they are)" onClick={() => toggle(edge.id)}>
          {clip.was[o.a]}
        </button>
      ) : (
        <span key={k} className="qdw">{clip.was[o.a]}</span>
      );
    if (o.op === "add") {
      if (!edgeOn) return null;
      return (
        <span key={k} className="qdw add" title="Put in by the sentence fix">
          {word(o.b, `w${k}`)}
        </span>
      );
    }
    return word(o.b, k);
  };
  return (
    <article className="qrevclip">
      <header>
        <b>{clip.label}</b>
        {clip.speaker && <small>{clip.speaker}</small>}
        <span className="qrevcount">
          {clip.changes.filter(live).length} of {clip.changes.length}
        </span>
      </header>
      <p className="qrevtext">
        {clip.ops.map((o, k) => {
          const node = piece(o, k);
          return node && <Fragment key={k}>{node} </Fragment>;
        })}
      </p>
      <ul className="qrevlist">
        {clip.changes.map((x) => {
          const blocked = needsEdge(x) && !edgeOn;
          return (
            <li key={x.id} className={blocked ? "blocked" : ""}>
              <label>
                <input type="checkbox" checked={on.has(x.id) && !blocked} disabled={blocked} onChange={() => toggle(x.id)} />
                {x.kind === "edge" && (
                  <span>
                    <em className="qrevkind">Whole sentence</em> {edgeText(x)}
                    {x.note && <small>{x.note}</small>}
                  </span>
                )}
                {x.kind === "fix" && (
                  <span>
                    <em className="qrevkind">Word</em> “{x.from}” → “{x.to}” <small>as Whisper heard it</small>
                  </span>
                )}
                {x.kind === "junk" && (
                  <span>
                    <em className="qrevkind">Junk</em> drop “{x.words}” <small>{x.video ? "cut from the video and the captions" : "captions only: too close to the next word to cut cleanly"}</small>
                  </span>
                )}
              </label>
              {blocked && <small className="qrevneeds">Only with the whole-sentence change</small>}
            </li>
          );
        })}
      </ul>
      {clip.heard && (
        <div className="qrevear">
          <button type="button" className="linkish" aria-expanded={ear} onClick={() => setEar((v) => !v)}>
            <Icon name="chevdown" size={12} /> {ear ? "Hide" : "Show"} what Whisper heard
          </button>
          {ear && <p>{clip.heard}</p>}
        </div>
      )}
    </article>
  );
}

export default function CleanReview({ review, onSubmit }) {
  const all = useMemo(() => review.clips.flatMap((c) => c.changes.map((x) => x.id)), [review]);
  const [on, setOn] = useState(() => new Set(all));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const toggle = (id) =>
    setOn((s) => {
      const n = new Set(s);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });
  async function apply(ids) {
    setBusy(true);
    setError("");
    try {
      await onSubmit(ids);
    } catch (e) {
      setError(e.message || "Couldn't send your review.");
      setBusy(false);
    }
  }
  // a word change on a word that only the rejected sentence change brings in doesn't count
  const chosen = review.clips.flatMap((c) => {
    const edge = c.changes.find((x) => x.kind === "edge");
    const edgeOn = edge && on.has(edge.id);
    const added = new Set(c.ops.filter((o) => o.op === "add").map((o) => o.b));
    return c.changes.filter((x) => on.has(x.id) && (edgeOn || !added.has(x.kind === "fix" ? x.at : x.from) || x.kind === "edge")).map((x) => x.id);
  });
  const count = chosen.length;
  return (
    <section className="qreview" aria-label="Review the clean-up">
      <div className="qreviewhead">
        <span className="qreviewmark" aria-hidden="true"><Icon name="check" size={16} /></span>
        <div>
          <b>Review the clean-up before the video is cut</b>
          <small>
            {review.clips.length} clip{review.clips.length === 1 ? "" : "s"}, {all.length} change{all.length === 1 ? "" : "s"}. <span className="qdw del">Red</span> is taken out, <span className="qdw add">green</span> is put in. Click a change to approve or reject it.
          </small>
        </div>
      </div>
      <div className="qrevclips">
        {review.clips.map((c) => (
          <ClipDiff key={c.label} clip={c} on={on} toggle={toggle} />
        ))}
      </div>
      {error && <p className="qrevbad" role="alert">{error}</p>}
      <footer className="qreviewfoot">
        <span>
          {count} of {all.length} approved
        </span>
        <button type="button" className="ghost sm" disabled={busy} onClick={() => setOn(new Set(all))}>Approve all</button>
        <button type="button" className="ghost sm" disabled={busy} onClick={() => setOn(new Set())}>Reject all</button>
        <button type="button" className="qplango" disabled={busy} onClick={() => apply(chosen)}>
          {busy ? <span className="qloader" aria-hidden="true" /> : <Icon name="film" size={14} />} {busy ? "Making the video…" : count ? `Apply ${count} and make the video` : "Make the video without changes"}
        </button>
      </footer>
    </section>
  );
}
