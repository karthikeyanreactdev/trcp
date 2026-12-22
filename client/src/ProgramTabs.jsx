// New UI: the Projects and Settings tabs of a GFTN program (Portal.jsx has the Sessions tab).
//  - Projects: what was already made from this program's sessions, with their finished videos.
//  - Settings: the program's logos, sponsors, details, theme colours, and the style and speaker
//    templates its videos use. Saved on this Mac (server/program-settings.js).
import { ask } from "./dialog.jsx";
import { useEffect, useMemo, useRef, useState } from "react";
import Icon from "./Icon.jsx";
import { api, fmt } from "./api.js";
import SessionImage from "./SessionImage.jsx";
import { NEW_SPEAKER, SHAPES, STRAP_PRESETS, SampleFrame, Strap, TemplateEditor, asStyle, colorsFor } from "./ProgramLook.jsx";

const day = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");

// ---------- Projects ----------
export function ProgramProjects({ projects, programId }) {
  if (projects == null)
    return (
      <div className="gqprojgrid" aria-hidden="true">
        {Array.from({ length: 3 }, (_, i) => <div key={i} className="gqpcard gqskel"><div className="forumimg" /><div className="gqpbody"><i /><i /></div></div>)}
      </div>
    );
  if (!projects.length)
    return (
      <div className="gqempty">
        <span className="gqemptyicon"><Icon name="film" size={26} /></span>
        <h3>No projects yet</h3>
        <p>Projects made from this program's sessions show here, with their finished videos.</p>
      </div>
    );
  return (
    <div className="gqprojgrid">
      {projects.map((p) => {
        const titles = p.sessions?.length ? p.sessions : [p.sessionTitle].filter(Boolean);
        const last = p.renders[0];
        return (
          <article key={p.id} className="gqpcard gqspot">
            <a className="forumimg" href={`/programs/${programId}/p/${p.id}`} tabIndex={-1} aria-hidden="true">
              <SessionImage src={p.thumbnail} videoId={p.videoId} size={28} />
              <span className="gqsheen" />
              <div className="forumtags">
                <span className="pill soft">{titles.length} session{titles.length === 1 ? "" : "s"}</span>
                <span className={`pill${p.renders.length ? " live gqplay" : ""}`}>{p.renders.length} video{p.renders.length === 1 ? "" : "s"}</span>
              </div>
            </a>
            <div className="gqpbody">
              <h3><a href={`/programs/${programId}/p/${p.id}`}>{p.title}</a></h3>
              <span className="gqpmeta">{[p.duration ? fmt(p.duration) : "", `Edited ${day(p.updatedAt)}`].filter(Boolean).join(" · ")}</span>
              {titles.length > 0 && (
                <ul className="gqpsess">
                  {titles.slice(0, 3).map((t, i) => <li key={i}>{t}</li>)}
                  {titles.length > 3 && <li className="more">+{titles.length - 3} more</li>}
                </ul>
              )}
              {p.renders.length > 0 && (
                <div className="gqprenders">
                  {p.renders.slice(0, 4).map((r) => (
                    <a key={r.id} className="gqprender" href={r.url} target="_blank" rel="noreferrer" title={`${r.title || p.title} · ${day(r.createdAt)}`}>
                      <Icon name="play" size={12} /> {r.aspect || "video"} {r.duration ? `· ${fmt(r.duration)}` : ""}
                    </a>
                  ))}
                  {p.renders.length > 4 && <span className="gqprender more">+{p.renders.length - 4}</span>}
                </div>
              )}
              {last && <span className="gqplast">Last video {day(last.createdAt)}</span>}
            </div>
          </article>
        );
      })}
    </div>
  );
}


// ---------- Settings ----------
const TIERS = ["Host", "Title", "Platinum", "Gold", "Silver", "Partner", "Media", "Supporter"];
const FONTS = ["Montserrat", "Open Sans", "Inter", "Playfair Display", "IBM Plex Sans"];
const COLOURS = [
  ["primary", "Primary", "Openers, straps, panels"],
  ["secondary", "Secondary", "Second tone, borders"],
  ["accent", "Accent", "Highlighted words, buttons"],
  ["highlight", "Highlight", "Kickers, small details"],
  ["background", "Background", "Opener and closer"],
  ["text", "Text", "Words on colour"],
];
const SECTIONS = [
  ["details", "Details", "calendar"],
  ["logos", "Logos", "image"],
  ["sponsors", "Sponsors", "check"],
  ["theme", "Theme", "sparkle"],
  ["style", "Style template", "film"],
  ["speaker", "Speaker template", "mic"],
  ["sound", "Background sound", "volume"],
];
// the background music: the app's moods (scripts/music.py), with what each sounds like
const MOODS = [
  ["corporate", "Corporate", "Steady and polished"],
  ["upbeat", "Upbeat", "Bright, energetic"],
  ["calm", "Calm", "Soft and slow"],
  ["news", "News", "Newsroom pulse"],
  ["cinematic", "Cinematic", "Big, building"],
  ["tech", "Tech", "Electronic, modern"],
  ["lofi", "Lo-fi", "Relaxed beat"],
  ["inspire", "Inspiring", "Warm, uplifting"],
];
const SOUND_SOURCES = [["template", "Template's own"], ["mood", "Pick a mood"], ["library", "Music library"], ["file", "Your own"], ["none", "No music"]];
const AUDIO_TYPES = "audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/x-wav,audio/ogg,.mp3,.m4a,.wav,.ogg";

// one preview at a time: Listen / Stop for a mood or a track
let previewAudio = null;
function Listen({ src, label = "Listen" }) {
  const [state, setState] = useState("idle"); // idle | loading | playing
  useEffect(() => () => previewAudio?.dataset.src === src && previewAudio.pause(), [src]);
  const toggle = () => {
    if (state !== "idle") return previewAudio?.pause();
    previewAudio?.pause();
    const a = new Audio(src);
    a.dataset.src = src;
    a.volume = 0.8;
    previewAudio = a;
    setState("loading");
    a.onplaying = () => setState("playing");
    a.onpause = a.onended = a.onerror = () => setState("idle");
    a.play().catch(() => setState("idle"));
  };
  return (
    <button type="button" className={`gqlisten ${state}`} onClick={toggle} aria-label={state === "idle" ? `${label}: play` : "Stop"}>
      {state === "loading" ? <span className="qloader" aria-hidden="true" /> : <Icon name={state === "playing" ? "stop" : "play"} size={12} />}
      {state === "playing" ? "Stop" : state === "loading" ? "Loading" : label}
    </button>
  );
}
const OPENERS = [["corporate", "Corporate"], ["wire", "Wire"], ["news", "News"], ["breaking", "Breaking news"], ["kinetic", "Kinetic"], ["documentary", "Documentary"], ["minimal", "Minimal"], ["data", "Data"], ["none", "No opener graphic"]];
const LOGO_ANIMS = [["wipe", "Wipe"], ["pop", "Pop"], ["slide", "Slide"], ["rise", "Rise"], ["fade", "Fade"]];
const CAPTION_STYLES = [["clean", "Clean"], ["bold", "Bold"], ["boxed", "Boxed"], ["kinetic", "Kinetic"], ["minimal", "Minimal"], ["editorial", "Editorial"], ["doc", "Documentary"]];
const TRANSITIONS = [["cut", "Cut"], ["line", "Line"], ["lines", "Lines"], ["slide", "Slide"], ["flash", "Flash"], ["dip", "Dip"]];
const CLOSERS = [["logo", "Logo"], ["wire", "Wire"], ["lines", "Lines"], ["documentary", "Documentary"], ["minimal", "Minimal"], ["none", "No closer graphic"]];
function Opt({ label, children, wide }) {
  return (
    <div className={`gqopt${wide ? " wide" : ""}`}>
      <span className="gqlabel">{label}</span>
      {children}
    </div>
  );
}
function Sel({ value, options, onChange }) {
  return <select value={value} onChange={(e) => onChange(e.target.value)}>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>;
}

