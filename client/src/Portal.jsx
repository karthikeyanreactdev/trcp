// The studio's front door after sign-in: GFTN forums → a forum's videos → pick sessions → editor.
//   /forums             forums (past and ongoing, only those with replays)
//   /forums/<id>        the videos made for that forum, and "Create video"
//   /forums/<id>/new    the forum's sessions with replays: search and filters (day, stage, topic, access, Signals);
//                       the picked sessions become one Signals v1 project (one video each, on one timeline)
//   /forums/<id>/add/<project>   the same, adding the picked sessions to that project
import { ask } from "./dialog.jsx";
import { useEffect, useMemo, useRef, useState } from "react";
import Icon from "./Icon.jsx";
import { go, onRoute } from "./route.js";
import { AppBar } from "./AppBar.jsx";
import { api, fmt, waitForJob } from "./api.js";
import {
  accessOf, accessOptions, canFetchReplay, dayOptions, filterSessions, forumAgenda, hasReplay, hasSignals, hhmm, listForums, people,
  replayLinks, sessionSignals, stageOptions, topicOptions, topicWord,
} from "./gftn/api.js";
import { getConfig } from "./gftn/session.js";
import { CATEGORY_LABEL, TOPIC_LABEL } from "./gftn/signal.js";
import { PROGRAMS_ONLY } from "./ui.js";
import QuantumField from "./QuantumField.jsx";
import { ProgramProjects, ProgramSettings } from "./ProgramTabs.jsx";
import SessionImage from "./SessionImage.jsx";
import SignalsPulse from "./SignalsPulse.jsx";
import ProgramProject from "./ProgramProject.jsx";

function dateRange(e) {
  return String(e.displaydate || [e.sdate, e.edate].filter(Boolean).map((d) => d.slice(0, 10)).join(" – ")).replace(/​/g, "");
}

export function Shell({ title, kicker, back, actions, children, side, className = "" }) {
  return (
    <div className={`portal gq${side ? " withside" : ""} ${className}`.trim()}>
      <QuantumField />
      <AppBar />
      <main className="portalmain">
        <div className="portalhead">
          <div>
            {back && (
              <a className="backlink" href={back.href}>
                <Icon name="prev" size={14} /> {back.label}
              </a>
            )}
            {kicker && <span className="gqkicker">{kicker}</span>}
            <h1>{title}</h1>
          </div>
          {actions}
        </div>
        {children}
      </main>
      {side}
    </div>
  );
}

function Loading({ text = "Loading…" }) {
  return <p className="portalnote">{text}</p>;
}

