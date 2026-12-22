// New UI: how a program's videos will look, drawn in the page (no rendering).
//  - Strap: a speaker's name strap, from a speaker template (built-in or custom).
//  - SampleFrame: one moment of a video (opener, a clip, closer) in one shape (9:16, 16:9…).
//  - TemplateEditor: makes or changes a custom style template or speaker template.
// Solid colours only (no gradients), and no thick one-side borders.
import { useEffect, useState } from "react";
import Icon from "./Icon.jsx";

// ---------- colours ----------
const hexOk = (v) => /^#[0-9a-f]{6}$/i.test(String(v || ""));
function lum(hex) {
  if (!hexOk(hex)) return 0;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export const inkOn = (hex) => (lum(hex) > 0.42 ? "#0A0C24" : "#FFFFFF");

// The colours a video will use: the program's theme, or the template's own.
export function colorsFor(settings, tpl) {
  const t = settings.theme;
  const fromTheme = { primary: t.primary, secondary: t.secondary, accent: t.accent, highlight: t.highlight, background: t.background, text: t.text, font: t.font };
  if (settings.style.colors === "theme" || !tpl) return { ...fromTheme, source: "theme" };
  const c = tpl.colors || {};
  return {
    primary: c.primary || t.primary,
    secondary: c.secondary || t.secondary,
    accent: c.accent || c.secondary || t.accent,
    highlight: c.secondary || t.highlight,
    background: c.panel || c.ink || t.background,
    text: c.text || "#FFFFFF",
    font: tpl.font || t.font,
    source: "style",
  };
}

// A built-in style (from the server's list) in the same shape as a custom one.
export function asStyle(x) {
  if (!x) return null;
  if (x.custom) return x;
  return {
    id: x.id,
    name: x.name,
    opener: x.opener || "corporate",
    captions: x.captions || "clean",
    transition: x.transition || "line",
    closer: x.closer || "logo",
    logoAnim: x.logoAnim || "wipe",
    music: x.music || "corporate",
    headline: !!x.headline,
    ticker: !!x.ticker,
    grade: "none",
    font: "Montserrat",
    colors: { primary: x.colors?.primary, secondary: x.colors?.secondary, accent: x.colors?.accent || x.colors?.secondary, text: x.colors?.text, panel: x.colors?.panel || x.colors?.ink },
  };
}

// ---------- speaker templates ----------
// The built-in straps (the names the renderer knows), drawn with the same parts as custom ones.
export const STRAP_PRESETS = [
  { id: "auto", name: "The style's own", layout: "bar", fill: "primary", corner: "round", photo: "circle", letters: "normal", size: "m" },
  { id: "minimal", name: "Minimal", layout: "plain", fill: "primary", corner: "square", photo: "none", letters: "normal", size: "m" },
  { id: "wire", name: "Wire", layout: "bar", fill: "primary", corner: "square", photo: "none", letters: "normal", size: "m" },
  { id: "red", name: "News red box", layout: "bar", fill: "custom", fillHex: "#C8102E", corner: "square", photo: "none", letters: "upper", size: "m" },
  { id: "business", name: "Business two-tone", layout: "split", fill: "primary", corner: "square", photo: "none", letters: "normal", size: "m" },
  { id: "corporate", name: "Corporate panel", layout: "bar", fill: "primary", corner: "round", photo: "circle", letters: "normal", size: "m" },
  { id: "terminal", name: "Terminal", layout: "bar", fill: "custom", fillHex: "#111111", corner: "square", photo: "square", letters: "upper", size: "s" },
  { id: "exec", name: "Executive", layout: "glass", fill: "glass", corner: "round", photo: "circle", letters: "normal", size: "s" },
  { id: "doc", name: "Documentary", layout: "plain", fill: "primary", corner: "square", photo: "none", letters: "normal", size: "m", serif: true },
  { id: "kinetic", name: "Kinetic", layout: "tag", fill: "accent", corner: "square", photo: "none", letters: "upper", size: "l" },
];
export const NEW_SPEAKER = { name: "", layout: "pill", fill: "primary", fillHex: "#191970", text: "auto", corner: "pill", photo: "circle", letters: "normal", size: "m", animation: "slide" };

const LINE = {
  "name-title-org": "Chief Executive Officer, Proxtera",
  "name-org": "Proxtera",
  "name-title": "Chief Executive Officer",
  name: "",
};

export function Strap({ tpl, c, show = "name-title-org", photos = true, anim = true }) {
  const t = { ...NEW_SPEAKER, ...tpl };
  const fill = t.fill === "custom" ? t.fillHex : t.fill === "glass" ? "rgba(8, 10, 30, 0.62)" : c[t.fill] || c.primary;
  const ink = t.text === "light" ? "#FFFFFF" : t.text === "dark" ? "#0A0C24" : t.fill === "glass" ? "#FFFFFF" : inkOn(fill);
  const role = LINE[show];
  return (
    <div
      className={`qstrap L-${t.layout} C-${t.corner} S-${t.size}${t.letters === "upper" ? " up" : ""}${t.serif ? " serif" : ""}${anim ? ` A-${t.animation || "slide"}` : ""}`}
      style={{ "--sf": fill, "--si": ink, "--s2": c.secondary, "--s2i": inkOn(c.secondary), "--sa": c.accent }}
    >
      {photos && t.photo !== "none" && <span className={`qsface P-${t.photo}`}>AT</span>}
      <span className="qstx">
        <b>Alex Tan</b>
        {role && <small>{role}</small>}
      </span>
    </div>
  );
}

// ---------- one moment of a video, in one shape ----------
const PEOPLE = [
  { n: "Alex Tan", t: "Chief Executive Officer", o: "Proxtera", c: "#c8a98f" },
  { n: "Priya Raman", t: "Head of Payments", o: "MAS", c: "#a77f62" },
  { n: "Daniel Okafor", t: "Partner", o: "GFTN", c: "#8c6a52" },
];
const SIZES = { "9:16": [9, 16], "16:9": [16, 9], "4:5": [4, 5], "1:1": [1, 1] };
export const SHAPES = [
  ["9:16", "Shorts, Reels", "1080 × 1920"],
  ["16:9", "YouTube, LinkedIn", "1920 × 1080"],
  ["4:5", "Feed", "1080 × 1350"],
  ["1:1", "Square", "1080 × 1080"],
];

export function SampleFrame({ aspect = "16:9", height = 220, moment = "clip", c, style, strap, settings, base = "" }) {
  const [w, h] = SIZES[aspect] || SIZES["16:9"];
  const st = style || {};
  const sp = settings.speaker;
  const info = settings.info;
  const logo = settings.logos.programDark || settings.logos.program;
  const name = info.name || "Program";
  const when = [info.city, info.startDate && new Date(`${info.startDate}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })].filter(Boolean).join(" · ");
  const font = `"${c.font || "Montserrat"}", "Open Sans", sans-serif`;
  const tall = h > w;
  const sponsors = settings.sponsors.filter((x) => x.logo).slice(0, tall ? 6 : 8);
  // the caption: the highlight colour and how many words fit on a line
  const hl = st.capColor === "custom" ? st.capColorHex : st.capColor === "highlight" ? c.highlight : st.capColor === "primary" ? c.primary : c.accent;
  const SAY = {
    2: "Cut 80%",
    3: "Costs fall 80%",
    4: "Costs could fall 80%",
    5: "Stablecoins cut costs 80%",
    6: "Stablecoins can cut costs 80%",
    7: "Stablecoins can cut the cost 80%",
    8: "Stablecoins can cut the cost by 80%",
    9: "Stablecoins can cut payment costs by up to 80%",
    10: "Stablecoins can cut cross-border payment costs by up to 80%",
  };
  // where the caption sits: its height from the bottom, its width and its alignment
  const cw = st.capWidth ?? 84;
  const ca = st.capAlign || "center";
  const capBox = { bottom: `${st.capY ?? 8}%`, width: `${cw}%`, left: ca === "left" ? "5%" : ca === "right" ? `${95 - cw}%` : `${(100 - cw) / 2}%`, textAlign: ca };
  const line = SAY[Math.max(2, Math.min(10, st.capWords || 6))].split(" ");
  return (
    <div className={`qsf M-${moment} O-${st.opener || "corporate"} K-${st.captions || "clean"} G-${st.grade || "none"} CP-${st.capPos || "bottom"} CS-${st.capSize || "m"} CB-${st.capBox || "none"}${st.capCase === "upper" ? " CU" : ""}${st.capHighlight === false ? " CH0" : ""}${tall ? " tall" : ""}`} style={{ height, width: (height * w) / h, "--p": c.primary, "--pi": inkOn(c.primary), "--s": c.secondary, "--a": c.accent, "--ai": inkOn(c.accent), "--h": c.highlight, "--b": c.background, "--t": c.text, "--hl": hl, "--hli": inkOn(hl), fontFamily: font }}>
      {moment === "opener" && (
        <div className="qsfopen">
          {st.opener === "breaking" && <span className="qsfbreak">BREAKING</span>}
          {logo ? <img className="qsflogo" src={base + logo} alt="" /> : <span className="qsflogo txt">{name}</span>}
          <span className="qsfkick">{when || "City · Date"}</span>
          <b className="qsftitle">{info.tagline || "Innovating Finance. For Everyone."}</b>
          <span className="qsfbar" />
        </div>
      )}
      {moment === "clip" && (
        <>
          <div className="qsfvideo">
            <span className="qsfhead" />
            <span className="qsfbody" />
          </div>
          <span className="qsfgrade" />
          {logo ? <img className="qsfbug" src={base + logo} alt="" /> : <span className="qsfbug txt">{name.split(" ").slice(0, 2).join(" ")}</span>}
          {st.headline && <div className="qsfheadline"><span>{st.headlineLabel || "FINTECH"}</span>Stablecoins and cross-border payments</div>}
          {sp && (
            <div className={`qsfstrap pos-${sp.strapPos}`} style={{ [sp.strapPos?.[0] === "t" ? "top" : "bottom"]: `${sp.strapY ?? 26}%` }}>
              <Strap tpl={strap} c={c} show={sp.show} photos={sp.photos} />
            </div>
          )}
          {settings.style.captions && (
            <div className={`qsfcap A-${st.capAlign || "center"}`} style={capBox}>
              <span className="qsfcapt">{st.captions === "kinetic" ? <><em>80%</em> cheaper</> : <>{line.slice(0, -1).join(" ")} <em>{line.at(-1)}</em></>}</span>
            </div>
          )}
          {st.ticker && <div className="qsfticker"><span>LIVE</span>{when || "Program"} · {name}</div>}
        </>
      )}
      {moment === "speakers" && (
        <div className={`qsfspk L-${sp?.cardLayout || "grid"} A-${sp?.cardAlign || "center"} B-${sp?.cardBg || "background"}`}>
          <span className="qsfspkkick">{name}</span>
          <b className="qsfspktitle">{sp?.cardTitle || "Speakers"}</b>
          <div className="qsfspkpeople">
            {(sp?.cardLayout === "spotlight" ? PEOPLE.slice(0, 1) : PEOPLE).map((p) => (
              <div key={p.n} className="qsfspkp">
                {sp?.cardPhoto !== "none" && <span className={`qsfspkface P-${sp?.cardPhoto || "circle"}`} style={{ background: p.c }}>{p.n.split(" ").map((w) => w[0]).join("")}</span>}
                <span className="qsfspktx">
                  <b>{p.n}</b>
                  {sp?.cardShow !== "name" && <small>{sp?.cardShow === "name-org" ? p.o : sp?.cardShow === "name-title" ? p.t : `${p.t}, ${p.o}`}</small>}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      {moment === "closer" && (
        <div className={`qsfclose C-${st.closer || "logo"}`}>
          {logo ? <img className="qsflogo" src={base + logo} alt="" /> : <span className="qsflogo txt">{name}</span>}
          {info.hashtag && st.closerHashtag !== false && <span className="qsfkick">{info.hashtag}</span>}
          {info.website && st.closerSite !== false && <span className="qsfsite">{info.website.replace(/^https?:\/\//, "")}</span>}
          {settings.style.sponsorsOnCloser && (
            <div className="qsfsponsors">
              {sponsors.length ? sponsors.map((x, i) => <span key={i}><img src={base + x.logo} alt="" /></span>) : <small>Sponsor logos show here</small>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ---------- the template builder ----------
const OPENERS = [["corporate", "Corporate"], ["wire", "Wire"], ["news", "News"], ["breaking", "Breaking news"], ["kinetic", "Kinetic"], ["documentary", "Documentary"], ["minimal", "Minimal"], ["data", "Data"], ["none", "No opener"]];
const CAPTIONS = [["clean", "Clean"], ["bold", "Bold"], ["boxed", "Boxed"], ["kinetic", "Kinetic (one word)"], ["minimal", "Minimal"], ["editorial", "Editorial (serif)"], ["doc", "Documentary"]];
const TRANSITIONS = [["line", "Line"], ["lines", "Lines"], ["slide", "Slide"], ["flash", "Flash"], ["dip", "Dip to colour"], ["cut", "Straight cut"]];
const CLOSERS = [["logo", "Logo"], ["wire", "Wire"], ["lines", "Lines"], ["documentary", "Documentary"], ["minimal", "Minimal"], ["none", "No closer"]];
const LOGO_ANIMS = [["wipe", "Wipe"], ["pop", "Pop"], ["slide", "Slide"], ["rise", "Rise"], ["fade", "Fade"]];
const GRADES = [["none", "None"], ["news", "News"], ["cool", "Cool"], ["warm", "Warm"], ["doc", "Film"]];
const FONTS = ["Montserrat", "Open Sans", "Inter", "Playfair Display", "IBM Plex Sans"];
const LAYOUTS = [["pill", "Pill"], ["bar", "Bar"], ["split", "Two-tone"], ["tag", "Tag"], ["glass", "Glass"], ["plain", "Text only"]];
const FILLS = [["primary", "Primary"], ["secondary", "Secondary"], ["accent", "Accent"], ["highlight", "Highlight"], ["glass", "Glass"], ["custom", "Own colour"]];

function Seg({ value, options, onChange, label }) {
  return (
    <div className="gqseg" role="radiogroup" aria-label={label}>
      {options.map(([v, l]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} className={value === v ? "on" : ""} onClick={() => onChange(v)}>{l}</button>
      ))}
    </div>
  );
}
function Row({ label, children, hint }) {
  return (
    <div className="gqtrow">
      <span className="gqlabel">{label}</span>
      {children}
      {hint && <span className="gqhint">{hint}</span>}
    </div>
  );
}
function Pick({ value, options, onChange }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );
}

export function TemplateEditor({ kind, value, builtins, settings, base, strap, onSave, onClose }) {
  const [t, setT] = useState(value);
  const [moment, setMoment] = useState(kind === "style" ? "opener" : "clip");
  const [aspect, setAspect] = useState("16:9");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [play, setPlay] = useState(0); // replays the strap animation
  const set = (patch) => setT((x) => ({ ...x, ...patch }));
  const setColor = (k, v) => setT((x) => ({ ...x, colors: { ...x.colors, [k]: v.toUpperCase() } }));
  useEffect(() => {
    const esc = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);

  // the preview: the program's colours, unless this style is set to its own
  const ownColours = kind === "style" && settings.style.colors === "style";
  const c = kind === "style" ? colorsFor({ ...settings, style: { ...settings.style, colors: ownColours ? "style" : "theme" } }, t) : colorsFor(settings, null);
  const strapTpl = kind === "speaker" ? t : strap;
  const style = kind === "style" ? t : null;

  async function save() {
    if (!t.name?.trim()) return setError("Give the template a name.");
    setBusy(true);
    setError("");
    try {
      await onSave(t);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  return (
    <div className="gqmodal" role="dialog" aria-modal="true" aria-label={kind === "style" ? "Style template" : "Speaker template"} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="gqmodalbox">
        <header className="gqmodalhead">
          <div>
            <span className="gqlabel">{value.id ? "Edit" : "New"} {kind === "style" ? "style template" : "speaker template"}</span>
            <input className="gqtname" type="text" value={t.name} onChange={(e) => set({ name: e.target.value })} placeholder={kind === "style" ? "e.g. SFF corporate" : "e.g. SFF speaker pill"} autoFocus aria-label="Template name" />
          </div>
          <button type="button" className="iconbtn" onClick={onClose} aria-label="Close"><Icon name="x" size={16} /></button>
        </header>

        <div className="gqmodalbody">
          <div className="gqtform">
            {kind === "style" ? (
              <>
                <Row label="Start from" hint="Copies that style's parts; change any of them below.">
                  <select
                    value={t.base || ""}
                    onChange={(e) => {
                      const b = asStyle(builtins.find((x) => x.id === e.target.value));
                      if (b) setT((x) => ({ ...x, base: b.id, opener: b.opener, captions: b.captions, transition: b.transition, closer: b.closer, logoAnim: b.logoAnim, music: b.music, headline: b.headline, ticker: b.ticker, colors: { ...x.colors, ...Object.fromEntries(Object.entries(b.colors).filter(([, v]) => hexOk(v))) } }));
                    }}
                  >
                    <option value="">Blank</option>
                    {builtins.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </select>
                </Row>
                <div className="gqtgrid">
                  <Row label="Opener"><Pick value={t.opener} options={OPENERS} onChange={(v) => (set({ opener: v }), setMoment("opener"))} /></Row>
                  <Row label="Logo animation"><Pick value={t.logoAnim} options={LOGO_ANIMS} onChange={(v) => set({ logoAnim: v })} /></Row>
                  <Row label="Captions"><Pick value={t.captions} options={CAPTIONS} onChange={(v) => (set({ captions: v }), setMoment("clip"))} /></Row>
                  <Row label="Between clips"><Pick value={t.transition} options={TRANSITIONS} onChange={(v) => set({ transition: v })} /></Row>
                  <Row label="Closer"><Pick value={t.closer} options={CLOSERS} onChange={(v) => (set({ closer: v }), setMoment("closer"))} /></Row>
                  <Row label="Colour grade"><Pick value={t.grade} options={GRADES} onChange={(v) => (set({ grade: v }), setMoment("clip"))} /></Row>
                  <Row label="Music"><Pick value={t.music} options={[["corporate", "Corporate"], ["upbeat", "Upbeat"], ["calm", "Calm"], ["news", "News"], ["none", "No music"]]} onChange={(v) => set({ music: v })} /></Row>
                  <Row label="Font"><Pick value={t.font} options={FONTS.map((f) => [f, f])} onChange={(v) => set({ font: v })} /></Row>
                </div>
                <div className="gqtchecks">
                  <label className="gqtoggle"><input type="checkbox" checked={t.headline} onChange={(e) => (set({ headline: e.target.checked }), setMoment("clip"))} /><span /> Headline strap</label>
                  <label className="gqtoggle"><input type="checkbox" checked={t.ticker} onChange={(e) => (set({ ticker: e.target.checked }), setMoment("clip"))} /><span /> Ticker</label>
                </div>
                <Row label="The template's own colours" hint={ownColours ? "In use: this program is set to the template's own colours." : "Not in use now: this program uses its theme colours. Switch to “Template's own” in Style template to use these."}>
                  <div className="gqtcolors">
                    {[["primary", "Primary"], ["secondary", "Secondary"], ["accent", "Accent"], ["text", "Text"], ["panel", "Background"]].map(([k, l]) => (
                      <label key={k} className="gqswatch sm">
                        <input type="color" value={t.colors[k]} onChange={(e) => setColor(k, e.target.value)} />
                        <span className="chip" style={{ background: t.colors[k] }} />
                        <span><b>{l}</b><small>{t.colors[k]}</small></span>
                      </label>
                    ))}
                  </div>
                </Row>
              </>
            ) : (
              <>
                <Row label="Layout">
                  <div className="gqlayouts">
                    {LAYOUTS.map(([v, l]) => (
                      <button key={v} type="button" className={`gqlayout${t.layout === v ? " on" : ""}`} aria-pressed={t.layout === v} onClick={() => (set({ layout: v, corner: v === "pill" ? "pill" : t.corner === "pill" ? "round" : t.corner }), setPlay((n) => n + 1))}>
                        <span className="gqlayoutprev"><Strap tpl={{ ...t, layout: v, corner: v === "pill" ? "pill" : t.corner, size: "s" }} c={c} show="name-title" photos anim={false} /></span>
                        <b>{l}</b>
                      </button>
                    ))}
                  </div>
                </Row>
                <Row label="Colour" hint="Theme colours follow the program's Theme.">
                  <div className="gqfills">
                    {FILLS.map(([v, l]) => {
                      const sw = v === "custom" ? t.fillHex : v === "glass" ? "rgba(8,10,30,0.62)" : c[v];
                      return (
                        <button key={v} type="button" className={`gqfill${t.fill === v ? " on" : ""}`} aria-pressed={t.fill === v} onClick={() => set({ fill: v })}>
                          <i style={{ background: sw }} /> {l}
                        </button>
                      );
                    })}
                    {t.fill === "custom" && (
                      <label className="gqswatch sm">
                        <input type="color" value={t.fillHex} onChange={(e) => set({ fillHex: e.target.value.toUpperCase() })} />
                        <span className="chip" style={{ background: t.fillHex }} />
                        <span><b>Own colour</b><small>{t.fillHex}</small></span>
                      </label>
                    )}
                  </div>
                </Row>
                <div className="gqtgrid">
                  <Row label="Text"><Seg value={t.text} options={[["auto", "Auto"], ["light", "White"], ["dark", "Dark"]]} onChange={(v) => set({ text: v })} label="Text colour" /></Row>
                  <Row label="Corners"><Seg value={t.corner} options={[["square", "Square"], ["round", "Round"], ["pill", "Pill"]]} onChange={(v) => set({ corner: v })} label="Corners" /></Row>
                  <Row label="Photo"><Seg value={t.photo} options={[["circle", "Circle"], ["square", "Square"], ["none", "None"]]} onChange={(v) => set({ photo: v })} label="Photo" /></Row>
                  <Row label="Letters"><Seg value={t.letters} options={[["normal", "Aa"], ["upper", "AA"]]} onChange={(v) => set({ letters: v })} label="Letters" /></Row>
                  <Row label="Size"><Seg value={t.size} options={[["s", "S"], ["m", "M"], ["l", "L"]]} onChange={(v) => set({ size: v })} label="Size" /></Row>
                  <Row label="Comes in"><Seg value={t.animation} options={[["slide", "Slide"], ["fade", "Fade"], ["pop", "Pop"], ["wipe", "Wipe"]]} onChange={(v) => (set({ animation: v }), setPlay((n) => n + 1))} label="Animation" /></Row>
                </div>
              </>
            )}
          </div>

          <aside className="gqtpreview">
            <div className="gqtprevbar">
              {kind === "style" && <Seg value={moment} options={[["opener", "Opener"], ["clip", "Clip"], ["closer", "Closer"]]} onChange={setMoment} label="Moment" />}
              <Seg value={aspect} options={[["16:9", "16:9"], ["9:16", "9:16"]]} onChange={setAspect} label="Shape" />
              {kind === "speaker" && <button type="button" className="ghost sm" onClick={() => setPlay((n) => n + 1)}><Icon name="play" size={12} /> Play</button>}
            </div>
            <div className="gqtstage">
              <SampleFrame key={play} aspect={aspect} height={aspect === "9:16" ? 420 : 236} moment={moment} c={c} style={style || undefined} strap={strapTpl || undefined} settings={settings} base={base} />
            </div>
            <p className="gqhint">A sketch in this program's details{kind === "style" && !ownColours ? " and theme colours" : ""}. The finished video is drawn by the renderer.</p>
          </aside>
        </div>

        <footer className="gqmodalfoot">
          {error && <span className="gqerr">{error}</span>}
          <span className="gqhint">Saved to your templates: every program can use it.</span>
          <button type="button" className="ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="big" onClick={save} disabled={busy}>{busy ? "Saving…" : value.id ? "Save template" : "Create template"}</button>
        </footer>
      </div>
    </div>
  );
}