const SHOW_OPTIONS = [["name-title-org", "Name, title and organisation"], ["name-org", "Name and organisation"], ["name-title", "Name and title"], ["name", "Name only"]];
const NEW_STYLE = { name: "", base: "", opener: "corporate", captions: "clean", transition: "line", closer: "logo", logoAnim: "wipe", music: "corporate", headline: false, ticker: false, grade: "none", font: "Montserrat", colors: { primary: "#191970", secondary: "#007FFF", accent: "#D0EF1B", text: "#FFFFFF", panel: "#050822" } };

const asDate = (v) => (v ? String(v).slice(0, 10) : "");
const fromEvent = (ev = {}) => ({ name: ev.title || "", startDate: asDate(ev.sdate), endDate: asDate(ev.edate), city: ev.city || "", country: ev.country || "", venue: ev.venue || ev.location || "" });
const readFile = (f) =>
  new Promise((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(r.result);
    r.onerror = () => no(new Error("Couldn't read that file."));
    r.readAsDataURL(f);
  });
const IMAGE_TYPES = "image/png,image/jpeg,image/webp,image/svg+xml";
const stem = (n) => String(n || "").replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").replace(/\b(logo|final|copy|rgb|cmyk|white|black)\b/gi, "").replace(/\s+/g, " ").trim();

function Field({ label, children, wide, hint }) {
  return (
    <label className={`gqfield${wide ? " wide" : ""}`}>
      <span className="gqlabel">{label}</span>
      {children}
      {hint && <span className="gqhint">{hint}</span>}
    </label>
  );
}
function Toggle({ checked, onChange, children }) {
  return (
    <label className="gqtoggle">
      <input type="checkbox" checked={!!checked} onChange={(e) => onChange(e.target.checked)} />
      <span /> {children}
    </label>
  );
}
function Seg({ value, options, onChange, label }) {
  return (
    <div className="gqseg" role="radiogroup" aria-label={label}>
      {options.map(([v, l]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} className={value === v ? "on" : ""} onClick={() => onChange(v)}>{l}</button>
      ))}
    </div>
  );
}

// One program logo: a big drop area with the logo on the background it is meant for.
function LogoDrop({ label, hint, file, base, onUpload, onClear, dark }) {
  const input = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [over, setOver] = useState(false);
  async function pick(f) {
    if (!f) return;
    setBusy(true);
    setError("");
    try {
      await onUpload(f);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="gqlogo">
      <div className="gqlogohead"><span className="gqlabel">{label}</span><span className="gqhint">{hint}</span></div>
      <div
        className={`gqlogobox${dark ? " dark" : ""}${over ? " over" : ""}`}
        onDragOver={(e) => (e.preventDefault(), setOver(true))}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => (e.preventDefault(), setOver(false), pick(e.dataTransfer.files?.[0]))}
      >
        {file ? (
          <>
            <img src={base + file} alt="" />
            <div className="gqlogotools">
              <button type="button" className="ghost sm" onClick={() => input.current?.click()} disabled={busy}>Replace</button>
              <button type="button" className="ghost sm" onClick={onClear}>Remove</button>
            </div>
          </>
        ) : (
          <button type="button" className="gqlogoempty" onClick={() => input.current?.click()} disabled={busy}>
            <span className="gqlogoicon"><Icon name="image" size={20} /></span>
            <b>{busy ? "Uploading…" : "Upload logo"}</b>
            <small>Drop a file or click · PNG, SVG, JPG, WebP</small>
          </button>
        )}
      </div>
      <input ref={input} type="file" accept={IMAGE_TYPES} hidden onChange={(e) => (pick(e.target.files?.[0]), (e.target.value = ""))} />
      {error && <span className="gqerr">{error}</span>}
    </div>
  );
}

// Sponsors: one clean list (logo, name, tier, website), in closer order, beside a live closer preview.
function Sponsors({ list, setList, base, upload, preview }) {
  const input = useRef(null);
  const replaceAt = useRef(-1);
  const [busy, setBusy] = useState(0);
  const [error, setError] = useState("");
  const [over, setOver] = useState(-2); // -1: the whole list, k: one row's logo
  const put = (k, patch) => setList((a) => a.map((x, j) => (j === k ? { ...x, ...patch } : x)));
  async function add(files, at = -1) {
    const imgs = [...(files || [])].filter((f) => /^image\/(png|jpe?g|webp|svg\+xml)$/.test(f.type));
    if (!imgs.length) return setError("Pick PNG, SVG, JPG or WebP images.");
    setError("");
    setBusy((n) => n + imgs.length);
    for (const [n, f] of imgs.entries()) {
      try {
        const file = await upload(f);
        if (at >= 0 && n === 0) put(at, { logo: file, name: list[at]?.name || stem(f.name) });
        else setList((a) => [...a, { name: stem(f.name), tier: "Partner", logo: file, website: "" }]);
      } catch (e) {
        setError(`${f.name}: ${e.message}`);
      } finally {
        setBusy((n) => n - 1);
      }
    }
  }
  const move = (k, d) => setList((a) => { const b = [...a]; const to = k + d; if (to < 0 || to >= b.length) return a; [b[k], b[to]] = [b[to], b[k]]; return b; });
  const drop = (e, at) => { e.preventDefault(); e.stopPropagation(); setOver(-2); add(e.dataTransfer.files, at); };
  return (
    <div className="gqsponwrap">
      <div
        className={`gqsponmain${over === -1 ? " over" : ""}`}
        onDragOver={(e) => (e.preventDefault(), over === -2 && setOver(-1))}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget) && setOver(-2)}
        onDrop={(e) => drop(e, -1)}
      >
        <div className="gqsponhead">
          <span className="gqhint">{busy ? `Uploading ${busy}…` : list.length ? `${list.length} sponsor${list.length === 1 ? "" : "s"} · shown on the closer in this order` : "No sponsors yet"}</span>
          <div className="gqsponbtns">
            <button type="button" className="ghost sm" onClick={() => ((replaceAt.current = -1), input.current?.click())}><Icon name="image" size={13} /> Upload logos</button>
            <button type="button" className="ghost sm" onClick={() => setList((a) => [...a, { name: "", tier: "Partner", logo: "", website: "" }])}><Icon name="plus" size={13} /> Add sponsor</button>
          </div>
        </div>
        {list.length === 0 ? (
          <button type="button" className="gqsponempty" onClick={() => input.current?.click()}>
            <span className="gqlogoicon"><Icon name="image" size={20} /></span>
            <b>Drop sponsor logos here, or click to choose</b>
            <small>Several at once · each logo becomes a sponsor, named from the file</small>
          </button>
        ) : (
          <ol className="gqsponlist">
            {list.map((x, k) => (
              <li key={k} className="gqsponrow2">
                <span className="gqsponnum">{k + 1}</span>
                <button
                  type="button"
                  className={`gqsponthumb${x.logo ? "" : " empty"}${over === k ? " over" : ""}`}
                  onClick={() => ((replaceAt.current = k), input.current?.click())}
                  onDragOver={(e) => (e.preventDefault(), e.stopPropagation(), setOver(k))}
                  onDragLeave={() => setOver(-1)}
                  onDrop={(e) => drop(e, k)}
                  title={x.logo ? "Replace the logo" : "Add a logo"}
                >
                  {x.logo ? <img src={base + x.logo} alt="" /> : <><Icon name="plus" size={13} /> Logo</>}
                </button>
                <span className="gqsponfields">
                  <input className="gqsponname2" type="text" value={x.name} onChange={(e) => put(k, { name: e.target.value })} placeholder="Sponsor name" aria-label="Sponsor name" />
                  <select value={x.tier} onChange={(e) => put(k, { tier: e.target.value })} aria-label="Tier">
                    {TIERS.map((v) => <option key={v} value={v}>{v}</option>)}
                  </select>
                  <input type="text" inputMode="url" value={x.website} onChange={(e) => put(k, { website: e.target.value })} placeholder="Website (optional)" aria-label="Sponsor website" />
                </span>
                <span className="gqsponacts">
                  <button type="button" className="iconbtn" disabled={!k} onClick={() => move(k, -1)} aria-label="Move up" title="Move up"><Icon name="up" size={13} /></button>
                  <button type="button" className="iconbtn" disabled={k === list.length - 1} onClick={() => move(k, 1)} aria-label="Move down" title="Move down"><Icon name="down" size={13} /></button>
                  <button type="button" className="iconbtn danger" onClick={() => setList((a) => a.filter((_, j) => j !== k))} aria-label="Remove sponsor" title="Remove"><Icon name="trash" size={13} /></button>
                </span>
              </li>
            ))}
          </ol>
        )}
        {error && <span className="gqerr">{error}</span>}
        <input
          ref={input}
          type="file"
          accept={IMAGE_TYPES}
          multiple
          hidden
          onChange={(e) => {
            const at = replaceAt.current;
            replaceAt.current = -1;
            add(e.target.files, at);
            e.target.value = "";
          }}
        />
      </div>
      <aside className="gqsponprev">
        <span className="gqlabel">Closer preview</span>
        {preview}
      </aside>
    </div>
  );
}

