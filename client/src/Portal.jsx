// The studio's front door after sign-in: GFTN forums → a forum's videos → pick sessions → editor.
//   #/                 forums (past and ongoing, only those with replays)
//   #/forum/<id>       the videos made for that forum, and "Create video"
//   #/forum/<id>/new   the forum's sessions with replays: search, day, stage and topic filters
import { useEffect, useMemo, useState } from "react";
import Icon from "./Icon.jsx";
import { AccountRow } from "./SignIn.jsx";
import { api, fmt, waitForJob } from "./api.js";
import {
  DAY_ALL, canFetchReplay, dayOptions, filterSessions, forumAgenda, hasReplay, hhmm, listForums, people,
  replayLinks, sessionSignals, stageOptions, topicOptions,
} from "./gftn/api.js";

const go = (hash) => (location.hash = hash);

function dateRange(e) {
  return String(e.displaydate || [e.sdate, e.edate].filter(Boolean).map((d) => d.slice(0, 10)).join(" – ")).replace(/​/g, "");
}

function Shell({ title, back, actions, children }) {
  return (
    <div className="portal">
      <header className="portalbar">
        <a className="brand" href="#/">
          <div className="logo" aria-hidden="true">C</div>
          <div>
            <b>ClipForge</b>
            <span>Studio</span>
          </div>
        </a>
        <AccountRow>
          <a className="btn ghost sm" href="#shorts5">
            Studio
          </a>
        </AccountRow>
      </header>
      <main className="portalmain">
        <div className="portalhead">
          <div>
            {back && (
              <a className="backlink" href={back.href}>
                <Icon name="prev" size={14} /> {back.label}
              </a>
            )}
            <h1>{title}</h1>
          </div>
          {actions}
        </div>
        {children}
      </main>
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
        // only forums with at least one replay (asked per forum; the agenda is cached for later)
        const withCounts = await Promise.all(
          forums.map((f) =>
            forumAgenda(f.id)
              .then(({ sessions }) => ({ ...f, replays: sessions.filter(hasReplay).length }))
              .catch(() => ({ ...f, replays: null })),
          ),
        );
        setState({ forums: withCounts.filter((f) => f.replays !== 0) });
      })
      .catch((e) => setState({ error: e.message }));
  };
  useEffect(load, []);

  return (
    <Shell title="Forums">
      <p className="portalnote">Past and ongoing forums that have session replays. Pick one to see its videos or make a new one.</p>
      {state.loading && <Loading text="Loading forums and their replays…" />}
      {state.error && <Failed error={state.error} retry={load} />}
      {state.forums && !state.forums.length && <p className="portalnote">No forum has replays yet.</p>}
      <div className="forumgrid">
        {state.forums?.map((f) => (
          <a key={f.id} className="forumcard" href={`#/forum/${f.id}`}>
            <div className="forumimg">{f.thumbnail ? <img src={f.thumbnail} alt="" loading="lazy" /> : <Icon name="film" size={28} />}</div>
            <div className="forumbody">
              <div className="forumtags">
                {f.phase === "live" ? <span className="pill live">Live</span> : <span className="pill">Past</span>}
                {f.replays != null && <span className="pill soft">{f.replays} replays</span>}
              </div>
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
    forumAgenda(id).then(setAgenda).catch((e) => setError(e.message));
    api.get(`/api/gftn/events/${id}/projects`).then(setProjects).catch((e) => setError(e.message));
  };
  useEffect(load, [id]);
  const ev = agenda?.event || {};
  const renders = (projects || []).flatMap((p) => p.renders.map((r) => ({ ...r, project: p })));

  return (
    <Shell
      title={ev.title || "Forum"}
      back={{ href: "#/", label: "Forums" }}
      actions={
        <a className="btn big" href={`#/forum/${id}/new`}>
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
              <a className="btn ghost sm" href={`#shorts5/${r.project.id}`}>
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
              <a key={p.id} className="projrow" href={`#shorts5/${p.id}`}>
                <b>{p.title}</b>
                <span>
                  {p.renders.length} video{p.renders.length === 1 ? "" : "s"} · {fmt(p.duration || 0)} · edited {new Date(p.updatedAt).toLocaleString()}
                </span>
              </a>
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

function PickSessions({ id }) {
  const [agenda, setAgenda] = useState(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [day, setDay] = useState(DAY_ALL);
  const [stage, setStage] = useState("");
  const [topic, setTopic] = useState("");
  const [picked, setPicked] = useState([]);
  const [job, setJob] = useState(null);

  useEffect(() => {
    forumAgenda(id).then(setAgenda).catch((e) => setError(e.message));
  }, [id]);

  const withReplay = useMemo(() => (agenda?.sessions || []).filter(hasReplay), [agenda]);
  const days = useMemo(() => dayOptions(withReplay), [withReplay]);
  const stages = useMemo(() => stageOptions(withReplay), [withReplay]);
  const topics = useMemo(() => topicOptions(withReplay), [withReplay]);
  const rows = useMemo(() => filterSessions(withReplay, { day, stage, topic, query }), [withReplay, day, stage, topic, query]);
  const byId = useMemo(() => new Map(withReplay.map((s) => [s.id, s])), [withReplay]);
  const toggle = (sid) => setPicked((p) => (p.includes(sid) ? p.filter((x) => x !== sid) : [...p, sid]));
  const locked = (s) => !canFetchReplay(s);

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
          sessionSignals(id, s.id).catch(() => []), // a session without Signals is fine
        ]);
        if (!links.fileUrl) throw new Error(`“${s.title}” has no replay video link.`);
        items.push({ session: s, fileUrl: links.fileUrl, subtitleUrl: links.subtitleUrl, signals });
      }
      const { jobId } = await api.post("/api/gftn/import", { event: { ...agenda.event, id }, sessions: agenda.sessions, items });
      const result = await waitForJob(jobId, (j) => setJob(j));
      const first = result?.projects?.[0];
      if (first) go(`#shorts5/${first}`);
    } catch (e) {
      setError(e.message);
      setJob(null);
    }
  }

  return (
    <Shell
      title="Create video"
      back={{ href: `#/forum/${id}`, label: agenda?.event?.title || "Forum" }}
      actions={
        <button className="big" disabled={!picked.length || !!job} onClick={start}>
          {job ? "Preparing…" : picked.length ? `Continue with ${picked.length} session${picked.length === 1 ? "" : "s"}` : "Pick sessions"}
          {!job && <Icon name="next" />}
        </button>
      }
    >
      <p className="portalnote">Pick one or more sessions. Their replay, subtitles, speakers and Signals are brought into the editor, one project per session.</p>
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
              <input type="text" placeholder="Search sessions, speakers, stages" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search sessions" />
            </div>
            <div className="daytabs" role="tablist" aria-label="Day">
              <button role="tab" aria-selected={day === DAY_ALL} className={day === DAY_ALL ? "on" : ""} onClick={() => setDay(DAY_ALL)}>
                All
              </button>
              {days.map((d) => (
                <button key={d.value} role="tab" aria-selected={day === d.value} className={day === d.value ? "on" : ""} onClick={() => setDay(d.value)}>
                  {d.label} <small>{d.sub}</small>
                </button>
              ))}
            </div>
            {stages.length >= 2 && (
              <select value={stage} onChange={(e) => setStage(e.target.value)} aria-label="Stage">
                <option value="">All stages</option>
                {stages.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            )}
            {topics.length >= 2 && (
              <select value={topic} onChange={(e) => setTopic(e.target.value)} aria-label="Topic">
                <option value="">All topics</option>
                {topics.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            )}
          </div>
          <p className="portalnote">
            {rows.length} of {withReplay.length} sessions with replays{picked.length ? ` · ${picked.length} picked` : ""}
            {picked.length > 0 && (
              <button className="linkbtn" onClick={() => setPicked([])}>
                Clear
              </button>
            )}
          </p>
          <div className="sessionlist">
            {rows.map(({ s, via }) => {
              const on = picked.includes(s.id);
              const ppl = people(s);
              const no = locked(s);
              return (
                <label key={s.id} className={`sessionrow${on ? " on" : ""}${no ? " locked" : ""}`} title={no ? "Your account can't open this replay." : undefined}>
                  <input type="checkbox" checked={on} disabled={no || !!job} onChange={() => toggle(s.id)} />
                  <Thumb src={s.video?.thumbnail_url} icon={no ? "lock" : "play"} />
                  <div className="sessbody">
                    <span className="sessmeta">
                      {[s.session_date && new Date(`${s.session_date.slice(0, 10)}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" }), s.stime && `${hhmm(s.stime)}–${hhmm(s.etime)}`, s.stage, s.category].filter(Boolean).join(" · ")}
                    </span>
                    <b>{s.title}</b>
                    {ppl.length > 0 && <span className="sesspeople">{ppl.map((p) => p.name).join(", ")}</span>}
                    {via.length > 0 && <span className="sessvia">With {via.join(", ")}</span>}
                    {no && <span className="sessvia">Replay locked for this account</span>}
                  </div>
                </label>
              );
            })}
            {!rows.length && <p className="portalnote">No session matches. Clear the search or pick another day.</p>}
          </div>
        </>
      )}
    </Shell>
  );
}

export default function Portal() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const f = () => setHash(location.hash);
    window.addEventListener("hashchange", f);
    return () => window.removeEventListener("hashchange", f);
  }, []);
  const m = /^#\/forum\/([\w-]+)(\/new)?$/.exec(hash);
  if (m && m[2]) return <PickSessions key={m[1]} id={m[1]} />;
  if (m) return <Forum key={m[1]} id={m[1]} />;
  return <Forums />;
}
