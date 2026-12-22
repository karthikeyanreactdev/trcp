// The AI chat docked on the right of a project: questions about this session, answered by an AI
// CLI on this computer (Claude Code or Grok, with the model picked) from the session's transcript, speakers and Signals
// (server/project-chat.js). Answers stream in as they are written; a time like [12:31] in an
// answer is a button that plays the video there. The chat is kept by the page (closing the panel
// keeps it), and is gone when the page is left.
import { useEffect, useRef, useState } from "react";
import Icon from "./Icon.jsx";
import { api } from "./api.js";
import { SHOW_GRAPHIC_TAB } from "./ui.js";
import { LayoutPicker, LAYOUT_INFO, PIP_PRESETS, SLIDE_LAYOUTS, TYPE_INFO } from "./SignalsGraphicVideo1.jsx";

// the kinds of Short, as suggestions: [kind, name, what it is, what is asked]
const IDEAS = [
  ["speaker", "Speaker", "One speaker's strongest moments", "I want a speaker-focused Short. Suggest the best speaker for it, and what their Short would show."],
  ["summary", "Summary", "The whole session's key points", "I want an overall summary Short of the whole session."],
  ["signals", "Signals", "Built on the session's Signals", "I want a Short built on the Signals. Which Signals work best together?"],
  ["topic", "Topic", "Everything on one topic", "I want a topic-based Short. Which topics in this session would make good Shorts?"],
  ["chapter", "Chapter", "One part of the session", "I want a chapter-based Short. Split the session into chapters with times and suggest one."],
  ["narrative", "Narrative", "The session as one story", "I want an overall narrative Short that tells the session as one story."],
];
// How well each kind of Short suits this session, from what it has (Signals, speakers, length,
// topics, chapters): a score and the reason, so the best show first and the thin ones last.
const n = (k, one, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
function fitOf(kind, f = {}, chapters = 0) {
  const m = Math.round(f.minutes || 0);
  const sig = f.matched ?? f.signals ?? 0;
  switch (kind) {
    case "signals":
      return sig >= 6 ? [92, `${n(sig, "Signal")} ready, all found in the video`] : sig >= 3 ? [72, `${n(sig, "Signal")} ready`] : sig ? [38, `Only ${n(sig, "Signal")}`] : [6, "No Signals in this session yet"];
    case "speaker":
      return f.speakers >= 2 ? [78, `${n(f.speakers, "speaker")}: one Short each`] : f.speakers === 1 ? [62, "One speaker, all theirs"] : [14, "The speakers aren't listed"];
    case "summary":
      return m >= 15 ? [82, `${m} min of talk to sum up`] : m >= 5 ? [64, `${m} min session`] : [28, "A very short session"];
    case "topic":
      return f.topics >= 3 ? [70, `${n(f.topics, "topic")} found`] : f.topics ? [44, `${n(f.topics, "topic")} found`] : [24, "No topics found yet"];
    case "chapter":
      return chapters ? [80, `${n(chapters, "chapter")} saved`] : m >= 15 ? [50, "Make chapters first"] : [18, "Too short for chapters"];
    case "narrative":
      return f.speakers >= 2 && m >= 15 ? [74, f.moderator ? "A moderated panel: a clear arc" : "Several voices: a clear arc"] : m >= 8 ? [52, "Enough for a story"] : [22, "Too short for a story"];
    default:
      return [50, ""];
  }
}
function rankIdeas(facts, chapters) {
  const rows = IDEAS.map((x, i) => {
    const [score, why] = fitOf(x[0], facts, chapters);
    return { x, i, score, why };
  }).sort((a, b) => b.score - a.score || a.i - b.i);
  const top = rows[0]?.score || 0;
  // "Best fit": the top one, and the next if it is nearly as good; "Little to work with": under 35
  return rows.map((r, k) => ({ ...r, best: r.score >= 60 && (k === 0 || (k === 1 && top - r.score <= 6)), thin: r.score < 35 }));
}

// Choices as buttons, in groups (one pick per group unless "many"): the AI's questions, and the
// chapters form. Sends one message with every group's answer.
function Choices({ groups, done, onSend, sendLabel = "Send", onCancel }) {
  const [pick, setPick] = useState(() => Object.fromEntries(groups.map((g) => [g.label, g.many ? (g.suggest ? [].concat(g.suggest) : []) : g.suggest ?? null])));
  const flip = (g, o) =>
    setPick((p) => ({ ...p, [g.label]: g.many ? (p[g.label].includes(o) ? p[g.label].filter((x) => x !== o) : [...p[g.label], o]) : p[g.label] === o ? null : o }));
  const chosen = groups.filter((g) => (g.many ? pick[g.label].length : pick[g.label] != null));
  return (
    <div className={`qchoices${done ? " done" : ""}`}>
      {groups.map((g) => (
        <div key={g.label} className="qchoicegroup" role={g.many ? "group" : "radiogroup"} aria-label={g.label}>
          <label>{g.label}{g.many ? " · any" : ""}</label>
          <div>
            {g.options.map((o) => {
              const on = g.many ? pick[g.label].includes(o) : pick[g.label] === o;
              const sug = [].concat(g.suggest ?? []).includes(o);
              return (
                <button key={o} type="button" disabled={done} className={`${on ? "on" : ""}${sug ? " sug" : ""}`} aria-pressed={on} onClick={() => flip(g, o)} title={sug ? "Suggested" : undefined}>
                  {o}
                  {sug && <Icon name="star" size={10} />}
                </button>
              );
            })}
          </div>
        </div>
      ))}
      {!done && (
        <div className="qchoicefoot">
          <button type="button" className="qplango" disabled={!chosen.length} onClick={() => onSend(chosen.map((g) => `${g.label}: ${g.many ? pick[g.label].join(", ") : pick[g.label]}`).join(" · "))}>
            <Icon name="send" size={13} /> {sendLabel}
          </button>
          {onCancel && <button type="button" className="ghost sm" onClick={onCancel}>Cancel</button>}
          <small>or type your own below</small>
        </div>
      )}
    </div>
  );
}

// the chapters form: what kind, how many, which titles (suggested from the session)
function chapterGroups(f = {}) {
  const many = Math.max(3, Math.min(12, Math.round((f.minutes || 30) / 5)));
  const near = [4, 6, 8, 10, 12].reduce((a, b) => (Math.abs(b - many) < Math.abs(a - many) ? b : a), 6);
  return [
    { label: "Kind", options: ["By topic", "By speaker", "By question", "Story"], suggest: f.moderator && f.speakers >= 2 ? "By question" : "By topic" },
    { label: "How many", options: ["You decide", "4", "6", "8", "10", "12"], suggest: String(near) },
    { label: "Titles", options: ["Short labels", "Questions", "Headlines"], suggest: "Short labels" },
  ];
}

// what goes on screen besides the video: [part, name, what it is]
const GRAPHICS = [
  ["opener", "Opener", "An animated title at the start"],
  ["closer", "Closer", "An end card"],
  ["headline", "Headline", "A headline bar that stays on screen"],
  ["ticker", "Ticker", "A scrolling news ticker"],
];
const KINDS = IDEAS.map(([k, name]) => [k, name]);
const SHAPES = ["9:16", "16:9", "1:1", "4:5"];
const LENGTHS = [15, 30, 45, 60, 90, 120, 180];

// an answer cut into its text and its plans: <short-plan>{json}</short-plan> (the last may still be coming)
function pieces(text) {
  const out = [];
  let from = 0;
  for (const m of text.matchAll(/<(short-plan|chapters-plan|graphic-plan|options)>([\s\S]*?)(<\/\1>|$)/g)) {
    if (m.index > from) out.push({ text: text.slice(from, m.index) });
    let plan = null;
    if (m[3]) {
      try {
        plan = JSON.parse(m[2].trim());
      } catch {
        plan = null;
      }
    }
    const chapters = m[1] === "chapters-plan";
    if (m[1] === "options") {
      // the AI's questions, as choice groups: { groups: [{ label, options: [...], suggest?, many? }] }
      const groups = (plan?.groups || []).map((g) => ({ label: String(g.label || "").slice(0, 40), options: (g.options || []).map(String).filter(Boolean).slice(0, 8), suggest: g.suggest, many: !!g.many })).filter((g) => g.label && g.options.length);
      if (m[3] && groups.length) out.push({ options: groups });
      else if (!m[3]) out.push({ pending: "options" });
      from = m.index + m[0].length;
      continue;
    }
    if (m[1] === "graphic-plan") {
      out.push(m[3] ? (plan ? { graphic: plan } : { text: "(The plan didn't come through. Ask again.)" }) : { pending: "graphic" });
      from = m.index + m[0].length;
      continue;
    }
    if (chapters && plan && !Array.isArray(plan.chapters)) plan = null;
    out.push(m[3] ? (plan ? (chapters ? { chapters: plan } : { plan }) : { text: "(The plan didn't come through. Ask again.)" }) : { pending: chapters ? "chapters" : "plan" });
    from = m.index + m[0].length;
  }
  if (from < text.length) out.push({ text: text.slice(from) });
  return out;
}

// the chapters the AI proposes: times and titles to adjust, then Save chapters
const CHAPTER_STYLE = { topics: "By topic", speakers: "By speaker", questions: "By question", story: "Story" };
function ChaptersCard({ block, saved = 0, state, onSave }) {
  const [rows, setRows] = useState(() => block.chapters.map((c) => ({ start: String(c.start ?? ""), title: String(c.title || ""), about: String(c.about || "") })));
  const [busy, setBusy] = useState(false);
  const locked = busy || state === "saved";
  const put = (i, k, v) => setRows((r) => r.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const okTime = (t) => /^\[?(\d+:)?\d{1,2}:\d{2}\]?$/.test(t.trim());
  const good = rows.filter((r) => okTime(r.start) && r.title.trim());
  return (
    <div className={`qplan qchaps${state ? ` ${state}` : ""}`}>
      <div className="qplanhead">
        <Icon name="list" size={14} />
        <span>Chapters · {rows.length}</span>
        {CHAPTER_STYLE[block.style] && <em>{CHAPTER_STYLE[block.style]}</em>}
      </div>
      <ol className="qchaprows">
        {rows.map((r, i) => (
          <li key={i} title={r.about}>
            <input className={okTime(r.start) ? "" : "bad"} value={r.start} disabled={locked} aria-label={`Chapter ${i + 1} start`} onChange={(e) => put(i, "start", e.target.value)} />
            <input value={r.title} disabled={locked} aria-label={`Chapter ${i + 1} title`} onChange={(e) => put(i, "title", e.target.value)} />
            {!locked && rows.length > 1 && (
              <button type="button" className="iconbtn" title="Remove this chapter" aria-label={`Remove chapter ${i + 1}`} onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>
                <Icon name="x" size={12} />
              </button>
            )}
          </li>
        ))}
      </ol>
      <div className="qplanfoot">
        {state === "saved" ? (
          <span className="qchapsaved"><Icon name="check" size={14} /> Saved · see Chapters beside the video</span>
        ) : (
          <button
            type="button"
            className="qplango"
            disabled={busy || !good.length}
            onClick={async () => {
              setBusy(true);
              await onSave?.(good, block.style);
              setBusy(false);
            }}
          >
            {busy ? <span className="qloader" aria-hidden="true" /> : <Icon name="check" size={14} />} Save chapters
          </button>
        )}
        {state === "error" ? <small>Not saved. Try again.</small> : saved > 0 && state !== "saved" ? <small className="muted">Replaces the {saved} saved now</small> : null}
      </div>
    </div>
  );
}

// the Short the AI proposes, ready to adjust and make
const mss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
function PlanCard({ plan: first, signals, speakers = [], chapters = [], state, onCreate, onOpen }) {
  const [plan, setPlan] = useState(() => ({
    title: String(first.title || ""),
    kind: KINDS.some((k) => k[0] === first.kind) ? first.kind : first.kind === "insights" ? "signals" : "summary",
    speaker: String(first.speaker || ""),
    topic: String(first.topic || ""),
    from: String(first.from || ""),
    to: String(first.to || ""),
    seconds: Math.max(15, Math.min(180, Math.round(Number(first.seconds) || 45))),
    aspects: (Array.isArray(first.aspects) ? first.aspects : ["9:16"]).filter((a) => SHAPES.includes(a)).slice(0, 4),
    focus: String(first.focus || ""),
    strap: first.strap !== false,
    graphics: Array.isArray(first.graphics) ? GRAPHICS.map((g) => g[0]).filter((g) => first.graphics.includes(g)) : ["opener", "closer"],
    signals: (Array.isArray(first.signals) ? first.signals : []).map(String).filter((x) => /^S\d+$/i.test(x) && signals[+x.slice(1) - 1]),
  }));
  const set = (k, v) => setPlan((x) => ({ ...x, [k]: v }));
  const flip = (k, v) => setPlan((x) => ({ ...x, [k]: x[k].includes(v) ? x[k].filter((y) => y !== v) : [...x[k], v] }));
  const locked = state === "making" || state === "done";
  const shapes = plan.aspects.length ? plan.aspects : ["9:16"];
  return (
    <div className={`qplan${state ? ` ${state}` : ""}`}>
      <div className="qplanhead">
        <Icon name="film" size={14} />
        <span>Short plan</span>
      </div>
      <input className="qplantitle" value={plan.title} disabled={locked} placeholder="Title" aria-label="Title" onChange={(e) => set("title", e.target.value)} />
      <div className="qplanrow">
        <label>Kind</label>
        <div className="qplanseg">
          {KINDS.map(([k, name]) => (
            <button key={k} type="button" disabled={locked} className={plan.kind === k ? "on" : ""} onClick={() => set("kind", k)}>{name}</button>
          ))}
        </div>
      </div>
      <div className="qplanrow two">
        <div>
          <label>Length</label>
          <select value={plan.seconds} disabled={locked} onChange={(e) => set("seconds", +e.target.value)} aria-label="Length">
            {[...new Set([...LENGTHS, plan.seconds])].sort((a, b) => a - b).map((n) => (
              <option key={n} value={n}>{n} s</option>
            ))}
          </select>
        </div>
        <div>
          <label>Shapes</label>
          <div className="qplanseg">
            {SHAPES.map((a) => (
              <button key={a} type="button" disabled={locked} className={shapes.includes(a) ? "on" : ""} onClick={() => flip("aspects", a)}>{a}</button>
            ))}
          </div>
        </div>
      </div>
      <div className="qplanrow">
        <label>On screen</label>
        <div className="qplanseg">
          <button type="button" disabled={locked} className={plan.strap ? "on" : ""} title="The speaker's name and title when they start talking" aria-pressed={plan.strap} onClick={() => set("strap", !plan.strap)}>
            Name strap
          </button>
          {GRAPHICS.map(([g, name, about]) => (
            <button key={g} type="button" disabled={locked} className={plan.graphics.includes(g) ? "on" : ""} title={about} aria-pressed={plan.graphics.includes(g)} onClick={() => flip("graphics", g)}>
              {name}
            </button>
          ))}
        </div>
      </div>
      {plan.kind === "speaker" && (
        <div className="qplanrow">
          <label>Speaker</label>
          <select value={plan.speaker} disabled={locked} onChange={(e) => set("speaker", e.target.value)} aria-label="Speaker">
            {!speakers.includes(plan.speaker) && <option value={plan.speaker}>{plan.speaker || "Pick a speaker"}</option>}
            {speakers.map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </select>
        </div>
      )}
      {plan.kind === "topic" && (
        <div className="qplanrow">
          <label>Topic</label>
          <input value={plan.topic} disabled={locked} placeholder="e.g. trust in agentic payments" aria-label="Topic" onChange={(e) => set("topic", e.target.value)} />
        </div>
      )}
      {plan.kind === "chapter" && chapters.length > 0 && (
        <div className="qplanrow">
          <label>Saved chapter</label>
          <select
            value={chapters.find((c) => mss(c.start) === plan.from && mss(c.end) === plan.to)?.id || ""}
            disabled={locked}
            aria-label="Saved chapter"
            onChange={(e) => {
              const c = chapters.find((x) => x.id === e.target.value);
              if (c) setPlan((x) => ({ ...x, from: mss(c.start), to: mss(c.end), title: x.title || c.title }));
            }}
          >
            <option value="">Your own times</option>
            {chapters.map((c, i) => (
              <option key={c.id} value={c.id}>{i + 1}. {c.title} ({mss(c.start)}–{mss(c.end)})</option>
            ))}
          </select>
        </div>
      )}
      {plan.kind === "chapter" && (
        <div className="qplanrow two">
          <div>
            <label>From</label>
            <input value={plan.from} disabled={locked} placeholder="12:00" aria-label="Chapter start" onChange={(e) => set("from", e.target.value)} />
          </div>
          <div>
            <label>To</label>
            <input value={plan.to} disabled={locked} placeholder="18:30" aria-label="Chapter end" onChange={(e) => set("to", e.target.value)} />
          </div>
        </div>
      )}
      {plan.kind === "signals" && signals.length > 0 && (
        <div className="qplanrow">
          <label>Signals {plan.signals.length ? `· ${plan.signals.length} of ${signals.length}` : "· all"}</label>
          <div className="qplansigs">
            {signals.map((q, i) => {
              const id = `S${i + 1}`;
              return (
                <button key={id} type="button" disabled={locked} title={q.text} className={`${plan.signals.includes(id) ? "on" : ""} K-${q.kind}`} onClick={() => flip("signals", id)}>
                  {id}
                </button>
              );
            })}
          </div>
        </div>
      )}
      <div className="qplanrow">
        <label>Focus</label>
        <input value={plan.focus} disabled={locked} placeholder="Optional: a topic, a speaker or a tone" aria-label="Focus" onChange={(e) => set("focus", e.target.value)} />
      </div>
      <div className="qplanfoot">
        {state === "making" ? (
          <button type="button" className="ghost sm" onClick={onOpen}><span className="qloader" aria-hidden="true" /> Making… see Shorts</button>
        ) : state === "done" ? (
          <button type="button" className="ghost sm" onClick={onOpen}><Icon name="check" size={14} /> Made · Open Shorts</button>
        ) : (
          <button type="button" className="qplango" onClick={() => onCreate({ ...plan, aspects: shapes })}>
            <Icon name="film" size={14} /> Create Short{shapes.length > 1 ? `s (${shapes.length})` : ""}
          </button>
        )}
        {state === "error" && <small>Didn't start. Try again.</small>}
      </div>
    </div>
  );
}

// A graphic video from a Short made here: which Short and the layout, then Make graphic video. The
// card follows the job (its step and progress) and shows the video when it is made.
// The speaker box ("Your own" or the cut-out) from the AI's plan: its place, size, shape, zoom,
// whether it follows the face and has a white edge. Anything the plan leaves out stays as saved.
// the tab's starting set-up (server/signals1-graphic.js PIP_DEFAULT, CUT_DEFAULT), when none is saved yet
const BOX_DEFAULT = {
  pip: { x: 0.92, y: 0.04, size: 0.32, shape: "rounded", zoom: 1, focusX: 0.5, focusY: 0.15, border: true, follow: true },
  cut: { x: 1, y: 1, size: 0.62, shape: "tall", zoom: 1.15, focusX: 0.5, focusY: 0.1, border: false, follow: true },
};
const CUT_PLACES = { "Bottom right": { x: 1, y: 1 }, "Bottom left": { x: 0, y: 1 }, "Bottom middle": { x: 0.5, y: 1 } };
const BOX_SIZES = { pip: { small: 0.24, medium: 0.34, large: 0.5 }, cut: { small: 0.45, medium: 0.6, large: 0.8 } };
const BOX_SHAPES = { rounded: "Rounded", circle: "Circle", square: "Square", wide: "Wide 16:9", tall: "Tall 3:4" };
function boxFrom(plan, saved, key) {
  const box = { ...BOX_DEFAULT[key], ...(saved || {}), ...((key === "cut" ? CUT_PLACES : PIP_PRESETS)[plan.place] || {}) };
  const size = BOX_SIZES[key][String(plan.size || "").toLowerCase()];
  if (size) box.size = size;
  if (key === "pip" && BOX_SHAPES[plan.shape]) box.shape = plan.shape;
  const zoom = parseFloat(plan.zoom);
  if (zoom >= 1 && zoom <= 3) box.zoom = zoom;
  if (typeof plan.follow === "boolean") box.follow = plan.follow;
  if (key === "pip" && typeof plan.edge === "boolean") box.border = plan.edge;
  return box;
}
// the box's whole set-up in one line, e.g. "Top right · 34% wide · Rounded · 1× · follows the face · white edge"
function boxLine(box, key) {
  if (!box) return "";
  const places = key === "cut" ? CUT_PLACES : PIP_PRESETS;
  const at = Object.entries(places).find(([, v]) => Math.abs(v.x - box.x) < 0.03 && Math.abs(v.y - box.y) < 0.03)?.[0] || `${Math.round(box.x * 100)}% across, ${Math.round(box.y * 100)}% down`;
  return [at, `${Math.round((box.size || 0) * 100)}% wide`, key === "pip" && BOX_SHAPES[box.shape], `${Number(box.zoom || 1).toFixed(1).replace(/\.0$/, "")}× zoom`,
    box.follow !== false ? "follows the face" : "fixed framing", key === "pip" && (box.border ? "white edge" : "no edge")].filter(Boolean).join(" · ");
}
// The scenes the AI planned, one line each: when it comes in, what kind of slide, its words.
function SceneList({ scenes = [] }) {
  return (
    <ol className="qgfxscenes">
      {scenes.map((s, i) => {
        const kind = s.type === "slide" ? (SLIDE_LAYOUTS[s.layout] || s.layout || "Slide").split(":")[0] : TYPE_INFO[s.type]?.label || s.type;
        const items = (s.items || []).map((it) => (it.value ? `${s.prefix || ""}${it.value}${s.suffix || ""} ${it.text || ""}`.trim() : it.text)).filter(Boolean);
        return (
          <li key={i}>
            <span className="qgfxsat">{mss(s.start || 0)}</span>
            <div>
              <b>{s.title || s.kicker || kind}</b>
              <em>{kind}{s.speaker ? ` · ${String(s.speaker).split(",")[0]}` : ""}</em>
              {s.sub && <small>{s.sub}</small>}
              {items.length > 0 && <span className="qgfxitems">{items.map((t, k) => <i key={k}>{t}</i>)}</span>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function GraphicCard({ projectId, plan: first, shorts = [], job, onMake, onOpen }) {
  const [shortId, setShortId] = useState(() => (shorts.some((s) => s.id === first.short) ? first.short : shorts[0]?.id || ""));
  const [layout, setLayout] = useState(() => (LAYOUT_INFO[first.layout] ? first.layout : "split"));
  const [gfx, setGfx] = useState(null); // the Graphic video tab's saved placement, and whether Concat is there
  const [place, setPlace] = useState(() => ({ pip: boxFrom(first, null, "pip"), cut: boxFrom(first, null, "cut") }));
  // what is on screen: from the AI's plan, else as the Graphic video tab has it
  const pick = (k, saved) => (typeof first[k] === "boolean" ? first[k] : saved);
  const [screen, setScreen] = useState(() => ({ strap: pick("strap", true), opener: pick("opener", true), closer: pick("closer", true), speakers: pick("speakers", false) }));
  const [own, setOwn] = useState(() => !!String(first.brief || "").trim()); // the user's own prompt for the slides, or the app's default
  const [brief, setBrief] = useState(() => String(first.brief || ""));
  useEffect(() => {
    api.get(`/api/signals1/${projectId}/graphic`).then((g) => {
      setGfx(g);
      setScreen((x) => ({ strap: pick("strap", g.show?.straps !== false), opener: pick("opener", g.bookends?.opener !== false), closer: pick("closer", g.bookends?.closer !== false), speakers: pick("speakers", !!g.show?.speakers), ...(x.touched ? x : {}) }));
      // the speaker box as the AI's plan set it up (place, size, shape, zoom, face, edge), over the tab's saved one
      setPlace({ pip: boxFrom(first, g.pip, "pip"), cut: boxFrom(first, g.cut, "cut") });
    }).catch(() => {}); // not saved / not reachable: the defaults above stay
  }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!shortId && shorts[0]) setShortId(shorts.some((s) => s.id === first.short) ? first.short : shorts[0].id);
  }, [shorts.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const state = job?.state;
  const locked = state === "making" || state === "done";
  const short = shorts.find((s) => s.id === shortId);
  // the scenes belong to the Short and the prompt they were planned from: change either, plan again
  const planKey = `${shortId}|${own ? brief.trim() : ""}`;
  const [plannedFor, setPlannedFor] = useState("");
  const stale = state === "planned" && plannedFor && plannedFor !== planKey;
  const scenes = job?.scenes || [];
  // everything the card is set to, for the plan and for the video
  const settings = () => ({ shortId, layout, title: short?.title, show: { straps: screen.strap, speakers: screen.speakers }, bookends: { opener: screen.opener, closer: screen.closer },
    brief: own ? brief.trim() : "", ...(layout === "custom" ? { pip: place.pip } : layout === "cutout" ? { cut: place.cut } : {}) });
  const onPlace = (key, patch) => setPlace((x) => ({ ...x, [key]: { ...x[key], ...patch } }));
  return (
    <div className={`qplan qgfxplan${state ? ` ${state}` : ""}`}>
      <div className="qplanhead">
        <Icon name="sparkle" size={14} />
        <span>Graphic video</span>
        {short && <em>{short.aspect}</em>}
      </div>
      <div className="qplanrow">
        <label>From the Short</label>
        {shorts.length ? (
          <select value={shortId} disabled={locked} aria-label="The Short it is made from" onChange={(e) => setShortId(e.target.value)}>
            {shorts.map((s) => (
              <option key={s.id} value={s.id}>{s.title || "Short"} · {s.aspect} · {Math.round(s.duration || 0)} s</option>
            ))}
          </select>
        ) : (
          <p className="qgfxnone">No Short is made yet. Make a Short first, then turn it into a graphic video.</p>
        )}
      </div>
      <div className="qplanrow">
        <label>Layout · {LAYOUT_INFO[layout]?.label}</label>
        {(layout === "custom" || layout === "cutout") && place[layout === "custom" ? "pip" : "cut"] && (
          <p className="qgfxsetup"><b>Speaker box</b> {boxLine(place[layout === "custom" ? "pip" : "cut"], layout === "custom" ? "pip" : "cut")}</p>
        )}
        <div className="qgfxlayout">
          <LayoutPicker id={projectId} layout={layout} onLayout={setLayout} place={place} onPlace={onPlace} aspect={short?.aspect === "16:9" ? "16:9" : "9:16"} srcUrl={short?.url || ""}
            locked={locked} concatInstalled={!!gfx?.concatInstalled} concatModels={gfx?.concatModels || {}} />
        </div>
        <small className="qgfxabout">{LAYOUT_INFO[layout]?.hint}</small>
      </div>
      <div className="qplanrow">
        <label>On screen</label>
        <div className="qplanseg">
          {[["strap", "Name strap", "The speaker's name and title when they start talking"], ["opener", "Opener", "An animated title before the video"], ["closer", "Closer", "An end card after the video"], ["speakers", "Speaker card", "The speakers' photos and names at the start"]].map(([k, name, about]) => (
            <button key={k} type="button" title={about} disabled={locked} className={screen[k] ? "on" : ""} aria-pressed={!!screen[k]} onClick={() => setScreen((x) => ({ ...x, [k]: !x[k], touched: true }))}>{name}</button>
          ))}
        </div>
      </div>
      <div className="qplanrow">
        <label>Graphics</label>
        <div className="qplanseg">
          <button type="button" disabled={locked} className={!own ? "on" : ""} aria-pressed={!own} onClick={() => setOwn(false)}>App's default</button>
          <button type="button" disabled={locked} className={own ? "on" : ""} aria-pressed={own} onClick={() => setOwn(true)}>My own prompt</button>
        </div>
        {own ? (
          <textarea className="qgfxbrief" rows={3} value={brief} disabled={locked} maxLength={1500} aria-label="Your prompt for the slides"
            placeholder="Describe the slides: e.g. 4 slides, numbers as big stat tiles, end on his quote, bold and short words" onChange={(e) => setBrief(e.target.value)} />
        ) : (
          <small className="qgfxabout">The app designs a slide for each point, from what is said.</small>
        )}
      </div>
      {scenes.length > 0 && (state === "planned" || state === "done" || (state === "making" && job.stage === "render")) && (
        <div className="qplanrow">
          <label>Planned scenes · {scenes.length}</label>
          <SceneList scenes={scenes} />
          {state === "planned" && <small className="qgfxabout">{stale ? "You changed the Short or the prompt: plan the scenes again." : `Happy with them? Make the video, or plan them again${SHOW_GRAPHIC_TAB ? ", or change them one by one in the Graphic video tab" : ""}.`}</small>}
        </div>
      )}
      {state === "making" && (
        <div className="qgfxjob" role="status">
          <span>{job.stage === "render" ? "Making the video: " : ""}{job.step || "Starting…"}</span>
          <i style={{ "--p": `${Math.round((job.progress || 0) * 100)}%` }} />
        </div>
      )}
      {state === "done" && job.url && <video className={`qgfxvideo${short?.aspect === "16:9" ? " land" : ""}`} src={job.url} controls playsInline preload="metadata" />}
      <div className="qplanfoot">
        {state === "making" ? (
          <button type="button" className="ghost sm" onClick={job.onStop}><Icon name="stop" size={13} /> Stop</button>
        ) : state === "done" ? (
          <button type="button" className="ghost sm" onClick={onOpen}><Icon name="check" size={14} /> Made · Open Graphic Shorts</button>
        ) : state === "planned" && !stale ? (
          <>
            <button type="button" className="qplango" onClick={() => onMake({ ...settings(), stage: "render" })}>
              <Icon name="film" size={14} /> Make graphic video
            </button>
            <button type="button" className="ghost sm" onClick={() => (setPlannedFor(planKey), onMake({ ...settings(), stage: "plan" }))}>Plan again</button>
          </>
        ) : (
          <button type="button" className="qplango" disabled={!short || (own && !brief.trim())} onClick={() => (setPlannedFor(planKey), onMake({ ...settings(), stage: "plan" }))}>
            <Icon name="sparkle" size={14} /> {state === "planned" ? "Plan the scenes again" : "Plan the scenes"}
          </button>
        )}
        {state === "error" && <small>{job.error || "Didn't work. Try again."}</small>}
      </div>
    </div>
  );
}

// The AIs the chat can use (server/project-chat.js): [{ id, label, installed, models: [{ id, name, note }] }].
// A choice is "provider:model", e.g. "claude:sonnet" or "grok:" (Grok's own default).
let providersCache = null;
const FALLBACK = [{ id: "claude", label: "Claude", installed: true, models: [{ id: "", name: "Default", note: "" }] }];
const split = (pick) => {
  const k = String(pick || "claude:").indexOf(":");
  return k < 0 ? ["claude", ""] : [pick.slice(0, k), pick.slice(k + 1)];
};
function pickName(providers, pick) {
  const [pv, m] = split(pick);
  const p = providers.find((x) => x.id === pv);
  const model = p?.models.find((x) => x.id === m);
  return `${p?.label || pv} · ${model?.name || m || "Default"}`;
}

const toSec = (t) => t.split(":").reduce((a, b) => a * 60 + +b, 0);
const TIME = /\[(\d{1,2}:\d{2}(?::\d{2})?)(?:\s*[-–]\s*(\d{1,2}:\d{2}(?::\d{2})?))?\]/g;

// **bold** and [m:ss] (or [m:ss–m:ss]) inside one line of an answer
function inline(text, onSeek, key) {
  const out = [];
  let k = 0;
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  for (const part of parts) {
    if (/^\*\*[^*]+\*\*$/.test(part)) {
      out.push(<b key={`${key}-${k++}`}>{part.slice(2, -2)}</b>);
      continue;
    }
    let from = 0;
    for (const m of part.matchAll(TIME)) {
      out.push(part.slice(from, m.index));
      const times = [m[1], m[2]].filter(Boolean);
      out.push(
        <span key={`${key}-${k++}`} className="qchattimes">
          {times.map((t, i) => (
            <button key={i} type="button" className="qchattime" onClick={() => onSeek(toSec(t))} title={`Play from ${t}`}>
              <Icon name="play" size={10} /> {t}
            </button>
          ))}
        </span>,
      );
      from = m.index + m[0].length;
    }
    out.push(part.slice(from));
  }
  return out;
}

// paragraphs and "- " bullets
function Answer({ text, onSeek }) {
  const blocks = [];
  let list = null;
  text.split("\n").forEach((line, i) => {
    const bullet = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (bullet) {
      if (!list) blocks.push((list = { ul: [] }));
      list.ul.push(inline(bullet[1], onSeek, i));
    } else if (line.trim()) {
      list = null;
      blocks.push({ p: inline(line.replace(/^#+\s*/, ""), onSeek, i) });
    } else list = null;
  });
  return blocks.map((b, i) => (b.ul ? <ul key={i}>{b.ul.map((x, j) => <li key={j}>{x}</li>)}</ul> : <p key={i}>{b.p}</p>));
}

export default function ChatPanel({ projectId, src, title, onSeek, onClose, chat, model: pick, signals = [], speakers = [], chapters = [], plans = {}, onCreate, onOpenShorts, onSaveChapters, send, onSent, facts, shorts = [], graphics = {}, onMakeGraphic, onOpenGraphic }) {
  const own = useState([]);
  const ownModel = useState("claude:");
  const [model, setModel] = pick || ownModel;
  const [providers, setProviders] = useState(providersCache || FALLBACK);
  useEffect(() => {
    if (providersCache) return;
    api.get("/api/ai-chat/providers").then((x) => x?.providers?.length && setProviders((providersCache = x.providers))).catch(() => {});
  }, []);
  const [msgs, setMsgs] = chat || own; // { role, text, error? }
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [chapForm, setChapForm] = useState(false); // the chapters form, open or closed
  const ranked = rankIdeas(facts, chapters.length);
  const makeChapters = (t) => (setChapForm(false), ask(`Make chapters · ${t}`));
  const stopper = useRef(null);
  const list = useRef(null);
  const box = useRef(null);
  const stuck = useRef(true); // keep the newest words in view unless the reader scrolled up

  useEffect(() => () => stopper.current?.abort(), []);
  // a request from the page (for example "a Short of this chapter"): asked once, then cleared
  useEffect(() => {
    if (send?.form === "chapters") return void (onSent?.(), setChapForm(true));
    if (!send?.text || busy) return;
    onSent?.();
    ask(send.text);
  }, [send, busy]);
  // the chapters form opens at the end of the list: bring it into view
  useEffect(() => {
    if (chapForm) list.current?.querySelector(".qchapform")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [chapForm]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = list.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  }, [msgs]);

  async function ask(text) {
    const q = text.trim();
    if (!q || busy) return;
    const history = [...msgs.filter((m) => !m.error), { role: "user", text: q }];
    setMsgs([...msgs, { role: "user", text: q }, { role: "assistant", text: "", model, at: Date.now() }]);
    setDraft("");
    setBusy(true);
    stuck.current = true;
    const ctl = new AbortController();
    stopper.current = ctl;
    const put = (fn) => setMsgs((all) => all.map((m, i) => (i === all.length - 1 ? fn(m) : m)));
    try {
      const r = await fetch(`/api/signals1/${projectId}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: history.map(({ role, text }) => ({ role, text })), src, provider: split(model)[0], model: split(model)[1] }),
        signal: ctl.signal,
      });
      if (!r.ok) {
        const e = await r.json().catch(() => ({}));
        throw new Error(r.status === 401 ? "Sign in again to use the chat." : e.error || `The chat answered ${r.status}.`);
      }
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const piece = dec.decode(value, { stream: true });
        put((m) => ({ ...m, text: m.text + piece }));
      }
      put((m) => (m.text.trim() ? m : { ...m, text: "No answer came back. Try again.", error: true }));
    } catch (e) {
      if (e.name === "AbortError") put((m) => ({ ...m, text: m.text ? `${m.text}\n\n(stopped)` : "Stopped.", stopped: true, error: !m.text }));
      else put((m) => ({ ...m, text: m.text ? `${m.text}\n\n${e.message}` : e.message, error: true }));
    } finally {
      setBusy(false);
      stopper.current = null;
      box.current?.focus();
    }
  }

  return (
    <aside className="qchat" aria-label="AI chat">
      <header className="qchathead">
        <span className="qchatmark" aria-hidden="true"><Icon name="chat" size={16} /></span>
        <span className="qchattitle">
          <b>Ask AI</b>
          <small>Shorts, chapters and graphic videos</small>
        </span>
        {msgs.length > 0 && (
          <button type="button" className="iconbtn" title="New chat" aria-label="New chat" disabled={busy} onClick={() => setMsgs([])}>
            <Icon name="new" size={15} />
          </button>
        )}
        <button type="button" className="iconbtn" title="Close" aria-label="Close the chat" onClick={onClose}>
          <Icon name="x" size={15} />
        </button>
      </header>

      <div className="qchatlist" ref={list} onScroll={(e) => (stuck.current = e.currentTarget.scrollHeight - e.currentTarget.scrollTop - e.currentTarget.clientHeight < 40)} aria-live="polite">
        {!msgs.length && (
          <div className="qchatempty">
            <p>
              What kind of Short should we make from <b>{title}</b>? Pick one to start, or just tell me. I'll plan it; you press Create Short.
            </p>
            <div className="qchatideas">
              {ranked.map(({ x: [k, name, about, q], why, best, thin }) => (
                <button key={k} type="button" className={`${best ? "best" : ""}${thin ? " thin" : ""}`} onClick={() => ask(q)} title={about}>
                  <span className="qideahead">
                    <b>{name}</b>
                    {best && <em><Icon name="star" size={10} /> Best fit</em>}
                  </span>
                  <small>{about}</small>
                  {why && <i>{why}</i>}
                </button>
              ))}
            </div>
            <button type="button" className="qchatchapters" onClick={() => setChapForm(true)}>
              <Icon name="list" size={16} />
              <span>
                <b>{chapters.length ? "Redo the chapters" : "Make chapters"}</b>
                <small>Split the session into parts: by topic, speaker, question or story</small>
              </span>
            </button>
            <button type="button" className="qchatchapters" onClick={() => ask("Make a graphic video from a Short.")}>
              <Icon name="sparkle" size={16} />
              <span>
                <b>Graphic video</b>
                <small>{shorts.length ? `Turn a Short into animated scenes · ${shorts.length} Short${shorts.length > 1 ? "s" : ""} made` : "Animated scenes from a Short: make a Short first"}</small>
              </span>
            </button>
          </div>
        )}
        {msgs.map((m, i) =>
          m.role === "user" ? (
            <div key={i} className="qmsg me">{m.text}</div>
          ) : (
            <div key={i} className={`qmsg ai${m.error ? " err" : ""}`}>
              {m.text ? (
                pieces(m.text).map((x, j) =>
                  x.plan ? (
                    <PlanCard key={j} plan={x.plan} signals={signals} speakers={speakers} chapters={chapters} state={plans[`${m.at || i}-${j}`]} onCreate={(plan) => onCreate?.(plan, `${m.at || i}-${j}`)} onOpen={onOpenShorts} />
                  ) : x.graphic ? (
                    <GraphicCard key={j} projectId={projectId} plan={x.graphic} shorts={shorts} job={graphics[`${m.at || i}-${j}`]} onMake={(g) => onMakeGraphic?.(g, `${m.at || i}-${j}`)} onOpen={onOpenGraphic} />
                  ) : x.chapters?.chapters ? (
                    <ChaptersCard key={j} block={x.chapters} saved={chapters.length} state={plans[`${m.at || i}-${j}`]} onSave={(list, style) => onSaveChapters?.(list, style, `${m.at || i}-${j}`)} />
                  ) : Array.isArray(x.options) ? (
                    <Choices key={j} groups={x.options} done={i < msgs.length - 1 || busy} onSend={(t) => ask(t)} />
                  ) : x.pending ? (
                    <p key={j} className="qplanwait"><span className="qloader" aria-hidden="true" /> {x.pending === "chapters" ? "Writing the chapters…" : x.pending === "graphic" ? "Writing the graphic video plan…" : x.pending === "options" ? "Writing the choices…" : "Writing the plan…"}</p>
                  ) : (
                    <Answer key={j} text={x.text} onSeek={onSeek} />
                  ),
                )
              ) : (
                <span className="qchatdots" aria-label="Thinking"><i /><i /><i /></span>
              )}
              {m.text && !m.error && <small className="qmsgby">{pickName(providers, m.model)}</small>}
            </div>
          ),
        )}
        {graphics.page && (
          <div className="qmsg ai">
            <GraphicCard projectId={projectId} plan={{}} shorts={shorts} job={graphics.page} onMake={() => {}} onOpen={onOpenGraphic} />
          </div>
        )}
        {chapForm && (
          <div className="qchapform">
            <div className="qplanhead">
              <Icon name="list" size={14} />
              <span>Make chapters</span>
              {chapters.length > 0 && <em>Replaces the {chapters.length} saved</em>}
            </div>
            <Choices groups={chapterGroups(facts)} sendLabel="Make chapters" onSend={makeChapters} onCancel={() => setChapForm(false)} />
          </div>
        )}
      </div>

      <div className="qchatcompose">
        {msgs.length > 0 && (
          <div className="qchatchips" aria-label="Kinds of Short">
            <button type="button" className="chap" title="Split the session into chapters" disabled={busy} onClick={() => setChapForm(true)}>
              <Icon name="list" size={12} /> Chapters
            </button>
            <button type="button" className="chap" title="Turn a Short made here into an animated graphic video" disabled={busy} onClick={() => ask("Make a graphic video from a Short.")}>
              <Icon name="sparkle" size={12} /> Graphic video
            </button>
            {ranked.map(({ x: [k, name, about, q], why, best, thin }) => (
              <button key={k} type="button" className={`${best ? "best" : ""}${thin ? " thin" : ""}`} title={`${about}${why ? ` · ${why}` : ""}`} disabled={busy} onClick={() => ask(q)}>
                {best && <Icon name="star" size={10} />}
                {name}
              </button>
            ))}
          </div>
        )}
        <form className="qchatask" onSubmit={(e) => (e.preventDefault(), ask(draft))}>
          <textarea
            ref={box}
            rows={1}
            value={draft}
            placeholder="What Short should we make?"
            aria-label="Your question"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && (e.preventDefault(), ask(draft))}
          />
          {busy ? (
            <button type="button" className="qchatsend stop" title="Stop" aria-label="Stop the answer" onClick={() => stopper.current?.abort()}>
              <Icon name="stop" size={14} />
            </button>
          ) : (
            <button type="submit" className="qchatsend" title="Send" aria-label="Send" disabled={!draft.trim()}>
              <Icon name="send" size={15} />
            </button>
          )}
        </form>
        <div className="qchatfoot">
          <label className="qchatmodel" title="The AI and model that answer">
            <span className="sr-only">AI and model</span>
            <select value={model} onChange={(e) => setModel(e.target.value)} aria-label="AI and model">
              {providers.map((pv) => (
                <optgroup key={pv.id} label={pv.installed ? pv.label : `${pv.label} (not installed)`}>
                  {pv.models.map((m) => (
                    <option key={m.id} value={`${pv.id}:${m.id}`} disabled={!pv.installed}>
                      {pv.label} · {m.name}
                      {m.note ? ` (${m.note})` : ""}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            <b aria-hidden="true">{pickName(providers, model)}</b>
            <Icon name="chevdown" size={12} />
          </label>
          <small>Enter to send · Shift+Enter: new line</small>
        </div>
      </div>
    </aside>
  );
}