// A style template, as a compact card: its own colours (dimmed when the program's theme is used) and its name.
function StyleChip({ x, on, dim, onPick, badge, children }) {
  return (
    <div className={`gqstyle${on ? " on" : ""}`} title={x.desc || ""}>
      <button type="button" className="gqstylepick" onClick={onPick} aria-pressed={on}>
        <span className={`gqstyleswatch${dim ? " dim" : ""}`} title={dim ? "Not used: this program uses its theme colours" : "The template's colours"}>
          {[x.colors?.primary, x.colors?.secondary, x.colors?.accent].filter(Boolean).map((col, n) => <i key={n} style={{ background: col }} />)}
        </span>
        <b>{x.name}</b>
        {badge && <small className="gqbadge">{badge}</small>}
      </button>
      {children && <span className="gqstyletools">{children}</span>}
    </div>
  );
}

// A template card: a small sample in the colours that will really be used.
function TplCard({ on, onPick, children, label, tools, badge }) {
  return (
    <div className={`gqtpl${on ? " on" : ""}`}>
      <button type="button" className="gqtplpick" onClick={onPick} aria-pressed={on}>
        <span className="gqtplprev">{children}</span>
        <span className="gqtplname">{on && <Icon name="check" size={13} />}<b>{label}</b>{badge && <small>{badge}</small>}</span>
      </button>
      {tools && <div className="gqtpltools">{tools}</div>}
    </div>
  );
}

// The sections a project can change, and the part of the settings each one is.
const PART_OF = { details: "info", logos: "logos", sponsors: "sponsors", theme: "theme", style: "style", speaker: "speaker", sound: "sound" };