function Failed({ error, retry }) {
  return (
    <div className="authmsg err portalerr" role="alert">
      {error}
      {retry && (
        <button className="ghost sm" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}

// ---------- forums ----------

function Forums() {
  const [state, setState] = useState({ loading: true });
  const load = () => {
    setState({ loading: true });
    listForums()
      .then(async (forums) => {
        // only forums with at least one replay (asked per forum)
        const withCounts = await Promise.all(
          forums.map((f) =>
            forumAgenda(f.id)
              .then(({ sessions }) => ({ ...f, replays: sessions.filter(hasReplay).length }))
              .catch(() => ({ ...f, replays: null })),
          ),
        );
        setState({ forums: withCounts.filter((f) => f.replays !== 0) });
      })
      .catch((e) => setState({ error: e.status === 403 && !getConfig().dataApiKey ? "GFTN refused the list of events: this app has no events API key for the live server yet. Add it to .env.local (GFTN_DATA_API_KEY) and restart the app." : e.message }));
  };
  useEffect(load, []);

  return (
    <Shell title={PROGRAMS_ONLY ? "Programs" : "Forums"} kicker="GFTN" actions={state.forums?.length ? <span className="gqcount"><b>{state.forums.length}</b> with replays</span> : null}>
      <p className="portalnote">{PROGRAMS_ONLY ? "Past and ongoing programs that have session replays." : "Past and ongoing forums that have session replays. Pick one to see its videos or make a new one."}</p>
      {state.loading && <Loading text={PROGRAMS_ONLY ? "Loading programs and their replays…" : "Loading forums and their replays…"} />}
      {state.loading && (
        <div className="forumgrid" aria-hidden="true">
          {Array.from({ length: 6 }, (_, i) => <div key={i} className="forumcard gqskel"><div className="forumimg" /><div className="forumbody"><i /><i /></div></div>)}
        </div>
      )}
      {state.error && <Failed error={state.error} retry={load} />}
      {state.forums && !state.forums.length && <p className="portalnote">{PROGRAMS_ONLY ? "No program has replays yet." : "No forum has replays yet."}</p>}
      <div className="forumgrid">
        {state.forums?.map((f) => (
          // new UI: a program opens its sessions (/programs/<id>)
          <a key={f.id} className="forumcard gqspot" href={PROGRAMS_ONLY ? `/programs/${f.id}` : `/forums/${f.id}`}>
            <div className="forumimg"><SessionImage src={f.thumbnail} size={28} /><span className="gqsheen" />
              <div className="forumtags">
                {f.phase === "live" ? <span className="pill live">Live</span> : <span className="pill">Past</span>}
                {f.replays != null && <span className="pill soft">{f.replays} replays</span>}
              </div>
            </div>
            <div className="forumbody">
              <b>{f.title}</b>
              <span>{[dateRange(f), f.city || f.country].filter(Boolean).join(" · ")}</span>
            </div>
          </a>
        ))}
      </div>
    </Shell>
  );
}

// ---------- one forum: our videos ----------

function Forum({ id }) {
  const [agenda, setAgenda] = useState(null);
  const [projects, setProjects] = useState(null);
  const [error, setError] = useState("");
  const load = () => {
    setError("");
    // asked from GFTN every time the forum is opened
    forumAgenda(id).then(setAgenda).catch((e) => setError(e.message));
    api.get(`/api/gftn/events/${id}/projects`).then(setProjects).catch((e) => setError(e.message));
  };
  useEffect(load, [id]);
  async function remove(p) {
    const n = p.renders.length;
    if (!(await ask(`Delete the project “${p.title}”${n ? ` and its ${n} finished video${n === 1 ? "" : "s"}` : ""}? This can't be undone. The session's original video is kept.`, { ok: "Delete", danger: true }))) return;
    try {
      await api.del(`/api/signals1/${p.id}`);
      setProjects((list) => list.filter((x) => x.id !== p.id));
    } catch (e) {
      setError(e.message);
    }
  }
  const ev = agenda?.event || {};
  const renders = (projects || []).flatMap((p) => p.renders.map((r) => ({ ...r, project: p })));

  return (
    <Shell
      title={ev.title || "Forum"}
      back={{ href: "/forums", label: "Forums" }}
      actions={
        <a className="btn big" href={`/forums/${id}/new`}>
          <Icon name="plus" /> Create video
        </a>
      }
    >
      {ev.title && <p className="portalnote">{[dateRange(ev), ev.city, agenda ? `${agenda.sessions.filter(hasReplay).length} session replays` : ""].filter(Boolean).join(" · ")}</p>}
      {error && <Failed error={error} retry={load} />}

      <h2 className="portalh2">Videos</h2>
      {!projects && !error && <Loading />}
      {projects && !renders.length && <p className="portalnote">No finished videos yet. Use Create video to start one from this forum's sessions.</p>}
      <div className="videogrid">
        {renders.map((r) => (
          <div key={`${r.project.id}-${r.id}`} className="videocard">
            <video src={r.url} controls preload="metadata" poster={r.project.thumbnail || undefined} />
            <b>{r.title || r.project.title}</b>
            <span>
              {r.aspect} · {fmt(r.duration || 0)} · {new Date(r.createdAt).toLocaleDateString()}
            </span>
            <div className="row">
              <a className="btn ghost sm" href={`/signals/${r.project.id}`}>
                <Icon name="edit" size={14} /> Edit
              </a>
              <a className="btn ghost sm" href={r.url} download>
                <Icon name="download" size={14} /> Download
              </a>
            </div>
          </div>
        ))}
      </div>

      {projects?.length > 0 && (
        <>
          <h2 className="portalh2">Projects</h2>
          <div className="projlist">
            {projects.map((p) => (
              <div key={p.id} className="projitem">
                <a className="projrow" href={`/signals/${p.id}`}>
                  <b>{p.title}</b>
                  <span>
                    {p.videos > 1 ? `${p.videos} sessions · ` : ""}{p.renders.length} video{p.renders.length === 1 ? "" : "s"} · {fmt(p.duration || 0)} · edited {new Date(p.updatedAt).toLocaleString()}
                  </span>
                </a>
                <button className="iconbtn danger" onClick={() => remove(p)} title="Delete this project" aria-label={`Delete the project ${p.title}`}><Icon name="trash" /></button>
              </div>
            ))}
          </div>
        </>
      )}
    </Shell>
  );
}

// ---------- pick sessions ----------

// a session's poster; the icon when there is none or it fails to load
function Thumb({ src, icon }) {
  const [bad, setBad] = useState(false);
  if (!src || bad) return <div className="sessthumb empty"><Icon name={icon} /></div>;
  return <img className="sessthumb" src={src} alt="" loading="lazy" onError={() => setBad(true)} />;
}

// What was said in a picked session: its Signals, asked from GFTN when the session is clicked.
function SessionSignals({ eventId, session }) {
  const [state, setState] = useState({ loading: true });
  const load = () => {
    let off = false;
    setState({ loading: true });
    sessionSignals(eventId, session)
      .then((list) => !off && setState({ list }))
      .catch((e) => !off && setState({ error: e.message }));
    return () => (off = true);
  };
  useEffect(load, [eventId, session.id]);
  if (state.loading) return <p className="sesssignals" role="status">Getting this session's Signals…</p>;
  if (state.error) return <p className="sesssignals err" role="alert">Signals didn't load: {state.error} <button className="linkbtn" onClick={load}>Try again</button></p>;
  if (!state.list.length) return <p className="sesssignals">No Signals for this session.</p>;
  // two Signals that say nearly the same thing: show which is a near-copy of which
  const words = (q) => new Set((q || "").toLowerCase().match(/[a-z0-9']+/g) || []);
  const ws = state.list.map((x) => words(x.quote));
  const sameAs = state.list.map((x, i) => {
    for (let j = 0; j < state.list.length; j++) {
      if (j === i) continue;
      const a = ws[i], b = ws[j];
      let n = 0;
      for (const w of a) if (b.has(w)) n++;
      if (n / Math.min(a.size, b.size || 1) > 0.6) return state.list[j];
    }
    return null;
  });
  const kinds = Object.entries(state.list.reduce((m, x) => ((m[x.category] = (m[x.category] || 0) + 1), m), {}));
  const num = (x) => x.number && `#${String(x.number).padStart(4, "0")}`;
  return (
    <div className="sesssignals">
      <div className="sigtitle">
        <span><b>{state.list.length} Signal{state.list.length === 1 ? "" : "s"}</b> from this session</span>
        <span className="sigcounts">
          {kinds.map(([k, n]) => (
            <span key={k} className={`sigcount k-${k}`}>{n} {CATEGORY_LABEL[k] || k}</span>
          ))}
        </span>
        <small>Each one can be a line in the Short.</small>
      </div>
      <ul className="siglist">
        {state.list.map((x, i) => (
          <li key={x.id} className={`sigcard k-${x.category}`}>
            <header>
              <span className="sigkind">{CATEGORY_LABEL[x.category] || x.category}</span>
              {num(x) && <span className="signum">{num(x)}</span>}
            </header>
            <q>{x.quote}</q>
            {(x.speakerName || x.topic || sameAs[i]) && (
              <footer>
                {x.speakerName && <span className="sigwho"><Icon name="mic" size={12} /> {x.speakerName}</span>}
                {x.topic && TOPIC_LABEL[x.topic] && <span>{TOPIC_LABEL[x.topic]}</span>}
                {sameAs[i] && <span className="sigdup" title="These two say nearly the same thing: you probably want only one in the Short">Similar to {num(sameAs[i]) || "another"}</span>}
              </footer>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

const NO_FILTERS = { query: "", day: "", stage: "", topic: "", access: "", signals: "", ready: false };

// One filter menu; left out when there is nothing to choose between.
function FilterMenu({ label, all, options, value, onChange }) {
  if (options.length < 2) return null;
  return (
    <select className={value ? "on" : ""} value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
      <option value="">{all}</option>
      {options.map((o) => {
        const [v, text] = Array.isArray(o) ? o : [o, o];
        return <option key={v} value={v}>{text}</option>;
      })}
    </select>
  );
}

function PickSessions({ id, into }) {
  const [agenda, setAgenda] = useState(null);
  const [target, setTarget] = useState(null); // adding to a project: it, and the sessions it has
  const [error, setError] = useState("");
  const inProject = useMemo(() => new Set((target?.sources || []).map((v) => v.gftn?.sessionId).filter(Boolean)), [target]);
  useEffect(() => {
    if (into) api.get(`/api/signals1/${into}`).then(setTarget).catch((e) => setError(e.message));
  }, [into]);
  const [filters, setFilters] = useState(NO_FILTERS);
  const set = (patch) => setFilters((f) => ({ ...f, ...patch }));
  const [picked, setPicked] = useState([]);
  const [job, setJob] = useState(null);

  useEffect(() => {
    forumAgenda(id).then(setAgenda).catch((e) => setError(e.message));
  }, [id]);

  const withReplay = useMemo(() => (agenda?.sessions || []).filter(hasReplay), [agenda]);
  // Choices come from the whole programme, so no stage looks missing; each says how many replays it has.
  const options = useMemo(() => {
    const all = agenda?.sessions || [];
    const counted = (names, key) =>
      names.map((name) => {
        const n = withReplay.filter((s) => String(s[key] || "").trim() === name).length;
        return [name, `${name} (${n || "no replays"})`];
      });
    const topics = topicOptions(all);
    return {
      days: dayOptions(all),
      stages: counted(stageOptions(all), "stage"),
      topics: counted(topics, "category"),
      topicLabel: topicWord(topics),
      access: accessOptions(all),
      signals: [true, false].every((v) => withReplay.some((s) => hasSignals(s) === v)) ? [["yes", "With Signals"], ["no", "Without Signals"]] : [],
      ready: withReplay.filter(canFetchReplay).length,
    };
  }, [agenda, withReplay]);
  const { topicLabel } = options;
  const rows = useMemo(() => filterSessions(withReplay, filters), [withReplay, filters]);
  // sessions the filters do find, when none of them has a replay
  const noReplay = rows.length || filters.ready ? 0 : filterSessions(agenda?.sessions || [], { ...filters, replayOnly: false }).length;
  const filtered = Object.keys(NO_FILTERS).some((k) => (k === "query" ? filters.query.trim() : filters[k]));
  const byId = useMemo(() => new Map(withReplay.map((s) => [s.id, s])), [withReplay]);
  const toggle = (sid) => setPicked((p) => (p.includes(sid) ? p.filter((x) => x !== sid) : [...p, sid]));
  const locked = (s) => !canFetchReplay(s) || inProject.has(s.id);

  async function start() {
    const chosen = picked.map((sid) => byId.get(sid)).filter(Boolean);
    setJob({ step: "Getting the replays and Signals…", progress: 0, log: [] });
    setError("");
    try {
      const items = [];
      for (const s of chosen) {
        setJob((j) => ({ ...j, step: `Getting “${s.title}”…` }));
        const [links, signals] = await Promise.all([
          replayLinks(s.video.id),
          sessionSignals(id, s).catch(() => []), // a session without Signals is fine
        ]);
        if (!links.fileUrl) throw new Error(`“${s.title}” has no replay video link.`);
        items.push({ session: s, fileUrl: links.fileUrl, subtitleUrl: links.subtitleUrl, signals: signals.map((x) => ({ kind: x.category, text: x.quote, speakerName: x.speakerName })) });
      }
      const { jobId } = await api.post("/api/gftn/import", { event: { ...agenda.event, id }, sessions: agenda.sessions, items, ...(into ? { projectId: into } : {}) });
      const result = await waitForJob(jobId, (j) => setJob(j));
      const first = result?.projects?.[0];
      if (first) go(`/signals/${first}`);
    } catch (e) {
      setError(e.message);
      setJob(null);
    }
  }

  return (
    <Shell
      title={into ? `Add sessions to “${target?.title || "the project"}”` : "Create video"}
      back={into ? { href: `/signals/${into}`, label: target?.title || "Project" } : { href: `/forums/${id}`, label: agenda?.event?.title || "Forum" }}
      actions={
        <button className="big" disabled={!picked.length || !!job} onClick={start}>
          {job ? "Preparing…" : picked.length ? `${into ? "Add" : "Continue with"} ${picked.length} session${picked.length === 1 ? "" : "s"}` : "Pick sessions"}
          {!job && <Icon name="next" />}
        </button>
      }
    >
      <p className="portalnote">
        {into
          ? "Pick the sessions to add. Their replays go after the project's videos, and their Signals are added to its list."
          : "Pick one or more sessions. They become one project: their replays sit one after another (each clip is cut from its own replay), and the Signals of every session are listed together, so one video can use lines from all of them."}
      </p>
      {error && <Failed error={error} />}
      {job && (
        <div className="jobbox">
          <div className="jobbar">
            <div style={{ width: `${Math.round((job.progress || 0) * 100)}%` }} />
          </div>
          <span>{job.step}</span>
          {job.log?.length > 0 && <pre>{job.log.slice(-6).join("\n")}</pre>}
        </div>
      )}
      {!agenda && !error && <Loading text="Loading the agenda…" />}
      {agenda && (
        <>
          <div className="filters">
            <div className="searchbox">
              <Icon name="search" size={15} />
              <input
                type="text"
                placeholder="Search sessions, speakers, stages"
                value={filters.query}
                onChange={(e) => set({ query: e.target.value })}
                onKeyDown={(e) => e.key === "Escape" && set({ query: "" })}
                aria-label="Search sessions"
              />
              {filters.query && <button className="linkbtn" onClick={() => set({ query: "" })} aria-label="Clear search"><Icon name="x" size={14} /></button>}
            </div>
            {options.days.length > 1 && (
              <div className="daytabs" role="group" aria-label="Day">
                {[{ value: "", label: "All" }, ...options.days].map((d) => (
                  <button key={d.value} aria-pressed={filters.day === d.value} className={filters.day === d.value ? "on" : ""} onClick={() => set({ day: d.value })}>
                    {d.label} {d.sub && <small>{d.sub}</small>}
                  </button>
                ))}
              </div>
            )}
            <FilterMenu label="Stage" all="All stages" options={options.stages} value={filters.stage} onChange={(stage) => set({ stage })} />
            <FilterMenu label={topicLabel} all={topicLabel === "Rewiring" ? "All Rewirings" : "All topics"} options={options.topics} value={filters.topic} onChange={(topic) => set({ topic })} />
            <FilterMenu label="Access" all="All access" options={options.access} value={filters.access} onChange={(access) => set({ access })} />
            <FilterMenu label="Signals" all="Signals: any" options={options.signals} value={filters.signals} onChange={(signals) => set({ signals })} />
            {options.ready < withReplay.length && (
              <label className="readyonly">
                <input type="checkbox" checked={filters.ready} onChange={(e) => set({ ready: e.target.checked })} /> Only replays I can open ({options.ready})
              </label>
            )}
            {filtered && <button className="linkbtn" onClick={() => setFilters(NO_FILTERS)}>Clear filters</button>}
          </div>
          <p className="portalnote">
            {rows.length} of {withReplay.length} sessions with replays{picked.length ? ` · ${picked.length} picked` : ""}
            {picked.length > 0 && (
              <button className="linkbtn" onClick={() => setPicked([])}>
                Unpick all
              </button>
            )}
          </p>
          <div className="sessionlist">
            {rows.map(({ s, via }) => {
              const on = picked.includes(s.id);
              const ppl = people(s);
              const no = locked(s);
              return (
                <div key={s.id} className={`sesscard${on ? " on" : ""}${no ? " locked" : ""}`}>
                <label className={`sessionrow${on ? " on" : ""}${no ? " locked" : ""}`} title={inProject.has(s.id) ? "Already in the project." : no ? "Your account can't open this replay." : undefined}>
                  <input type="checkbox" className="sesscheck" checked={on} disabled={no || !!job} onChange={() => toggle(s.id)} />
                  <Thumb src={s.video?.thumbnail_url} icon={no ? "lock" : "film"} />
                  <div className="sessbody">
                    <span className="sesswhen">
                      {[s.session_date && new Date(`${s.session_date.slice(0, 10)}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" }), s.stime && `${hhmm(s.stime)}–${hhmm(s.etime)}`].filter(Boolean).join(" · ")}
                    </span>
                    <b>{s.title}</b>
                    {ppl.length > 0 && <span className="sesspeople"><Icon name="mic" size={13} /> {ppl.map((p) => p.name).join(", ")}</span>}
                    <span className="sesschips">
                      {s.stage && <span className="chip">{s.stage}</span>}
                      {s.category && <span className="chip">{s.category}</span>}
                      {accessOf(s) && <span className={`chip${/premium/i.test(accessOf(s)) ? " gold" : ""}`}>{accessOf(s)}</span>}
                      {hasSignals(s) && <span className="chip sig"><SignalsPulse width={20} /> Signals</span>}
                    </span>
                    {via.length > 0 && <span className="sessvia">With {via.join(", ")}</span>}
                    {no && <span className="sessvia">{inProject.has(s.id) ? "In the project already" : "Replay locked for this account"}</span>}
                  </div>
                </label>
                {on && <SessionSignals eventId={id} session={s} />}
                </div>
              );
            })}
            {!rows.length && <p className="portalnote">{noReplay ? `${noReplay} session${noReplay === 1 ? " matches" : "s match"}, but without a replay on GFTN yet, so no video can be made.` : "No sessions match your search or filters."}{filtered && <> <button className="linkbtn" onClick={() => setFilters(NO_FILTERS)}>Clear filters</button></>}</p>}
          </div>
        </>
      )}
    </Shell>
  );
}

// ---------- new UI, step 2: one program's sessions ----------
// Every session of the program (from the GFTN agenda, asked each time), with search, day tabs and
// filters. Nothing is picked or made here yet.
const DAY_FMT = { day: "numeric", month: "short" };
const dayOf = (s) => (s.session_date ? new Date(`${s.session_date.slice(0, 10)}T00:00:00`).toLocaleDateString(undefined, DAY_FMT) : "");

// The program page: three tabs (Sessions, Projects, Settings), each its own address:
//   /programs/<id>   /programs/<id>/projects   /programs/<id>/settings
const PROGRAM_TABS = [
  { id: "sessions", label: "Sessions", icon: "calendar" },
  { id: "projects", label: "Projects", icon: "film" },
  { id: "settings", label: "Settings", icon: "gear" },
];

function ProgramSessions({ id, tab = "sessions" }) {
  const [agenda, setAgenda] = useState(null);
  const [error, setError] = useState("");
  const [filters, setFilters] = useState({ ...NO_FILTERS, replayOnly: false });
  const set = (patch) => setFilters((f) => ({ ...f, ...patch }));
  const [projects, setProjects] = useState(null); // our projects made from this program's sessions
  const load = () => {
    setError("");
    setAgenda(null);
    forumAgenda(id).then(setAgenda).catch((e) => setError(e.message));
    api.get(`/api/gftn/events/${id}/projects`).then(setProjects).catch(() => setProjects([]));
  };
  useEffect(load, [id]);

  const all = agenda?.sessions || [];
  const replays = useMemo(() => all.filter(hasReplay).length, [all]);
  const options = useMemo(() => {
    const topics = topicOptions(all);
    const counted = (names, key) => names.map((name) => [name, `${name} (${all.filter((s) => String(s[key] || "").trim() === name).length})`]);
    return {
      days: dayOptions(all),
      stages: counted(stageOptions(all), "stage"),
      topics: counted(topics, "category"),
      topicLabel: topicWord(topics),
      access: accessOptions(all),
      signals: [true, false].every((v) => all.some((s) => hasSignals(s) === v)) ? [["yes", "With Signals"], ["no", "Without Signals"]] : [],
    };
  }, [all]);
  // which projects each session is in (a project keeps its first session's id and every session's title)
  const projectsOf = useMemo(() => {
    const m = new Map();
    for (const s of all) {
      const title = String(s.title || "").trim();
      const of = (projects || []).filter((p) => String(p.sessionId) === String(s.id) || (title && (p.sessions || []).some((t) => String(t).trim() === title)));
      if (of.length) m.set(s.id, of);
    }
    return m;
  }, [all, projects]);
  const rows = useMemo(() => filterSessions(all, filters), [all, filters]);
  const clean = { ...NO_FILTERS, replayOnly: false };
  const filtered = Object.keys(clean).some((k) => (k === "query" ? filters.query.trim() : filters[k] !== clean[k]));
  const ev = agenda?.event || {};

  // a session → its own project (made the first time: the replay is downloaded with its
  // subtitles and Signals), then opened
  const [making, setMaking] = useState(null); // { session, step, progress, jobId? } or { session, error }
  const cancelled = useRef(false);
  async function cancelMaking() {
    cancelled.current = true;
    const jobId = making?.jobId;
    setMaking((m) => m && { ...m, stopping: true, step: "Cancelling…" });
    if (jobId) await api.post(`/api/jobs/${jobId}/stop`, {}).catch(() => {});
    else setMaking(null); // still asking GFTN for the links: nothing to stop on our side
  }
  async function openSession(s) {
    if (making && !making.error) return;
    const mine = (projects || []).find((p) => String(p.sessionId) === String(s.id) && p.videos === 1);
    if (mine) return go(`/programs/${id}/p/${mine.id}`);
    cancelled.current = false;
    setMaking({ session: s, step: "Getting the replay and its Signals…", progress: 0 });
    try {
      const [links, signals] = await Promise.all([replayLinks(s.video.id), sessionSignals(id, s).catch(() => [])]);
      if (!links.fileUrl) throw new Error("This session's replay has no video link on GFTN.");
      const items = [{ session: s, fileUrl: links.fileUrl, subtitleUrl: links.subtitleUrl, signals: signals.map((x) => ({ kind: x.category, text: x.quote, speakerName: x.speakerName })) }];
      if (cancelled.current) return;
      const { jobId } = await api.post("/api/gftn/import", { event: { ...ev, id }, sessions: all, items });
      setMaking((m) => m && { ...m, jobId });
      if (cancelled.current) await api.post(`/api/jobs/${jobId}/stop`, {}).catch(() => {});
      const result = await waitForJob(jobId, (j) => setMaking((m) => m && (m.stopping ? m : { ...m, step: j.step || m.step, progress: j.progress ?? m.progress })));
      const pid = result?.projects?.[0];
      if (!pid) throw new Error("The project wasn't made.");
      go(`/programs/${id}/p/${pid}`);
    } catch (e) {
      if (cancelled.current) return setMaking(null); // cancelled: the download and any half-made project are gone
      setMaking((m) => ({ ...m, error: e.message }));
    }
  }

  return (
    <Shell
      kicker="Program"
      title={ev.title || (error ? "Program" : "Loading…")}
      back={{ href: "/programs", label: "All programs" }}
      actions={agenda ? <span className="gqcount"><b>{all.length}</b> sessions · {replays} with replays</span> : null}
    >
      {agenda && <p className="portalnote">{[dateRange(ev), ev.city || ev.country].filter(Boolean).join(" · ") || "All sessions of this program."}</p>}
      <nav className="gqtabs" aria-label="Program">
        {PROGRAM_TABS.map((t) => (
          <a key={t.id} href={t.id === "sessions" ? `/programs/${id}` : `/programs/${id}/${t.id}`} className={tab === t.id ? "on" : ""} aria-current={tab === t.id ? "page" : undefined}>
            <Icon name={t.icon} size={15} /> {t.label}
            {t.id === "sessions" && agenda && <small>{all.length}</small>}
            {t.id === "projects" && projects && <small>{projects.length}</small>}
          </a>
        ))}
      </nav>
      {error && <Failed error={error} retry={load} />}
      {making && (
        <div className="gqmodal" role="presentation">
          <div className="gqmaking" role="dialog" aria-modal="true" aria-label="Making the project">
            <span className="gqkicker">{making.error ? "Couldn't make the project" : "New project"}</span>
            <h3>{making.session.title}</h3>
            {making.error ? (
              <>
                <p className="gqerr" role="alert">{making.error}</p>
                <div className="gqmakingbtns">
                  <button type="button" className="ghost" onClick={() => setMaking(null)}>Close</button>
                  <button type="button" onClick={() => openSession(making.session)}>Try again</button>
                </div>
              </>
            ) : (
              <>
                <p>{making.step}</p>
                <div className="gqmakingbar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((making.progress || 0) * 100)}>
                  <i style={{ width: `${Math.max(4, (making.progress || 0) * 100)}%` }} />
                </div>
                <small>The replay is downloaded once; next time the project opens at once.</small>
                <div className="gqmakingbtns">
                  <button type="button" className="ghost" onClick={cancelMaking} disabled={making.stopping}>
                    {making.stopping ? "Cancelling…" : "Cancel"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {tab === "projects" && <ProgramProjects projects={projects} projectsOf={projectsOf} sessions={all} programId={id} />}
      {tab === "settings" && <ProgramSettings id={id} event={ev} sessions={all} />}
      {tab === "sessions" && !agenda && !error && (
        <div className="gqsesslist" aria-hidden="true">
          {Array.from({ length: 6 }, (_, i) => <div key={i} className="gqsess gqskel"><div className="gqsessimg forumimg" /><div className="gqsessbody"><i /><i /></div></div>)}
        </div>
      )}
      {tab === "sessions" && agenda && (
        <>
          <div className="filters gqfilters">
            <div className="searchbox">
              <Icon name="search" size={15} />
              <input
                type="text"
                placeholder="Search sessions, speakers, stages"
                value={filters.query}
                onChange={(e) => set({ query: e.target.value })}
                onKeyDown={(e) => e.key === "Escape" && set({ query: "" })}
                aria-label="Search sessions"
              />
              {filters.query && <button className="linkbtn" onClick={() => set({ query: "" })} aria-label="Clear search"><Icon name="x" size={14} /></button>}
            </div>
            <FilterMenu label="Stage" all="All stages" options={options.stages} value={filters.stage} onChange={(stage) => set({ stage })} />
            <FilterMenu label={options.topicLabel} all={options.topicLabel === "Rewiring" ? "All Rewirings" : "All topics"} options={options.topics} value={filters.topic} onChange={(topic) => set({ topic })} />
            <FilterMenu label="Access" all="All access" options={options.access} value={filters.access} onChange={(access) => set({ access })} />
            <FilterMenu label="Signals" all="Signals: any" options={options.signals} value={filters.signals} onChange={(signals) => set({ signals })} />
            <label className="gqtoggle">
              <input type="checkbox" checked={filters.replayOnly} onChange={(e) => set({ replayOnly: e.target.checked })} />
              <span /> Replays only
            </label>
            {filtered && <button className="linkbtn" onClick={() => setFilters(clean)}>Clear filters</button>}
          </div>
          {options.days.length > 1 && (
            <div className="daytabs gqdays" role="group" aria-label="Day">
              {[{ value: "", label: "All days" }, ...options.days].map((d) => (
                <button key={d.value} aria-pressed={filters.day === d.value} className={filters.day === d.value ? "on" : ""} onClick={() => set({ day: d.value })}>
                  {d.label} {d.sub && <small>{d.sub}</small>}
                </button>
              ))}
            </div>
          )}
          <p className="portalnote gqshown">
            Showing <b>{rows.length}</b> of {all.length} sessions
          </p>
          <div className="gqsesslist">
            {rows.map(({ s, via }) => {
              const ppl = people(s);
              const replay = hasReplay(s);
              const used = projectsOf.get(s.id) || [];
              return (
                <article
                  key={s.id}
                  className={`gqsess gqspot${replay ? "" : " noreplay"}${canFetchReplay(s) ? " open" : ""}`}
                  {...(canFetchReplay(s) ? { role: "link", tabIndex: 0, onClick: () => openSession(s), onKeyDown: (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), openSession(s)), "aria-label": `Open ${s.title}` } : {})}
                >
                  <div className="gqsessimg forumimg">
                    <SessionImage src={s.video?.thumbnail_url} videoId={s.video?.id} icon={replay ? "film" : "calendar"} />
                    <span className="gqsheen" />
                    <div className="forumtags">
                      {replay ? <span className="pill live gqplay">Replay</span> : <span className="pill">No replay yet</span>}
                      {used.length > 0 && <span className="pill soft gqinproj" title={used.map((p) => p.title).join("\n")}>In {used.length} project{used.length === 1 ? "" : "s"}</span>}
                    </div>
                  </div>
                  <div className="gqsessbody">
                    <span className="gqwhen">
                      {[dayOf(s), s.stime && `${hhmm(s.stime)}–${hhmm(s.etime)}`].filter(Boolean).join(" · ")}
                    </span>
                    <h3>{s.title}</h3>
                    {ppl.length > 0 && (
                      <div className="gqpeople">
                        <span className="gqfaces" aria-hidden="true">
                          {ppl.slice(0, 4).map((p, i) => (p.image || p.photo ? <img key={i} src={p.image || p.photo} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <i key={i}>{String(p.name || "?").slice(0, 1)}</i>))}
                        </span>
                        <span className="gqnames">{ppl.map((p) => p.name).join(", ")}</span>
                      </div>
                    )}
                    <div className="gqchips">
                      {s.stage && <span className="chip">{s.stage}</span>}
                      {s.category && <span className="chip">{s.category}</span>}
                      {accessOf(s) && <span className={`chip${/premium/i.test(accessOf(s)) ? " gold" : ""}`}>{accessOf(s)}</span>}
                      {hasSignals(s) && <span className="chip sig"><SignalsPulse width={20} /> Signals</span>}
                    </div>
                    {via.length > 0 && <span className="sessvia">Matches {via.join(", ")}</span>}
                  </div>
                </article>
              );
            })}
          </div>
          {!rows.length && (
            <p className="portalnote">
              No sessions match your search or filters. <button className="linkbtn" onClick={() => setFilters(clean)}>Clear filters</button>
            </p>
          )}
        </>
      )}
    </Shell>
  );
}

export default function Portal() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => onRoute(() => setPath(location.pathname)), []);
  if (PROGRAMS_ONLY) {
    const proj = /^\/programs\/([\w-]+)\/p\/([\w-]+)(?:\/(settings|shorts|graphic|gshorts))?$/.exec(path);
    if (proj) return <ProgramProject key={proj[2]} programId={proj[1]} id={proj[2]} tab={proj[3] || "watch"} />;
    const one = /^\/programs\/([\w-]+)(?:\/(projects|settings))?$/.exec(path);
    return one ? <ProgramSessions key={one[1]} id={one[1]} tab={one[2] || "sessions"} /> : <Forums />;
  }
  const add = /^\/forums\/([\w-]+)\/add\/([\w-]+)$/.exec(path);
  if (add) return <PickSessions key={path} id={add[1]} into={add[2]} />;
  const m = /^\/forums\/([\w-]+)(\/new)?$/.exec(path);
  if (m && m[2]) return <PickSessions key={m[1]} id={m[1]} />;
  if (m) return <Forum key={m[1]} id={m[1]} />;
  return <Forums />;
}