// project: when set, this project's settings: its program's, with what this project changes
export function ProgramSettings({ id, event, project }) {
  const url = project ? `/api/gftn/events/${id}/projects/${project}/settings` : `/api/gftn/events/${id}/settings`;
  const [saved, setSaved] = useState(null); // as on the server
  const [s, setS] = useState(null); // being edited
  const [builtins, setBuiltins] = useState([]);
  const [lib, setLib] = useState({ styles: [], speakers: [] }); // custom templates, for every program
  const [editing, setEditing] = useState(null); // { kind, value }
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [section, setSection] = useState("details");
  const [moment, setMoment] = useState("clip");
  const [browse, setBrowse] = useState(false); // the template list, open or closed
  const [shape, setShape] = useState("9:16"); // the shape in the preview
  const [tracks, setTracks] = useState([]); // the music library (workspace/music-library)
  const [songBusy, setSongBusy] = useState(false);
  const [spMoment, setSpMoment] = useState("clip"); // speaker preview: name strap or speakers card
  const synced = useRef(false);

  const load = () => {
    setError("");
    api
      .get(url)
      .then((d) => {
        const start = project || d.updatedAt ? d : { ...d, info: { ...d.info, ...Object.fromEntries(Object.entries(fromEvent(event)).filter(([k, v]) => v && !d.info[k])) } };
        setSaved(d);
        setS(start);
      })
      .catch((e) => setError(e.message));
  };
  useEffect(load, [url]);
  useEffect(() => {
    api.get("/api/shorts-styles").then(setBuiltins).catch(() => {});
    api.get("/api/gftn/templates").then(setLib).catch(() => {});
    api.get("/api/signals1-music").then((x) => setTracks(Array.isArray(x) ? x : [])).catch(() => {});
  }, []);

  const dirty = useMemo(() => {
    if (!s || !saved) return false;
    const strip = ({ updatedAt, base, changes, program, programUpdatedAt, ...rest }) => JSON.stringify(rest);
    return (!project && !saved.updatedAt) || strip(s) !== strip(saved);
  }, [s, saved]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e) => (e.preventDefault(), (e.returnValue = ""));
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const set = (part, patch) => setS((x) => ({ ...x, [part]: { ...x[part], ...patch } }));
  const upload = async (f) => {
    if (f.size > 8 * 1024 * 1024) throw new Error("That image is over 8 MB.");
    const { file } = await api.post(`/api/gftn/events/${id}/settings/asset`, { name: f.name, data: await readFile(f) });
    return file;
  };
  async function save() {
    setSaving(true);
    setError("");
    try {
      const d = await api.put(url, s);
      setSaved(d);
      setS(d);
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }
  // custom templates are saved at once (they belong to every program)
  async function saveLib(next) {
    const d = await api.put("/api/gftn/templates", next);
    setLib(d);
    return d;
  }
  async function saveTemplate(kind, t) {
    const key = kind === "style" ? "styles" : "speakers";
    const list = t.id ? lib[key].map((x) => (x.id === t.id ? t : x)) : [...lib[key], t];
    const before = new Set(lib[key].map((x) => x.id));
    const d = await saveLib({ ...lib, [key]: list });
    const made = t.id ? t : d[key].find((x) => !before.has(x.id));
    if (made) kind === "style" ? set("style", { template: made.id }) : set("speaker", { strapStyle: made.id });
    setEditing(null);
  }
  async function removeTemplate(kind, t) {
    if (!(await ask(`Delete the template “${t.name}”? Programs that use it go back to the default.`, { ok: "Delete", danger: true }))) return;
    const key = kind === "style" ? "styles" : "speakers";
    await saveLib({ ...lib, [key]: lib[key].filter((x) => x.id !== t.id) });
    if (kind === "style" && s.style.template === t.id) set("style", { template: "corporate-event" });
    if (kind === "speaker" && s.speaker.strapStyle === t.id) set("speaker", { strapStyle: "auto" });
  }

  // a template's parts become this program's options
  const LOOK_KEYS = ["opener", "openerSeconds", "logoAnim", "captions", "capPos", "capSize", "capCase", "capWords", "capBox", "capHighlight", "capColor", "capColorHex", "transition", "headline", "headlineLabel", "ticker", "closer", "closerSeconds", "closerSite", "closerHashtag", "musicVolume", "grade"];
  const partsOf = (y) => (y ? Object.fromEntries(LOOK_KEYS.filter((k) => y[k] != null).map((k) => [k, y[k]])) : {});
  const styleById = (sid) => (lib.styles.find((x) => x.id === sid) ? { ...lib.styles.find((x) => x.id === sid), custom: true } : asStyle(builtins.find((x) => x.id === sid)));
  function pickTemplate(sid) {
    setS((x) => ({ ...x, style: { ...x.style, template: sid, config: { ...x.style.config, ...partsOf(styleById(sid)) } } }));
  }
  // never saved: the options start as the template's own
  useEffect(() => {
    if (project || synced.current || !s || !saved || saved.updatedAt || !builtins.length) return;
    synced.current = true;
    pickTemplate(s.style.template);
  }, [s, saved, builtins, lib]);

  const groups = useMemo(() => {
    const g = new Map();
    for (const x of builtins) g.set(x.group || "Styles", [...(g.get(x.group || "Styles") || []), x]);
    return [...g];
  }, [builtins]);

  if (!s)
    return error ? (
      <div className="authmsg err portalerr" role="alert">{error} <button className="ghost sm" onClick={load}>Try again</button></div>
    ) : (
      <div className="gqsettings"><div className="gqcardset gqskel"><i /><i /><i /></div></div>
    );

  const i = s.info;
  const t = s.theme;
  const st = s.style;
  const sp = s.speaker;
  const base = s.base || saved?.base || "";
  const customStyles = lib.styles.map((x) => ({ ...x, custom: true }));
  const styleOf = (sid) => customStyles.find((x) => x.id === sid) || asStyle(builtins.find((x) => x.id === sid));
  const chosen = styleOf(st.template);
  const chosenRaw = customStyles.find((x) => x.id === st.template) || builtins.find((x) => x.id === st.template);
  const c = colorsFor(s, chosen);
  const strapOf = (sid) => lib.speakers.find((x) => x.id === sid) || STRAP_PRESETS.find((x) => x.id === sid) || STRAP_PRESETS[0];
  const strap = strapOf(sp.strapStyle);
  const look = st.config;
  const eff = { ...(chosen || {}), ...look }; // the template with this program's options
  const setLook = (patch, m) => (set("style", { config: { ...look, ...patch } }), m && setMoment(m));
  const shown = st.aspects.length && !st.aspects.includes(shape) ? st.aspects[0] : shape;
  const go = (k) => {
    setSection(k);
    const el = document.getElementById(`gqset-${k}`);
    if (el) window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 90, behavior: "smooth" });
  };
  const sampleH = (a) => (a === "9:16" ? 300 : a === "4:5" ? 260 : a === "1:1" ? 230 : 190);
  const colourFor = (tpl) => colorsFor(s, tpl);
  // project: which sections differ from the program's (including changes not saved yet)
  const program = saved?.program;
  const differs = (k) => !!(project && program && JSON.stringify(s[PART_OF[k]]) !== JSON.stringify(program[PART_OF[k]]));
  const changed = SECTIONS.filter(([k]) => differs(k));
  const usePrograms = (k) => setS((x) => ({ ...x, [PART_OF[k]]: program[PART_OF[k]] }));
  const Own = ({ k }) =>
    project ? (
      differs(k) ? (
        <span className="gqown on">
          <Icon name="edit" size={12} /> Changed for this project
          <button type="button" className="linkbtn" onClick={() => usePrograms(k)}>Use program's</button>
        </span>
      ) : (
        <span className="gqown">From program settings</span>
      )
    ) : null;

  return (
    <div className="gqsettings">
      <nav className="gqsetnav" aria-label="Settings sections">
        {SECTIONS.map(([k, label, icon]) => (
          <button key={k} type="button" className={section === k ? "on" : ""} onClick={() => go(k)}>
            <Icon name={icon} size={15} /> {label}
            {differs(k) && <i className="gqowndot" title="Changed for this project" />}
          </button>
        ))}
      </nav>

      <div className="gqsetmain">
        {project && (
          <div className="gqprojnote" role="note">
            <Icon name="sliders" size={18} />
            <div>
              <b>{changed.length ? `${changed.length} section${changed.length === 1 ? "" : "s"} changed for this project` : "Same as the program"}</b>
              <span>
                This project starts from <a href={`/programs/${id}/settings`}>the program's settings</a>. What you change here applies to this project only; everything else keeps following the program.
              </span>
            </div>
            {changed.length > 0 && <button type="button" className="ghost sm" onClick={() => setS((x) => ({ ...x, ...program }))}>Use program's for all</button>}
          </div>
        )}
        {/* ---- details ---- */}
        <section id="gqset-details" className="gqcardset">
          <header><h3>Program details <Own k="details" /></h3><p>What the videos say about the program: on openers, closers and the dateline.</p></header>
          <div className="gqgrid">
            <Field label="Program name" wide><input type="text" value={i.name} onChange={(e) => set("info", { name: e.target.value })} placeholder={event?.title || "e.g. Singapore FinTech Festival 2026"} /></Field>
            <Field label="Tagline" wide><input type="text" value={i.tagline} onChange={(e) => set("info", { tagline: e.target.value })} placeholder="e.g. Innovating Finance. For Everyone." /></Field>
            <Field label="Start date"><input type="date" value={i.startDate} onChange={(e) => set("info", { startDate: e.target.value })} /></Field>
            <Field label="End date"><input type="date" value={i.endDate} min={i.startDate || undefined} onChange={(e) => set("info", { endDate: e.target.value })} /></Field>
            <Field label="Starts at"><input type="time" value={i.startTime} onChange={(e) => set("info", { startTime: e.target.value })} /></Field>
            <Field label="Ends at"><input type="time" value={i.endTime} onChange={(e) => set("info", { endTime: e.target.value })} /></Field>
            <Field label="Time zone"><input type="text" value={i.timezone} onChange={(e) => set("info", { timezone: e.target.value })} placeholder="e.g. SGT (UTC+8)" /></Field>
            <Field label="Hashtag"><input type="text" value={i.hashtag} onChange={(e) => set("info", { hashtag: e.target.value })} placeholder="#SFF2026" /></Field>
            <Field label="Venue" wide><input type="text" value={i.venue} onChange={(e) => set("info", { venue: e.target.value })} placeholder="e.g. Singapore EXPO, Hall 4" /></Field>
            <Field label="City"><input type="text" value={i.city} onChange={(e) => set("info", { city: e.target.value })} /></Field>
            <Field label="Country"><input type="text" value={i.country} onChange={(e) => set("info", { country: e.target.value })} /></Field>
            <Field label="Website" wide><input type="text" inputMode="url" value={i.website} onChange={(e) => set("info", { website: e.target.value })} placeholder="https://…" /></Field>
            <Field label="About the program" wide><textarea rows={4} value={i.description} onChange={(e) => set("info", { description: e.target.value })} placeholder="A few lines the AI can use for openers and captions." /></Field>
          </div>
        </section>

        {/* ---- logos ---- */}
        <section id="gqset-logos" className="gqcardset">
          <header><h3>Program logos <Own k="logos" /></h3><p>Shown on openers, closers and the corner of every clip. Add a white version for dark backgrounds.</p></header>
          <div className="gqlogos">
            <LogoDrop label="Logo" hint="On light backgrounds" file={s.logos.program} base={base} onUpload={async (f) => set("logos", { program: await upload(f) })} onClear={() => set("logos", { program: "" })} />
            <LogoDrop label="Logo on dark" hint="White or light version" dark file={s.logos.programDark} base={base} onUpload={async (f) => set("logos", { programDark: await upload(f) })} onClear={() => set("logos", { programDark: "" })} />
          </div>
        </section>

        {/* ---- sponsors ---- */}
        <section id="gqset-sponsors" className="gqcardset">
          <header><h3>Sponsors and partners <Own k="sponsors" /></h3><p>Their logos close every video, in the order of this list. Drop a logo on a row to replace it.</p></header>
          <Sponsors
            list={s.sponsors}
            setList={(fn) => setS((x) => ({ ...x, sponsors: typeof fn === "function" ? fn(x.sponsors) : fn }))}
            base={base}
            upload={upload}
            preview={<SampleFrame aspect="9:16" height={360} moment="closer" c={c} style={eff} strap={strap} settings={{ ...s, style: { ...st, sponsorsOnCloser: true } }} base={base} />}
          />
        </section>

        {/* ---- theme ---- */}
        <section id="gqset-theme" className="gqcardset">
          <header><h3>Theme <Own k="theme" /></h3><p>The program's colours and type. GFTN's colours until you change them.</p></header>
          <div className="gqthemewrap">
            <div>
              <div className="gqswatches">
                {COLOURS.map(([k, label, use]) => (
                  <label key={k} className="gqswatch" title={use}>
                    <input type="color" value={t[k]} onChange={(e) => set("theme", { [k]: e.target.value.toUpperCase() })} />
                    <span className="chip" style={{ background: t[k] }} />
                    <span><b>{label}</b><small>{t[k]}</small></span>
                  </label>
                ))}
              </div>
              <div className="gqgrid two">
                <Field label="Font"><select value={t.font} onChange={(e) => set("theme", { font: e.target.value })}>{FONTS.map((f) => <option key={f} value={f}>{f}</option>)}</select></Field>
                <Field label="Mood" hint="For the AI: how the videos should feel."><input type="text" value={t.mood} onChange={(e) => set("theme", { mood: e.target.value })} placeholder="e.g. confident, global, forward-looking" /></Field>
              </div>
              <p className={`gqnote${st.colors === "theme" ? "" : " off"}`}>
                <Icon name={st.colors === "theme" ? "check" : "x"} size={14} />
                {st.colors === "theme" ? "In use: the style template draws its graphics in these colours." : "Not in use now: the style template is set to its own colours (Style template › Colours)."}
              </p>
            </div>
            <SampleFrame aspect="9:16" height={380} moment="opener" c={colorsFor({ ...s, style: { ...st, colors: "theme" } }, chosen)} style={chosen} strap={strap} settings={s} base={base} />
          </div>
        </section>

        {/* ---- style template ---- */}
        <section id="gqset-style" className="gqcardset">
          <header><h3>Style template <Own k="style" /></h3><p>The look and motion of every video from this program. Pick a template, then change any option; the preview follows.</p></header>
          <div className="gqstylewrap">
            <div className="gqstylecfg">
              {/* the template it starts from */}
              <div className="gqblock">
                <div className="gqblockhead"><Icon name="film" size={15} /><b>Template</b><span className="gqhint">The starting point. The options below change it for this program only.</span></div>
                <div className="gqcurrent">
                  <span className="gqstyleswatch">{[chosen?.colors?.primary, chosen?.colors?.secondary, chosen?.colors?.accent].filter(Boolean).map((col, n) => <i key={n} style={{ background: col }} />)}</span>
                  <div><b>{chosenRaw?.name || "Pick a template"}</b><small>{chosenRaw?.desc || (chosenRaw?.custom ? "Your own template." : "")}</small></div>
                  <button type="button" className="ghost sm" onClick={() => setBrowse((v) => !v)} aria-expanded={browse}>{browse ? "Close" : "Change"}</button>
                  <button type="button" className="ghost sm" onClick={() => setEditing({ kind: "style", value: { ...NEW_STYLE, ...(chosen || {}), ...look, id: undefined, custom: undefined, base: chosenRaw?.custom ? chosen?.base : chosen?.id, name: `${chosenRaw?.name || "My style"} (custom)`, colors: { ...NEW_STYLE.colors, ...Object.fromEntries(Object.entries(chosen?.colors || {}).filter(([, v]) => v)) } } })}>Save as my template</button>
                </div>
                {browse && (
                  <div className="gqstyles">
                    <div className="gqstylegroup">
                      <span className="gqlabel">Your templates</span>
                      <div className="gqstylelist">
                        {customStyles.map((x) => (
                          <StyleChip key={x.id} x={x} on={st.template === x.id} dim={st.colors === "theme"} onPick={() => pickTemplate(x.id)} badge="Custom">
                            <button type="button" className="iconbtn" title="Edit" aria-label={`Edit ${x.name}`} onClick={() => setEditing({ kind: "style", value: x })}><Icon name="edit" size={13} /></button>
                            <button type="button" className="iconbtn danger" title="Delete" aria-label={`Delete ${x.name}`} onClick={() => removeTemplate("style", x)}><Icon name="trash" size={13} /></button>
                          </StyleChip>
                        ))}
                        <button type="button" className="gqstyle gqstylenew" onClick={() => setEditing({ kind: "style", value: { ...NEW_STYLE, colors: { ...NEW_STYLE.colors, primary: t.primary, secondary: t.secondary, accent: t.accent, text: t.text, panel: t.background } } })}>
                          <Icon name="plus" size={14} /> <b>New template</b>
                        </button>
                      </div>
                    </div>
                    {groups.map(([g, list]) => (
                      <div key={g} className="gqstylegroup">
                        <span className="gqlabel">{g}</span>
                        <div className="gqstylelist">
                          {list.map((x) => <StyleChip key={x.id} x={x} on={st.template === x.id} dim={st.colors === "theme"} onPick={() => pickTemplate(x.id)} />)}
                        </div>
                      </div>
                    ))}
                    {!groups.length && <p className="gqhint">Loading the styles…</p>}
                  </div>
                )}
              </div>

              {/* colours */}
              <div className="gqblock">
                <div className="gqblockhead"><Icon name="sparkle" size={15} /><b>Colours</b>
                  <Seg value={st.colors} options={[["theme", "Program theme"], ["style", "Template's own"]]} onChange={(v) => set("style", { colors: v })} label="Colours" />
                </div>
                <p className="gqblocknote">
                  {st.colors === "theme" ? <><b>Program theme:</b> the template keeps its layout and motion; every colour comes from this program's Theme.</> : <><b>Template's own:</b> the template's colours exactly as designed; the program's Theme colours are not used.</>}
                </p>
                <div className="gqinuse">
                  {[["primary", "Primary"], ["secondary", "Secondary"], ["accent", "Accent"], ["text", "Text"]].map(([k, l]) => (
                    <span key={k} className="gqinusechip"><i style={{ background: c[k] }} /> {l} <small>{c[k]}</small></span>
                  ))}
                </div>
              </div>

              {/* opener */}
              <div className="gqblock">
                <div className="gqblockhead"><Icon name="play" size={15} /><b>Opener</b><Toggle checked={st.opener} onChange={(v) => (set("style", { opener: v }), setMoment("opener"))}>Show</Toggle></div>
                <div className={`gqopts${st.opener ? "" : " off"}`}>
                  <Opt label="Style"><Sel value={look.opener} options={OPENERS} onChange={(v) => setLook({ opener: v }, "opener")} /></Opt>
                  <Opt label="Logo comes in"><Seg value={look.logoAnim} options={LOGO_ANIMS} onChange={(v) => setLook({ logoAnim: v }, "opener")} label="Logo animation" /></Opt>
                  <Opt label={`Length · ${look.openerSeconds.toFixed(1)} s`}><input type="range" min="2" max="8" step="0.2" value={look.openerSeconds} onChange={(e) => setLook({ openerSeconds: +e.target.value }, "opener")} /></Opt>
                </div>
              </div>

              {/* captions */}
              <div className="gqblock">
                <div className="gqblockhead"><Icon name="script" size={15} /><b>Captions</b><Toggle checked={st.captions} onChange={(v) => (set("style", { captions: v }), setMoment("clip"))}>Show</Toggle></div>
                <div className={`gqopts${st.captions ? "" : " off"}`}>
                  <Opt label="Style" wide>
                    <div className="gqcapstyles">
                      {CAPTION_STYLES.map(([v, l]) => (
                        <button key={v} type="button" className={`gqcapstyle K-${v}${look.captions === v ? " on" : ""}`} aria-pressed={look.captions === v} onClick={() => setLook({ captions: v }, "clip")}>
                          <span className="gqcapsample">Cut costs by <em>80%</em></span>
                          <small>{l}</small>
                        </button>
                      ))}
                    </div>
                  </Opt>
                  <Opt label="Alignment"><Seg value={look.capAlign} options={[["left", "Left"], ["center", "Centre"], ["right", "Right"]]} onChange={(v) => setLook({ capAlign: v }, "clip")} label="Caption alignment" /></Opt>
                  <Opt label="Height">
                    <Seg value={look.capY >= 70 ? "top" : look.capY >= 30 ? "middle" : "bottom"} options={[["top", "Top"], ["middle", "Middle"], ["bottom", "Bottom"]]} onChange={(v) => setLook({ capPos: v, capY: v === "top" ? 82 : v === "middle" ? 45 : 8 }, "clip")} label="Caption height" />
                  </Opt>
                  <Opt label={`Height from the bottom · ${look.capY}%`}><input type="range" min="3" max="90" step="1" value={look.capY} onChange={(e) => setLook({ capY: +e.target.value, capPos: +e.target.value >= 70 ? "top" : +e.target.value >= 30 ? "middle" : "bottom" }, "clip")} /></Opt>
                  <Opt label={`Width · ${look.capWidth}% of the frame`}><input type="range" min="40" max="100" step="2" value={look.capWidth} onChange={(e) => setLook({ capWidth: +e.target.value }, "clip")} /></Opt>
                  <Opt label="Size"><Seg value={look.capSize} options={[["s", "Small"], ["m", "Medium"], ["l", "Large"]]} onChange={(v) => setLook({ capSize: v }, "clip")} label="Caption size" /></Opt>
                  <Opt label="Background"><Seg value={look.capBox} options={[["none", "None"], ["box", "Box"], ["bar", "Full bar"]]} onChange={(v) => setLook({ capBox: v }, "clip")} label="Caption background" /></Opt>
                  <Opt label="Letters"><Seg value={look.capCase} options={[["normal", "Aa"], ["upper", "AA"]]} onChange={(v) => setLook({ capCase: v }, "clip")} label="Caption letters" /></Opt>
                  <Opt label={`Words on screen · up to ${look.capWords}`}><input type="range" min="2" max="10" step="1" value={look.capWords} onChange={(e) => setLook({ capWords: +e.target.value }, "clip")} /></Opt>
                  <Opt label="Highlight key words" wide>
                    <div className="gqfills">
                      <Toggle checked={look.capHighlight} onChange={(v) => setLook({ capHighlight: v }, "clip")}>On</Toggle>
                      {look.capHighlight && [["accent", "Accent"], ["highlight", "Highlight"], ["primary", "Primary"], ["custom", "Own colour"]].map(([v, l]) => (
                        <button key={v} type="button" className={`gqfill${look.capColor === v ? " on" : ""}`} aria-pressed={look.capColor === v} onClick={() => setLook({ capColor: v }, "clip")}>
                          <i style={{ background: v === "custom" ? look.capColorHex : c[v] }} /> {l}
                        </button>
                      ))}
                      {look.capHighlight && look.capColor === "custom" && (
                        <label className="gqswatch sm">
                          <input type="color" value={look.capColorHex} onChange={(e) => setLook({ capColorHex: e.target.value.toUpperCase() }, "clip")} />
                          <span className="chip" style={{ background: look.capColorHex }} />
                          <span><b>Own colour</b><small>{look.capColorHex}</small></span>
                        </label>
                      )}
                    </div>
                  </Opt>
                </div>
              </div>

              {/* between clips, headline, ticker */}
              <div className="gqblock">
                <div className="gqblockhead"><Icon name="scissors" size={15} /><b>Between clips and on screen</b></div>
                <div className="gqopts">
                  <Opt label="Between clips" wide><Seg value={look.transition} options={TRANSITIONS} onChange={(v) => setLook({ transition: v })} label="Transition" /></Opt>
                  <Opt label="Headline strap"><Toggle checked={look.headline} onChange={(v) => setLook({ headline: v }, "clip")}>Show</Toggle></Opt>
                  <Opt label="Headline label"><input type="text" value={look.headlineLabel} onChange={(e) => setLook({ headlineLabel: e.target.value.toUpperCase() }, "clip")} placeholder="FINTECH" disabled={!look.headline} /></Opt>
                  <Opt label="Ticker along the bottom"><Toggle checked={look.ticker} onChange={(v) => setLook({ ticker: v }, "clip")}>Show</Toggle></Opt>
                  <Opt label="Colour grade"><Seg value={look.grade} options={[["none", "None"], ["cool", "Cool"], ["warm", "Warm"], ["news", "News"], ["doc", "Film"]]} onChange={(v) => setLook({ grade: v }, "clip")} label="Colour grade" /></Opt>
                </div>
              </div>

              {/* closer */}
              <div className="gqblock">
                <div className="gqblockhead"><Icon name="check" size={15} /><b>Closer</b><Toggle checked={st.closer} onChange={(v) => (set("style", { closer: v }), setMoment("closer"))}>Show</Toggle></div>
                <div className={`gqopts${st.closer ? "" : " off"}`}>
                  <Opt label="Style"><Sel value={look.closer} options={CLOSERS} onChange={(v) => setLook({ closer: v }, "closer")} /></Opt>
                  <Opt label={`Length · ${look.closerSeconds.toFixed(1)} s`}><input type="range" min="2" max="8" step="0.2" value={look.closerSeconds} onChange={(e) => setLook({ closerSeconds: +e.target.value }, "closer")} /></Opt>
                  <div className="gqtoggles">
                    <Toggle checked={st.sponsorsOnCloser} onChange={(v) => (set("style", { sponsorsOnCloser: v }), setMoment("closer"))}>Sponsor logos</Toggle>
                    <Toggle checked={look.closerSite} onChange={(v) => setLook({ closerSite: v }, "closer")}>Website</Toggle>
                    <Toggle checked={look.closerHashtag} onChange={(v) => setLook({ closerHashtag: v }, "closer")}>Hashtag</Toggle>
                  </div>
                </div>
              </div>

              {/* shapes */}
              <div className="gqblock">
                <div className="gqblockhead"><Icon name="fit" size={15} /><b>Shapes to make</b><span className="gqhint">Every video is made in each shape you pick.</span></div>
                <div className="gqshapes">
                  {SHAPES.map(([v, l]) => {
                    const on = st.aspects.includes(v);
                    return (
                      <button type="button" key={v} className={`gqshape${on ? " on" : ""}`} aria-pressed={on} onClick={() => (set("style", { aspects: on ? st.aspects.filter((a) => a !== v) : [...st.aspects, v] }), !on && setShape(v))}>
                        <i style={{ aspectRatio: v.replace(":", " / ") }} /> <b>{v}</b> <small>{l}</small>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* the live preview */}
            <aside className="gqlive">
              <div className="gqlivehead">
                <span className="gqlabel">Preview</span>
                <Seg value={moment} options={[["opener", "Opener"], ["clip", "Clip"], ["closer", "Closer"]]} onChange={setMoment} label="Moment" />
              </div>
              <div className="gqlivestage">
                <SampleFrame aspect={shown} height={shown === "9:16" ? 440 : shown === "4:5" ? 380 : shown === "1:1" ? 320 : 190} moment={moment} c={c} style={eff} strap={strap} settings={s} base={base} />
              </div>
              <div className="gqliveshapes" role="radiogroup" aria-label="Shape">
                {(st.aspects.length ? SHAPES.filter(([v]) => st.aspects.includes(v)) : SHAPES).map(([v, l, px]) => (
                  <button key={v} type="button" role="radio" aria-checked={shown === v} className={shown === v ? "on" : ""} onClick={() => setShape(v)}>
                    <i style={{ aspectRatio: v.replace(":", " / ") }} /> <b>{v}</b> <small>{px}</small>
                  </button>
                ))}
              </div>
              <p className="gqhint">{st.aspects.length ? "" : "No shape picked yet: showing all four. "}A sketch of the look; the renderer draws the real video.</p>
            </aside>
          </div>
        </section>

        {/* ---- speaker template ---- */}
        <section id="gqset-speaker" className="gqcardset">
          <header><h3>Speaker template <Own k="speaker" /></h3><p>How speakers are named on screen. Drawn in the colours in use ({c.source === "theme" ? "Theme" : "the style template's own"}).</p></header>
          <div className="gqstylewrap">
            <div>
              <div className="gqtplgroup">
                <span className="gqlabel">Your templates</span>
                <div className="gqstrapgrid">
                  {lib.speakers.map((x) => (
                    <TplCard
                      key={x.id}
                      on={sp.strapStyle === x.id}
                      onPick={() => set("speaker", { strapStyle: x.id })}
                      label={x.name}
                      badge="Custom"
                      tools={<>
                        <button type="button" className="ghost sm" onClick={() => setEditing({ kind: "speaker", value: x })}>Edit</button>
                        <button type="button" className="ghost sm" onClick={() => setEditing({ kind: "speaker", value: { ...x, id: undefined, name: `${x.name} copy` } })}>Copy</button>
                        <button type="button" className="ghost sm danger" onClick={() => removeTemplate("speaker", x)}>Delete</button>
                      </>}
                    >
                      <span className="gqstrapstage"><Strap tpl={x} c={c} show={sp.show} photos={sp.photos} anim={false} /></span>
                    </TplCard>
                  ))}
                  <button type="button" className="gqtplnew" onClick={() => setEditing({ kind: "speaker", value: { ...NEW_SPEAKER } })}>
                    <span className="gqlogoicon"><Icon name="plus" size={18} /></span>
                    <b>New speaker template</b>
                    <small>Layout, colour, corners, photo, animation</small>
                  </button>
                </div>
              </div>
              <div className="gqtplgroup">
                <span className="gqlabel">Built in</span>
                <div className="gqstrapgrid">
                  {STRAP_PRESETS.map((x) => (
                    <TplCard
                      key={x.id}
                      on={sp.strapStyle === x.id}
                      onPick={() => set("speaker", { strapStyle: x.id })}
                      label={x.name}
                      tools={<button type="button" className="ghost sm" onClick={() => setEditing({ kind: "speaker", value: { ...NEW_SPEAKER, ...x, id: undefined, name: `${x.name} (custom)` } })}>Customise</button>}
                    >
                      <span className="gqstrapstage"><Strap tpl={x} c={c} show={sp.show} photos={sp.photos} anim={false} /></span>
                    </TplCard>
                  ))}
                </div>
              </div>
              <div className="gqblock">
                <div className="gqblockhead"><Icon name="mic" size={15} /><b>Name strap</b><span className="gqhint">Where and when the speaker's name shows.</span></div>
                <div className="gqopts">
                  <Opt label="Placement">
                    <Sel value={sp.strapPos} options={[["bl", "Bottom left"], ["bc", "Bottom centre"], ["br", "Bottom right"], ["tl", "Top left"], ["tc", "Top centre"], ["tr", "Top right"]]} onChange={(v) => (set("speaker", { strapPos: v }), setSpMoment("clip"))} />
                  </Opt>
                  <Opt label={`Height from the ${sp.strapPos[0] === "t" ? "top" : "bottom"} · ${sp.strapY}%`}>
                    <input type="range" min="3" max="90" step="1" value={sp.strapY} onChange={(e) => (set("speaker", { strapY: +e.target.value }), setSpMoment("clip"))} />
                  </Opt>
                  <Opt label="Show"><Sel value={sp.show} options={SHOW_OPTIONS} onChange={(v) => (set("speaker", { show: v }), setSpMoment("clip"))} /></Opt>
                  <Opt label="When"><Sel value={sp.when} options={[["change", "When the speaker changes"], ["every", "On every clip"]]} onChange={(v) => set("speaker", { when: v })} /></Opt>
                  <div className="gqtoggles">
                    <Toggle checked={sp.photos} onChange={(v) => (set("speaker", { photos: v }), setSpMoment("clip"))}>Speaker photos from GFTN</Toggle>
                  </div>
                </div>
              </div>

              <div className="gqblock">
                <div className="gqblockhead"><Icon name="list" size={15} /><b>Speakers card</b><span className="gqhint">A card with the session's speakers, before the clips.</span><Toggle checked={sp.card} onChange={(v) => (set("speaker", { card: v }), setSpMoment("speakers"))}>Show</Toggle></div>
                <div className={`gqopts${sp.card ? "" : " off"}`}>
                  <Opt label="Title"><input type="text" value={sp.cardTitle} onChange={(e) => (set("speaker", { cardTitle: e.target.value }), setSpMoment("speakers"))} placeholder="Speakers" /></Opt>
                  <Opt label="Layout"><Seg value={sp.cardLayout} options={[["grid", "Side by side"], ["list", "List"], ["spotlight", "One at a time"]]} onChange={(v) => (set("speaker", { cardLayout: v }), setSpMoment("speakers"))} label="Card layout" /></Opt>
                  <Opt label="Photos"><Seg value={sp.cardPhoto} options={[["circle", "Circle"], ["square", "Square"], ["none", "None"]]} onChange={(v) => (set("speaker", { cardPhoto: v }), setSpMoment("speakers"))} label="Card photos" /></Opt>
                  <Opt label="Alignment"><Seg value={sp.cardAlign} options={[["left", "Left"], ["center", "Centre"]]} onChange={(v) => (set("speaker", { cardAlign: v }), setSpMoment("speakers"))} label="Card alignment" /></Opt>
                  <Opt label="Show"><Sel value={sp.cardShow} options={SHOW_OPTIONS} onChange={(v) => (set("speaker", { cardShow: v }), setSpMoment("speakers"))} /></Opt>
                  <Opt label="Background"><Seg value={sp.cardBg} options={[["background", "Background"], ["primary", "Primary"], ["secondary", "Secondary"], ["blur", "Video, dimmed"]]} onChange={(v) => (set("speaker", { cardBg: v }), setSpMoment("speakers"))} label="Card background" /></Opt>
                  <Opt label={`Length · ${Number(sp.cardSeconds).toFixed(1)} s`}><input type="range" min="2" max="8" step="0.5" value={sp.cardSeconds} onChange={(e) => (set("speaker", { cardSeconds: +e.target.value }), setSpMoment("speakers"))} /></Opt>
                </div>
              </div>
            </div>
            <aside className="gqlive">
              <div className="gqlivehead">
                <span className="gqlabel">Preview</span>
                <Seg value={spMoment} options={[["clip", "Name strap"], ["speakers", "Speakers card"]]} onChange={setSpMoment} label="Preview" />
              </div>
              <div className="gqlivestage">
                <SampleFrame key={`${sp.strapStyle}-${sp.strapPos}-${spMoment}-${shown}`} aspect={shown} height={shown === "9:16" ? 440 : shown === "4:5" ? 380 : shown === "1:1" ? 320 : 190} moment={spMoment} c={c} style={eff} strap={strap} settings={s} base={base} />
              </div>
              <div className="gqliveshapes" role="radiogroup" aria-label="Shape">
                {(st.aspects.length ? SHAPES.filter(([v]) => st.aspects.includes(v)) : SHAPES).map(([v, l, px]) => (
                  <button key={v} type="button" role="radio" aria-checked={shown === v} className={shown === v ? "on" : ""} onClick={() => setShape(v)}>
                    <i style={{ aspectRatio: v.replace(":", " / ") }} /> <b>{v}</b> <small>{px}</small>
                  </button>
                ))}
              </div>
            </aside>
          </div>
        </section>

        <section id="gqset-sound" className="gqcardset">
          <header>
            <h3>Background sound <Own k="sound" /></h3>
            <p>The music under every video from this {project ? "project" : "program"}. It plays quieter while someone talks.</p>
          </header>
          <div className="gqblock">
            <div className="gqblockhead"><Icon name="volume" size={15} /><b>Music</b></div>
            <Seg value={s.sound.source} options={SOUND_SOURCES} onChange={(v) => set("sound", { source: v })} label="Where the music comes from" />
            {s.sound.source === "template" && <p className="gqhint gqsoundnote">Each style template has a mood of its own: the music changes with the template you pick.</p>}
            {s.sound.source === "none" && <p className="gqhint gqsoundnote">No music: only the speakers' voices.</p>}
            {s.sound.source === "mood" && (
              <div className="gqmoods" role="radiogroup" aria-label="Mood">
                {MOODS.map(([v, name, about]) => (
                  <div key={v} className={`gqmood${s.sound.mood === v ? " on" : ""}`}>
                    <button type="button" role="radio" aria-checked={s.sound.mood === v} onClick={() => set("sound", { mood: v })}>
                      <b>{name}</b>
                      <small>{about}</small>
                    </button>
                    <Listen src={`/api/signals1-music-preview/${v}`} />
                  </div>
                ))}
              </div>
            )}
            {s.sound.source === "library" && (
              tracks.length ? (
                <div className="gqtracks" role="radiogroup" aria-label="Track">
                  {tracks.map((t) => (
                    <div key={t} className={`gqtrack${s.sound.track === t ? " on" : ""}`}>
                      <button type="button" role="radio" aria-checked={s.sound.track === t} onClick={() => set("sound", { track: t })}>
                        <Icon name={s.sound.track === t ? "check" : "volume"} size={14} /> {t.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ")}
                      </button>
                      <Listen src={`/music-library/${encodeURIComponent(t)}`} />
                    </div>
                  ))}
                </div>
              ) : (
                <p className="gqhint gqsoundnote">The music library is empty. Put MP3, M4A, WAV or OGG files in workspace/music-library, or choose Your own.</p>
              )
            )}
            {s.sound.source === "file" && (
              <div className="gqownsong">
                {s.sound.file ? (
                  <>
                    <Icon name="volume" size={16} />
                    <b>{s.sound.file.replace(/-[a-z0-9]+(\.[^.]+)$/, "$1")}</b>
                    <Listen src={`${base}${s.sound.file}`} />
                  </>
                ) : (
                  <span className="gqhint">No track yet.</span>
                )}
                <label className={`ghost sm gqupload${songBusy ? " busy" : ""}`}>
                  {songBusy ? <span className="qloader" aria-hidden="true" /> : <Icon name="upload" size={14} />} {s.sound.file ? "Replace" : "Upload a track"}
                  <input
                    type="file"
                    accept={AUDIO_TYPES}
                    hidden
                    disabled={songBusy}
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (!f) return;
                      setError("");
                      if (f.size > 14 * 1024 * 1024) return setError("That music file is over 14 MB.");
                      setSongBusy(true);
                      try {
                        const { file } = await api.post(`/api/gftn/events/${id}/settings/asset`, { name: f.name, data: await readFile(f) });
                        set("sound", { file });
                      } catch (err) {
                        setError(err.message);
                      } finally {
                        setSongBusy(false);
                      }
                    }}
                  />
                </label>
              </div>
            )}
          </div>
          <div className={`gqblock${s.sound.source === "none" ? " off" : ""}`}>
            <div className="gqblockhead"><Icon name="sliders" size={15} /><b>Mix</b></div>
            <div className="gqopts">
              <Opt label={`Music volume under speech · ${s.sound.volume}%`}>
                <input type="range" min="0" max="100" step="5" value={s.sound.volume} disabled={s.sound.source === "none"} onChange={(e) => set("sound", { volume: +e.target.value })} aria-label="Music volume under speech" />
              </Opt>
              <Opt label="Cuts on the beat">
                <Toggle checked={s.sound.beatSync} onChange={(v) => set("sound", { beatSync: v })}>Start the music on a beat and land cuts on it</Toggle>
              </Opt>
            </div>
          </div>
        </section>
      </div>

      <div className={`gqsavebar${dirty ? " dirty" : ""}`} role="status">
        <span>
          {error ? <span className="gqerr">{error}</span> : dirty ? (project || saved?.updatedAt ? "You have changes that aren't saved." : "These settings aren't saved yet.") : project && !saved?.updatedAt ? "Using the program's settings" : `Saved ${saved?.updatedAt ? new Date(saved.updatedAt).toLocaleString() : ""}`}
        </span>
        {dirty && (project || saved?.updatedAt) && <button type="button" className="ghost" onClick={() => setS(saved)} disabled={saving}>Discard</button>}
        <button type="button" className="big" onClick={save} disabled={!dirty || saving}>{saving ? "Saving…" : project ? "Save for this project" : "Save settings"}</button>
      </div>

      {editing && (
        <TemplateEditor
          kind={editing.kind}
          value={editing.value}
          builtins={builtins}
          settings={s}
          base={base}
          strap={strap}
          onSave={(x) => saveTemplate(editing.kind, x)}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
