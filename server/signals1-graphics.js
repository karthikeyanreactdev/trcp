// Shorts v2 broadcast graphics: a "style" is a package of parts (opener with the event logo,
// lower third, captions, headline strap, ticker, corner bug, number callouts, transitions,
// closer with the end logo, colour grade) in its own colours and fonts. The text and motion
// graphics are one .ass subtitle file over the whole Short; logos and backgrounds are done in
// ffmpeg (see renderShort in shorts.js).
//
// Styles are generic looks inspired by kinds of broadcasters (wire services, UK news,
// business news, market terminals...) and never use anyone's name or logo: only yours.

// ---------- small ASS helpers ----------
export const assTime = (t) => {
  const cs = Math.max(0, Math.round(t * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`;
};
export const assText = (t) => String(t || "").replace(/\\/g, "\\\\").replace(/[{}]/g, "").replace(/\n/g, "\\N");
// "#BB1919" → "&H001919BB&" (alpha, blue, green, red)
export const assColor = (hex, alpha = "00") => {
  const h = /^#?([0-9a-f]{6})$/i.exec(hex || "")?.[1] || "BB1919";
  return `&H${alpha}${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}&`.toUpperCase();
};

// Caption lines of up to `max` words, breaking after punctuation.
export function chunkWords(words, max = 4) {
  const out = [];
  let cur = [];
  for (const w of words) {
    cur.push(w);
    const n = cur.length;
    if (n >= max || (n >= Math.min(2, max) && /[,.!?;:]$/.test(w.text))) {
      out.push(cur);
      cur = [];
    }
  }
  if (cur.length) out.push(cur);
  return out;
}

// Spread a piece of text over a time span, word by word (weighted by length).
export function timeWords(text, start, end) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  if (!words.length || end <= start) return [];
  const weights = words.map((w) => Math.max(2, w.replace(/[^\p{L}\p{N}]/gu, "").length) + (/[,.!?;:]$/.test(w) ? 3 : 0));
  const total = weights.reduce((a, b) => a + b, 0);
  let t = start;
  return words.map((w, k) => {
    const d = ((end - start) * weights[k]) / total;
    const item = { text: w, start: t, end: t + d };
    t += d;
    return item;
  });
}

// The word to make stand out: a number, an ALL-CAPS word, or the longest word.
export function emphasis(line) {
  const clean = (w) => w.text.replace(/[^\p{L}\p{N}%$]/gu, "");
  let k = line.findIndex((w) => /\d/.test(w.text) || (clean(w).length > 1 && clean(w) === clean(w).toUpperCase() && /\p{L}/u.test(clean(w))));
  if (k === -1) {
    const lens = line.map((w) => clean(w).length);
    const max = Math.max(...lens);
    k = max >= 6 ? lens.indexOf(max) : -1;
  }
  return k;
}

// ---------- the styles ----------

const BASE = {
  font: "Helvetica Neue",
  headFont: "Helvetica Neue",
  colors: { primary: "#FF8000", secondary: "#FFFFFF", ink: "#1C1C1C", panel: "#262626", text: "#FFFFFF", light: "#F4F4F2" },
  opener: "wire", // wire | news | breaking | corporate | kinetic | documentary | minimal | data | none
  openerSeconds: 3.4,
  lower: "wire", // wire | red | business | terminal | corporate | exec | doc | minimal | kinetic
  captions: "clean", // clean | bold | boxed | kinetic | minimal | editorial | doc
  headline: false, // a strap with the Short's headline during the clips
  label: "", // the label box on the headline strap / ticker
  ticker: false,
  bug: "dateline", // dateline | live | logo | none
  statPop: false, // big number callouts when a figure is said
  transition: "line", // cut | line | lines | slide | flash | dip
  closer: "wire", // wire | logo | lines | documentary | minimal | none
  closerSeconds: 3,
  grade: "none", // none | news | cool | warm | doc
  letterbox: false,
  framing: null, // "split" for split-screen
  logoAnim: "wipe", // wipe | pop | slide | rise | fade
  music: "news", // background music mood (scripts/music.py): upbeat | news | corporate | calm
};
const S = (o) => ({ ...BASE, ...o, colors: { ...BASE.colors, ...(o.colors || {}) } });

export const STYLES = [
  // ---- News channel looks ----
  S({ id: "wire", group: "News channel looks", name: "Wire service (Reuters-style)", desc: "Reuters-style news-agency look. Clean and factual: one orange accent, thin line reveals, a place/date dateline, calm captions on a dark band. Like international news agencies." }),
  S({ id: "uk-news", group: "News channel looks", name: "UK newsroom", desc: "Red and white: red strap with name box, headline strap, LIVE tag and a ticker.", colors: { primary: "#BB1919", ink: "#141414", panel: "#FFFFFF" }, font: "Helvetica Neue", opener: "news", lower: "red", captions: "clean", headline: true, label: "NEWS", ticker: true, bug: "live", transition: "slide", closer: "logo", logoAnim: "pop", grade: "news" }),
  S({ id: "business", music: "news", group: "News channel looks", name: "Business news", desc: "Blue and gold financial-TV look: two-tone name strap, boxed captions, markets ticker.", colors: { primary: "#0B5CAD", secondary: "#F5B70A", ink: "#0B1E3A", panel: "#FFFFFF" }, font: "Arial", headFont: "Arial", opener: "news", lower: "business", captions: "boxed", headline: true, label: "MARKETS", ticker: true, bug: "logo", transition: "lines", closer: "lines", logoAnim: "slide", grade: "news" }),
  S({ id: "terminal", music: "news", group: "News channel looks", name: "Markets terminal", desc: "Black, amber and violet data look: numbers pop up as callouts, data ticker, grid opener.", colors: { primary: "#FB8B1E", secondary: "#7B61FF", ink: "#000000", panel: "#111111" }, font: "DIN Alternate", headFont: "DIN Alternate", opener: "data", lower: "terminal", captions: "clean", ticker: true, label: "DATA", bug: "dateline", statPop: true, transition: "slide", closer: "logo", logoAnim: "wipe", grade: "cool" }),
  S({ id: "broadcast-package", group: "News channel looks", name: "Modern broadcast package", desc: "A complete on-air look: opener, straps, headline bar and colour line wipes.", colors: { primary: "#E4002B", secondary: "#1E3A8A", ink: "#0F172A" }, font: "Avenir Next", headFont: "Avenir Next", opener: "news", lower: "corporate", captions: "boxed", headline: true, label: "TOP STORY", transition: "lines", closer: "lines", logoAnim: "pop", grade: "news" }),
  S({ id: "corporate-event", music: "corporate", group: "News channel looks", name: "Corporate event", desc: "Conference look: gradient opener with your event logo, clean straps, logo in the corner.", colors: { primary: "#2563EB", secondary: "#14B8A6", ink: "#0B1220" }, font: "Avenir Next", headFont: "Avenir Next", opener: "corporate", lower: "corporate", captions: "clean", bug: "logo", transition: "lines", closer: "lines", logoAnim: "pop" }),

  // ---- Broadcast news ----
  S({ id: "broadcast-motion", music: "upbeat", group: "Broadcast news", name: "Broadcast motion graphics", desc: "Punchy on-air motion: sweeping bars, red strap, bold captions.", colors: { primary: "#C8102E", ink: "#111111" }, opener: "news", lower: "red", captions: "bold", transition: "lines", closer: "logo", logoAnim: "pop", grade: "news" }),
  S({ id: "news-package", group: "Broadcast news", name: "News package", desc: "Everything on: opener, straps, headline bar, ticker, LIVE tag, wipes, closer.", colors: { primary: "#D7261E", ink: "#111111" }, opener: "news", lower: "red", captions: "clean", headline: true, label: "LATEST", ticker: true, bug: "live", transition: "slide", closer: "lines", logoAnim: "pop", grade: "news" }),
  S({ id: "news-opener", group: "Broadcast news", name: "News opener", desc: "A longer, bigger opener animation with your event logo, then a clean report.", colors: { primary: "#E30613", ink: "#0D0D0D" }, opener: "news", openerSeconds: 4.4, lower: "wire", captions: "clean", transition: "flash", closer: "logo", logoAnim: "pop" }),
  S({ id: "lower-third", music: "corporate", group: "Broadcast news", name: "Lower third focus", desc: "Big two-tone name straps that stay longer; small captions.", colors: { primary: "#0057B8", secondary: "#FFD100", ink: "#0A1A33" }, lower: "business", captions: "minimal", opener: "minimal", transition: "dip", closer: "minimal", logoAnim: "rise" }),
  S({ id: "breaking", group: "Broadcast news", name: "Breaking news", desc: "BREAKING NEWS slam opener, red headline bar, flashing LIVE tag, ticker.", colors: { primary: "#E10600", ink: "#0B0B0B" }, opener: "breaking", lower: "red", captions: "boxed", headline: true, label: "BREAKING", ticker: true, bug: "live", transition: "flash", closer: "logo", logoAnim: "pop", grade: "news" }),
  S({ id: "ticker", group: "Broadcast news", name: "News ticker", desc: "A scrolling ticker and headline bar under the whole report.", colors: { primary: "#C8102E", ink: "#111111" }, opener: "news", lower: "wire", captions: "clean", headline: true, label: "LATEST", ticker: true, transition: "slide", closer: "logo" }),
  S({ id: "headline-strap", group: "Broadcast news", name: "Headline strap", desc: "An animated headline strap with a label box stays on screen.", colors: { primary: "#B80000", ink: "#121212" }, opener: "wire", lower: "red", captions: "clean", headline: true, label: "TOP STORY", transition: "line", closer: "wire" }),
  S({ id: "live", group: "Broadcast news", name: "Live news", desc: "LIVE tag with a pulsing dot, live headline bar and ticker.", colors: { primary: "#E4002B", ink: "#101010" }, opener: "news", lower: "red", captions: "clean", headline: true, label: "LIVE", ticker: true, bug: "live", transition: "flash", closer: "logo", logoAnim: "pop" }),
  S({ id: "editorial", music: "calm", group: "Broadcast news", name: "Editorial motion", desc: "Paper and serif: magazine-style opener and captions with highlighted words.", colors: { primary: "#C8102E", secondary: "#F5C518", ink: "#F3EEE3", panel: "#161412", text: "#161412", light: "#F3EEE3" }, font: "Georgia", headFont: "Georgia", opener: "minimal", lower: "exec", captions: "editorial", transition: "slide", closer: "minimal", logoAnim: "rise" }),
  S({ id: "data-news", group: "Broadcast news", name: "Data-driven news", desc: "Figures said in the clip become big animated callouts; grid opener; data ticker.", colors: { primary: "#00A3E0", secondary: "#FFB000", ink: "#06121F" }, font: "DIN Alternate", headFont: "DIN Alternate", opener: "data", lower: "terminal", captions: "clean", statPop: true, ticker: true, label: "BY THE NUMBERS", transition: "slide", closer: "logo", logoAnim: "wipe", grade: "cool" }),

  // ---- Corporate / FinTech ----
  S({ id: "corporate-opener", music: "corporate", group: "Corporate / FinTech", name: "Corporate event opener", desc: "A polished gradient opener with line draws and your event logo.", colors: { primary: "#3B82F6", secondary: "#22D3EE", ink: "#0A0F1E" }, font: "Avenir Next", headFont: "Avenir Next", opener: "corporate", openerSeconds: 4, lower: "corporate", captions: "clean", transition: "lines", closer: "lines", logoAnim: "pop" }),
  S({ id: "highlight-reel", music: "upbeat", group: "Corporate / FinTech", name: "Conference highlight reel", desc: "Energetic: kinetic opener, bold captions, white flashes, event logo in the corner.", colors: { primary: "#F97316", secondary: "#FACC15", ink: "#111827" }, font: "Futura", headFont: "Futura", opener: "kinetic", lower: "minimal", captions: "bold", bug: "logo", transition: "flash", closer: "logo", logoAnim: "pop", grade: "warm" }),
  S({ id: "kinetic", music: "upbeat", group: "Corporate / FinTech", name: "Kinetic typography", desc: "Words pop on one by one in big type, in your colours.", colors: { primary: "#FACC15", secondary: "#22D3EE", ink: "#0B0B0B" }, font: "Futura", headFont: "Futura", opener: "kinetic", lower: "kinetic", captions: "kinetic", transition: "slide", closer: "logo", logoAnim: "pop" }),
  S({ id: "line-transitions", music: "corporate", group: "Corporate / FinTech", name: "Line animation transitions", desc: "Thin lines draw on and sweep between clips.", colors: { primary: "#6366F1", secondary: "#06B6D4", ink: "#0B1020" }, font: "Avenir Next", headFont: "Avenir Next", opener: "corporate", lower: "wire", captions: "clean", transition: "lines", closer: "lines", logoAnim: "wipe" }),
  S({ id: "infographics", music: "corporate", group: "Corporate / FinTech", name: "Animated infographics", desc: "Numbers become animated infographic callouts; clean data styling.", colors: { primary: "#10B981", secondary: "#3B82F6", ink: "#0B1220" }, font: "Avenir Next", headFont: "Avenir Next", opener: "data", lower: "corporate", captions: "clean", statPop: true, transition: "slide", closer: "lines", logoAnim: "rise" }),
  S({ id: "dynamic-wipes", music: "upbeat", group: "Corporate / FinTech", name: "Dynamic line wipes", desc: "Bold three-colour bar wipes between every clip.", colors: { primary: "#F43F5E", secondary: "#6366F1", ink: "#0F0F1A" }, font: "Futura", headFont: "Futura", opener: "corporate", lower: "corporate", captions: "bold", transition: "lines", closer: "lines", logoAnim: "slide" }),
  S({ id: "split-screen", music: "corporate", group: "Corporate / FinTech", name: "Split-screen presentation", desc: "The stage or slides on top, the speaker below, with a divider line.", colors: { primary: "#0EA5E9", secondary: "#F59E0B", ink: "#0B1220" }, font: "Avenir Next", headFont: "Avenir Next", opener: "corporate", lower: "corporate", captions: "clean", framing: "split", transition: "line", closer: "lines", logoAnim: "pop" }),
  S({ id: "minimal", music: "calm", group: "Corporate / FinTech", name: "Minimalist motion", desc: "Quiet and premium: thin type, small captions, soft fades.", colors: { primary: "#FFFFFF", secondary: "#A3A3A3", ink: "#0A0A0A" }, opener: "minimal", lower: "minimal", captions: "minimal", bug: "none", transition: "dip", closer: "minimal", logoAnim: "fade" }),
  S({ id: "documentary", music: "calm", group: "Corporate / FinTech", name: "Documentary", desc: "Cinematic: letterbox, softer film colour, serif titles, fades to black.", colors: { primary: "#E8D9B5", secondary: "#9C8F74", ink: "#000000" }, font: "Georgia", headFont: "Baskerville", opener: "documentary", lower: "doc", captions: "doc", bug: "none", transition: "dip", closer: "documentary", grade: "doc", letterbox: true, logoAnim: "fade" }),
  S({ id: "executive", music: "calm", group: "Corporate / FinTech", name: "Executive interview", desc: "Understated name strap with a fine line, cool grade, subtle captions.", colors: { primary: "#C9A227", secondary: "#94A3B8", ink: "#0B1220" }, font: "Avenir Next", headFont: "Georgia", opener: "minimal", lower: "exec", captions: "minimal", bug: "none", transition: "dip", closer: "minimal", grade: "cool", logoAnim: "fade" }),

  // ---- the original look ----
  S({ id: "classic", music: "upbeat", group: "Original", name: "Talk clip (original)", desc: "The first Shorts look: big bold captions and a red name strap, no opener.", colors: { primary: "#BB1919" }, font: "Arial", headFont: "Arial Black", opener: "none", lower: "red", captions: "bold", bug: "none", transition: "cut", closer: "none" }),
];

export const styleList = () =>
  STYLES.map(({ id, name, group, desc, colors, opener, closer, ticker, headline, statPop, bug, label, logoAnim, transition, font, music }) => ({
    id, name, group, desc, colors, opener, closer, ticker, headline, statPop, bug, label, logoAnim, transition, font, music,
  }));

// The style with the user's choices on top (brand colour, parts switched on or off).
export function resolveStyle(look = {}) {
  const base = STYLES.find((s) => s.id === look.style) || STYLES[0];
  const st = { ...base, colors: { ...base.colors } };
  if (/^#[0-9a-f]{6}$/i.test(look.brandColor || "")) st.colors.primary = look.brandColor;
  const parts = look.parts || {};
  if (parts.opener === false) st.opener = "none";
  if (parts.closer === false) st.closer = "none";
  if (typeof parts.ticker === "boolean") st.ticker = parts.ticker;
  if (typeof parts.headline === "boolean") st.headline = parts.headline;
  if (typeof parts.statPop === "boolean") st.statPop = parts.statPop;
  if (parts.bug) st.bug = parts.bug;
  if (look.label) st.label = look.label;
  if (look.strapStyle && look.strapStyle !== "auto") st.lower = look.strapStyle; // v3: chosen name strap
  if (look.logoAnim && look.logoAnim !== "auto") st.logoAnim = look.logoAnim;
  if (look.transition && look.transition !== "auto") st.transition = look.transition;
  return st;
}

// ---------- the overlay ----------

// items: the timeline (opener, cards, clips, closer) with t0/t1. cardText draws the old-style
// card titles (shared with the card preview). Returns { ass, srt }.
export function buildOverlay({ W, H, items, look, st, meta = {}, cardText }) {
  const C = st.colors;
  const u = Math.min(W, H) / 1080; // scale everything from a 1080-wide design (the short side)
  const px = (v) => Math.round(v * u);
  const ev = [];
  const srt = [];
  const add = (layer, a, b, style, text) => {
    if (b - a > 0.02) ev.push(`Dialogue: ${layer},${assTime(a)},${assTime(b)},${style},,0,0,0,,${text}`);
  };
  const col = (hex, a = "00") => assColor(hex, a);
  // a rectangle: optional grow-from-left (grow ms) and fade
  const rect = (layer, a, b, x, y, w, h, color, { alpha = "00", grow = 0, fade = [120, 160], move } = {}) =>
    add(
      layer,
      a,
      b,
      "Box",
      `{\\an7${move ? `\\move(${move[0]},${move[1]},${x},${y},0,${move[2] || 260})` : `\\pos(${x},${y})`}\\1c${col(color)}\\1a&H${alpha}&\\bord0\\shad0${fade ? `\\fad(${fade[0]},${fade[1]})` : ""}${grow ? `\\fscx0\\t(0,${grow},0.5,\\fscx100)` : ""}\\p1}m 0 0 l ${Math.round(w)} 0 l ${Math.round(w)} ${Math.round(h)} l 0 ${Math.round(h)}{\\p0}`
    );
  const text = (layer, a, b, style, x, y, s, tags = "") => add(layer, a, b, style, `{\\an7\\pos(${x},${y})${tags}}${assText(s)}`);
  const estW = (s, size, k = 0.56) => String(s).length * size * k;
  const lightBg = (hex) => {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || "");
    if (!m) return false;
    const lin = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    const [r, g, b] = m.slice(1).map((h) => lin(parseInt(h, 16)));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.35;
  };
  // small text in a dark accent colour (dark red, navy) is hard to read on dark video: lighten it
  const readable = (hex) => {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || "");
    if (!m) return hex;
    const [r, g, b] = m.slice(1).map((h) => parseInt(h, 16));
    const lin = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    if (0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) >= 0.3) return hex;
    const mix = (v) => Math.round(v + (255 - v) * 0.55).toString(16).padStart(2, "0");
    return `#${mix(r)}${mix(g)}${mix(b)}`;
  };
  // one line of (letter-spaced) text that must stay inside maxw: trimmed with … if it can't
  const lineW = (s, size, fsp = 0, k = 0.62) => String(s).length * (size * k + fsp);
  const trimTo = (s, size, fsp, maxw, k) => {
    let t = String(s);
    if (lineW(t, size, fsp, k) <= maxw) return t;
    while (t.length > 4 && lineW(`${t}…`, size, fsp, k) > maxw) t = t.slice(0, -1);
    return `${t.trim()}…`;
  };
  // an ASS drawing of a circle of diameter d
  const circle = (d) => {
    const r = d / 2;
    const c = r * 0.552;
    return `m ${r} 0 b ${r + c} 0 ${d} ${r - c} ${d} ${r} b ${d} ${r + c} ${r + c} ${d} ${r} ${d} b ${r - c} ${d} 0 ${r + c} 0 ${r} b 0 ${r - c} ${r - c} 0 ${r} 0`.replace(/\d+\.\d+/g, (n) => Number(n).toFixed(1));
  };

  // fonts and sizes
  const F = st.font;
  const HF = st.headFont;
  const capVariant = st.captions;
  // your caption size (% of the style's), font and text colour, when set
  const capScale = Number.isFinite(look.captionScale) && look.captionScale > 0 ? look.captionScale / 100 : 1;
  const capSize = Math.round(({ bold: px(92), clean: px(56), boxed: px(56), kinetic: px(96), minimal: px(42), editorial: px(60), doc: px(44) }[capVariant] || px(50)) * capScale);
  const capFont = look.captionFont || { bold: "Arial Black", kinetic: HF, editorial: "Georgia", doc: "Georgia" }[capVariant] || F;
  const capInk = /^#[0-9a-f]{6}$/i.test(look.captionColor || "") ? look.captionColor : "";
  // the caption background: the style's own, always a box, or none (outlined text instead)
  const capBgMode = ["box", "none"].includes(look.captionBg) ? look.captionBg : "style";
  const capBgColor = /^#[0-9a-f]{6}$/i.test(look.captionBgColor || "") ? look.captionBgColor : "#000000";
  const capBgCustom = capBgMode === "box" || /^#[0-9a-f]{6}$/i.test(look.captionBgColor || "") || Number.isFinite(look.captionBgOpacity);
  const capBgAlpha = Number.isFinite(look.captionBgOpacity)
    ? Math.round((1 - Math.max(0, Math.min(100, look.captionBgOpacity)) / 100) * 255).toString(16).padStart(2, "0").toUpperCase()
    : capVariant === "boxed" ? "30" : "50";
  // dark text on a light, mostly solid box
  const capText = capInk || (lightBg(capBgColor) && 100 - parseInt(capBgAlpha, 16) / 2.55 > 45 ? "#141414" : "#FFFFFF");
  const capStyle = (def) => (capBgMode === "box" ? "CapBox" : capBgMode === "none" ? (def === "CapBox" ? "CapLine" : def) : def);
  const capMax = { bold: 4, clean: 7, boxed: 6, kinetic: 3, minimal: 7, editorial: 5, doc: 8 }[capVariant] || 6;
  const dark = C.ink;
  const head = `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Title,Arial Black,${px(92)},&H00FFFFFF,&H00FFFFFF,&H00000000,&H96000000,0,0,0,0,100,100,0,0,1,${px(4)},${px(4)},5,${px(70)},${px(70)},0,1
Style: Text,Arial,${px(48)},&H00FFFFFF,&H00FFFFFF,&H00000000,&H96000000,-1,0,0,0,100,100,0,0,1,${px(3)},0,5,${px(80)},${px(80)},0,1
Style: Box,Arial,10,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
Style: Cap,${capFont},${capSize},${capInk ? col(capInk) : "&H00FFFFFF"},&H00FFFFFF,&H00000000,&H90000000,${capVariant === "bold" ? 0 : -1},${capVariant === "doc" ? -1 : 0},0,0,100,100,0,0,1,${capVariant === "bold" ? Math.round(capSize * 0.07) : capVariant === "kinetic" ? Math.round(capSize * 0.05) : 0},${capVariant === "minimal" || capVariant === "doc" ? Math.max(1, Math.round(capSize * 0.06)) : capVariant === "bold" ? Math.round(capSize * 0.06) : 0},5,${px(70)},${px(70)},0,1
Style: CapBox,${capFont},${capSize},${col(capText)},&H00FFFFFF,${col(capBgColor, capBgAlpha)},&H00000000,-1,0,0,0,100,100,0,0,3,${Math.round(capSize * 0.28)},0,5,${px(70)},${px(70)},0,1
Style: CapLine,${capFont},${capSize},${capInk ? col(capInk) : "&H00FFFFFF"},&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,${Math.max(2, Math.round(capSize * 0.07))},${Math.max(1, Math.round(capSize * 0.05))},5,${px(70)},${px(70)},0,1
Style: Head,${HF},${px(80)},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
Style: Body,${F},${px(40)},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
Style: BodyB,${F},${px(40)},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
Style: Shadowed,${F},${px(40)},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,0,${Math.max(1, px(3))},7,0,0,0,1
Style: Panel,${F},${px(40)},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,3,${px(14)},0,7,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  // Layout: what sits where at the bottom, so nothing overlaps.
  const tickerH = st.ticker ? px(62) : 0;
  const tickerY = H - tickerH - px(40);
  const headH = st.headline ? px(92) : 0;
  const headY = (st.ticker ? tickerY : H - px(60)) - headH - px(6);
  const lowerY = (st.headline ? headY : st.ticker ? tickerY : H - px(120)) - px(210);
  // where the captions sit: the style's place (above the name strap), or a set height on screen
  const capPos = Number(look.captionPos) || 0; // 0 = auto, else 10..90 (% from the top)
  const capY = capPos
    ? Math.round(H * Math.max(0.08, Math.min(0.92, capPos / 100)))
    : Math.min(lowerY - px(36) - Math.round(capSize * 0.9), Math.round(H * (capVariant === "bold" || capVariant === "kinetic" ? 0.64 : 0.66)));
  // v3: captions set to a height where the bottom strap would sit: the strap moves above them
  // (or below them, when they are in the top half)
  let strapY = lowerY;
  if (capPos && look.captions) {
    const capTop = capY - capSize * 1.1;
    const capBot = capY + capSize * 1.1;
    if (capBot > lowerY - px(40) && capTop < lowerY + px(170)) strapY = Math.round(capY > H / 2 ? capTop - px(230) : capBot + px(50));
  }
  const clips = items.filter((it) => it.kind === "clip");
  const span = clips.length ? [clips[0].t0, clips[clips.length - 1].t1] : null;

  // ---------- opener / closer ----------
  const title = meta.title || "";
  const sub = [meta.dateline, meta.event].filter(Boolean).join("  ·  ");
  // the dateline · event line, split onto two lines (each trimmed) when it won't fit across
  const subLines = (size, fsp, maxw, { upper = true, k = 0.68 } = {}) => {
    const f = (s) => (upper ? String(s).toUpperCase() : String(s));
    if (!sub) return [];
    if (lineW(f(sub), size, fsp, k) <= maxw) return [f(sub)];
    return [meta.dateline, meta.event].filter(Boolean).map((l) => trimTo(f(l), size, fsp, maxw, k));
  };
  function opener(it) {
    const { t0: a, t1: b } = it;
    const x = px(90);
    const wrap = (s, size, maxw) => {
      // simple greedy wrap by estimated width
      const words = String(s).split(/\s+/);
      const lines = [];
      let cur = "";
      for (const w of words) {
        const t = cur ? `${cur} ${w}` : w;
        if (cur && estW(t, size, 0.55) > maxw) {
          lines.push(cur);
          cur = w;
        } else cur = t;
      }
      if (cur) lines.push(cur);
      return lines;
    };
    const titleBlock = (size, y, color, { delay = 0.9, font = "Head", align = "left", upper = false } = {}) => {
      const lines = wrap(upper ? title.toUpperCase() : title, size, W - x * 2);
      lines.forEach((ln, k) => {
        const ly = y + k * Math.round(size * 1.12);
        const lx = align === "center" ? W / 2 : x;
        // slides up out of a clip mask, line by line
        add(4, a + delay + k * 0.08, b, font, `{\\an${align === "center" ? 8 : 7}\\fs${size}\\1c${col(color)}\\clip(0,${ly},${W},${ly + Math.round(size * 1.25)})\\move(${lx},${ly + size},${lx},${ly},0,380)\\fad(0,200)}${assText(ln)}`);
      });
      return y + lines.length * Math.round(size * 1.12);
    };
    if (st.opener === "wire") {
      // orange line draws across, logo wipes in above it, headline rises below, dateline last
      const ly = Math.round(H * 0.47);
      rect(3, a + 0.15, b, x, ly, W - x * 2, px(6), C.primary, { grow: 520, fade: [0, 200] });
      if (title) titleBlock(px(78), ly + px(40), "#FFFFFF", { delay: 0.95, align: "center" });
      // event and dateline stacked above the line, each kept to one line
      [meta.dateline, meta.event].filter(Boolean).forEach((ln, k) => {
        const size = px(30);
        let t = ln.toUpperCase();
        while (t.length > 4 && estW(t, size, 0.72) > W - x * 2) t = t.slice(0, -2);
        if (t !== ln.toUpperCase()) t = `${t.trim()}…`;
        add(4, a + 1.35 + k * 0.12, b, "BodyB", `{\\an8\\pos(${W / 2},${ly - px(62) - k * px(46)})\\fs${size}\\fsp${px(4)}\\1c${col(k ? "#FFFFFF" : readable(C.primary))}\\fad(250,200)}${assText(t)}`);
      });
    } else if (st.opener === "news" || st.opener === "breaking") {
      // coloured bars sweep across, then a headline panel
      const bars = [C.primary, C.secondary === "#FFFFFF" ? "#FFFFFF" : C.secondary, C.primary];
      bars.forEach((c, k) => rect(2, a + k * 0.07, a + 0.75 + k * 0.07, -W, Math.round(H * (0.3 + k * 0.13)), W * 1.1, px(110), c, { move: [-W * 1.2, Math.round(H * (0.3 + k * 0.13)), 420], fade: [0, 250] }));
      const py = Math.round(H * 0.56);
      if (st.opener === "breaking") {
        // BREAKING NEWS slams in, flashes
        rect(3, a + 0.45, b, 0, py - px(150), W, px(120), C.primary, { fade: [0, 200] });
        add(4, a + 0.45, b, "Head", `{\\an5\\pos(${W / 2},${py - px(90)})\\fs${px(86)}\\1c&HFFFFFF&\\fscx140\\fscy140\\t(0,180,\\fscx100\\fscy100)\\t(400,520,\\alpha&H80&)\\t(520,640,\\alpha&H00&)}${assText((st.label || "BREAKING NEWS").toUpperCase().includes("BREAKING") ? "BREAKING NEWS" : st.label)}`);
        add(5, a + 0.45, a + 0.6, "Box", `{\\an7\\pos(0,0)\\1c&HFFFFFF&\\1a&H40&\\bord0\\shad0\\p1}m 0 0 l ${W} 0 l ${W} ${H} l 0 ${H}{\\p0}`);
      } else if (st.label) {
        add(4, a + 0.6, b, "Panel", `{\\an8\\pos(${W / 2},${py - px(95)})\\fs${px(36)}\\3c${col(C.primary)}\\1c&HFFFFFF&\\fad(150,200)}${assText(st.label)}`);
      }
      if (title) {
        const lines = wrap(title, px(70), W - x * 2 - px(40));
        lines.forEach((ln, k) =>
          add(4, a + 0.75 + k * 0.08, b, "Panel", `{\\an8\\move(${W / 2 - px(40)},${py + k * px(100)},${W / 2},${py + k * px(100)},0,260)\\fs${px(64)}\\1c${col(dark)}\\3c&HFFFFFF&\\fad(120,200)}${assText(ln)}`)
        );
      }
      const sy = py + Math.max(1, wrap(title, px(70), W - x * 2 - px(40)).length) * px(100) + px(30);
      subLines(px(34), 0, W - x * 2, { upper: false, k: 0.56 }).forEach((ln, k) => add(4, a + 1.2 + k * 0.1, b, "Shadowed", `{\\an8\\pos(${W / 2},${sy + k * px(46)})\\fs${px(34)}\\q2\\fad(200,200)}${assText(ln)}`));
    } else if (st.opener === "corporate" || st.opener === "data") {
      // two lines draw out from the middle; data adds a grid; logo pops; title fades up
      if (st.opener === "data") {
        for (let k = 1; k < 9; k++) rect(1, a + k * 0.04, b, 0, Math.round((H * k) / 9), W, Math.max(1, px(2)), C.secondary, { alpha: "B0", grow: 600 });
        for (let k = 1; k < 5; k++) rect(1, a + k * 0.05, b, Math.round((W * k) / 5), 0, Math.max(1, px(2)), H, C.secondary, { alpha: "C0", fade: [400, 200] });
      }
      const ly = Math.round(H * 0.5);
      rect(3, a + 0.2, b, W / 2 - px(300), ly, px(600), px(4), C.primary, { grow: 500 });
      rect(3, a + 0.35, b, W / 2 - px(200), ly + px(16), px(400), px(4), C.secondary, { grow: 500 });
      if (title) titleBlock(px(70), ly + px(60), "#FFFFFF", { delay: 1.0, align: "center" });
      const sl = subLines(px(32), px(3), W - px(120));
      sl.forEach((ln, k) => add(4, a + 1.4 + k * 0.1, b, "Body", `{\\an8\\pos(${W / 2},${ly - px(80) - (sl.length - 1 - k) * px(44)})\\fs${px(32)}\\fsp${px(3)}\\q2\\1c${col(readable(C.secondary))}\\fad(300,200)}${assText(ln)}`));
    } else if (st.opener === "kinetic") {
      // the title's words slam in one by one, alternating colours
      const words = title.split(/\s+/).filter(Boolean).slice(0, 8);
      const per = Math.min(0.32, (b - a - 1.2) / Math.max(1, words.length));
      words.forEach((w, k) => {
        const y = Math.round(H * 0.3) + k * px(118);
        add(4, a + 0.2 + k * per, b, "Head", `{\\an5\\pos(${W / 2},${y})\\fs${px(110)}\\1c${col(k % 2 ? C.primary : "#FFFFFF")}\\fscx160\\fscy160\\t(0,140,\\fscx100\\fscy100)}${assText(w.toUpperCase())}`);
      });
    } else if (st.opener === "documentary") {
      if (title) add(4, a + 0.6, b, "Head", `{\\an5\\pos(${W / 2},${Math.round(H * 0.55)})\\fs${px(64)}\\fn${HF}\\b0\\1c${col(C.primary)}\\fad(900,400)}${assText(title)}`);
      subLines(px(30), px(6), W - px(120)).forEach((ln, k) => add(4, a + 1.4 + k * 0.1, b, "Body", `{\\an5\\pos(${W / 2},${Math.round(H * 0.62) + k * px(44)})\\fs${px(30)}\\fsp${px(6)}\\q2\\1c${col(readable(C.secondary))}\\fad(700,400)}${assText(ln)}`));
    } else if (st.opener === "minimal") {
      const tc = st.id === "editorial" ? C.text : "#FFFFFF";
      if (title) add(4, a + 0.8, b, "Head", `{\\an5\\pos(${W / 2},${Math.round(H * 0.56)})\\fs${px(62)}\\1c${col(tc)}\\fad(500,300)}${assText(title)}`);
      rect(3, a + 1.0, b, W / 2 - px(40), Math.round(H * 0.62), px(80), px(4), C.primary, { grow: 400 });
      subLines(px(30), px(4), W - px(120)).forEach((ln, k) => add(4, a + 1.2 + k * 0.1, b, "Body", `{\\an5\\pos(${W / 2},${Math.round(H * 0.66) + k * px(44)})\\fs${px(30)}\\fsp${px(4)}\\q2\\1c${col(st.id === "editorial" ? C.primary : readable(C.secondary))}\\fad(400,300)}${assText(ln)}`));
    }
  }
  function closer(it) {
    const { t0: a, t1: b } = it;
    const line = meta.endText || "";
    const sub2 = meta.endSub || "";
    const cy = Math.round(H * 0.58);
    if (st.closer === "wire" || st.closer === "lines") {
      rect(3, a + 0.2, b, W / 2 - px(260), cy, px(520), px(5), C.primary, { grow: 450 });
      if (st.closer === "lines") rect(3, a + 0.32, b, W / 2 - px(170), cy + px(14), px(340), px(5), C.secondary, { grow: 450 });
    }
    const own = /^#[0-9a-f]{6}$/i.test(look.closerBgColor || "") ? look.closerBgColor : "";
    const tc = own ? (lightBg(own) ? "#141414" : "#FFFFFF") : st.id === "editorial" ? C.text : "#FFFFFF";
    if (line) add(4, a + 0.9, b, "Head", `{\\an8\\fs${px(60)}\\1c${col(tc)}\\clip(0,${cy + px(40)},${W},${cy + px(130)})\\move(${W / 2},${cy + px(110)},${W / 2},${cy + px(44)},0,380)\\q2}${assText(trimTo(line, px(60), 0, W - px(80), 0.56))}`);
    if (sub2) add(4, a + 1.2, b, "Body", `{\\an8\\pos(${W / 2},${cy + px(130)})\\fs${px(34)}\\q2\\1c${col(own && lightBg(own) ? C.primary : st.id === "editorial" ? C.primary : readable(C.secondary === "#FFFFFF" ? C.primary : C.secondary))}\\fad(300,200)}${assText(trimTo(sub2, px(34), 0, W - px(100), 0.56))}`);
  }

  // ---------- lower thirds ----------
  // v3: the flag in the top-right corner on the user's Bold / Fresh / Insightful lines: the
  // kind's own text and colours (look.flags), sliding in from the right.
  // v4: a clip with its pauses taken out plays as pieces: its words are timed over the whole clip
  // (the subtitle times), then each moved to where it plays; a word in a removed pause goes to
  // the start of the next piece
  function tightWords(head) {
    const ps = head.tight.seg;
    const group = head.tight.items;
    const seen = new Set();
    const pc = group.flatMap((g) => g.cues || []).filter((c) => !seen.has(c) && seen.add(c)).sort((x, y) => x.start - y.start);
    const lines = ps.captionText ? ps.captionText.split("\n").map((l) => l.trim()) : null;
    let src;
    if (ps.sayTimed) src = ps.sayTimed.filter((w) => (w.start + w.end) / 2 >= ps.start && (w.start + w.end) / 2 <= ps.end); // v4: the clip's words, timed by the voice (this part's)
    else if (lines && lines.length === pc.length) src = pc.flatMap((c, k) => timeWords(lines[k], Math.max(ps.start, c.start), Math.min(ps.end, c.end)));
    else if (lines && pc.length) src = timeWords(lines.join(" "), Math.max(ps.start, pc[0].start), Math.min(ps.end, pc[pc.length - 1].end));
    else src = pc.flatMap((c) => timeWords(c.text, c.start, c.end)).filter((w) => (w.start + w.end) / 2 >= ps.start + 0.03 && (w.start + w.end) / 2 <= ps.end - 0.03); // v4: clips start and end on whole sentences: keep the first and last word
    const map = (t) => {
      for (const g of group) {
        if (t < g.seg.start) return g.t0;
        if (t <= g.seg.end) return g.t0 + Math.min(t - g.seg.start, g.t1 - g.t0);
      }
      return group[group.length - 1].t1;
    };
    return src.map((w) => {
      const a = map(w.start);
      return { ...w, start: a, end: Math.max(a + 0.06, map(w.end)) };
    });
  }
  function cornerCard(it) {
    const f = it.seg.flag && (look.flags || {})[it.seg.flag];
    if (!f || it.seg.cont) return;
    // v3: one flag over all the parts of a line
    let end = it.t1;
    for (let j = items.indexOf(it) + 1; j < items.length && items[j].kind === "clip" && items[j].seg.cont; j++) end = items[j].t1;
    const a = it.t0 + 0.2;
    const b = end - 0.1;
    if (b - a < 0.8) return;
    const label = String(f.text || it.seg.flag).toUpperCase();
    const fs = px(W > H ? 34 : 44);
    const w = Math.round(lineW(label, fs, px(4), 0.66)) + px(48);
    const h = px(W > H ? 60 : 76);
    // v3: top LEFT (the top right is for the Lines-first logo), sliding in from the left
    const left = px(40);
    const y = px(W > H ? 50 : 96);
    rect(7, a, b, left, y, w, h, f.color, { move: [-w, y, 0], fade: [150, 200] });
    rect(7, a, b, left + w - px(8), y, px(8), h, f.ink, { alpha: "60", move: [-px(8), y, 0], fade: [150, 200] });
    add(8, a + 0.08, b, "BodyB", `{\\an5\\pos(${left + w / 2 - px(4)},${y + h / 2})\\fs${fs}\\fsp${px(4)}\\1c${col(f.ink)}\\fad(200,200)}${assText(label)}`);
  }
  function lowerThird(a, b, speaker) {
    // v3: the strap in the user's Strap colour (the style's brand colour otherwise)
    const C = { ...st.colors, primary: /^#[0-9a-f]{6}$/i.test(look.accent || "") ? look.accent : st.colors.primary };
    const [name0, ...rest] = speaker.split(",");
    // v3: placement: bottom (the usual spot) or top (below the Lines-first flag), left or right
    const pos = look.strapPos || "bl";
    let x = px(70);
    // a height set by the user (% from the top) wins over the automatic spot
    const hp = Number(look.strapHeight) || 0;
    const y = hp ? Math.round((H * Math.max(5, Math.min(90, hp))) / 100) : pos[0] === "t" ? px(W > H ? 150 : 230) : strapY;
    // long names and roles must fit across the screen (9:16 is narrow): smaller text first, then
    // the role is cut at a comma ("Senior Advisor, Office of the UN…" keeps "Senior Advisor")
    const room = W - x * 2 - px(40);
    const fit = (txt, size, min) => Math.max(min, Math.min(size, Math.floor(room / Math.max(1, txt.length * 0.52))));
    const name = name0.trim();
    let role = rest.join(",").trim();
    const ns = fit(name, px(st.lower === "kinetic" ? 66 : 54), px(36));
    const minRs = px(24);
    // v3: the whole designation: a long one goes onto two lines (split at a comma, or a space,
    // near the middle) instead of being cut; only beyond two lines is it shortened
    let rs = fit(role, px(34), minRs);
    if (role.length * 0.52 * rs > room) {
      const mid = role.length / 2;
      const cuts = [...role.matchAll(/, | /g)].map((m) => ({ at: m.index, len: m[0].length, comma: m[0] === ", " }));
      const best = cuts.sort((a, b) => Math.abs(a.at - mid) - (a.comma ? 4 : 0) - (Math.abs(b.at - mid) - (b.comma ? 4 : 0)))[0];
      if (best) {
        let l1 = role.slice(0, best.at + (best.comma ? 1 : 0)).trim();
        let l2 = role.slice(best.at + best.len).trim();
        rs = fit(l1.length > l2.length ? l1 : l2, px(34), minRs);
        const most = Math.floor(room / (0.52 * rs)) - 1;
        if (l1.length > most) l1 = l1.slice(0, most).trim() + "…";
        if (l2.length > most) l2 = l2.slice(0, most).trim() + "…";
        role = `${l1}\n${l2}`;
      } else role = role.slice(0, Math.floor(room / (0.52 * rs)) - 1).trim() + "…";
    }
    if (pos[1] === "r") {
      const upper = ["red", "business", "terminal", "kinetic"].includes(st.lower);
      const wide = Math.max(estW(upper ? name.toUpperCase() : name, ns, upper ? 0.66 : 0.58), estW(st.lower === "terminal" || st.lower === "exec" ? role.toUpperCase() : role, rs, 0.58));
      x = Math.max(px(70), Math.round(W - px(90) - wide));
    }
    switch (st.lower) {
      case "wire": {
        // an orange line draws on, the name and role rise into place above a soft dark band
        rect(2, a, b, 0, y - px(36), W, px(200), "#000000", { alpha: "70", fade: [300, 300] });
        rect(3, a, b, x, y - px(18), px(110), px(6), C.primary, { grow: 300, fade: [0, 250] });
        add(4, a + 0.2, b, "BodyB", `{\\an7\\fs${ns}\\clip(0,${y},${W},${y + ns + px(10)})\\move(${x},${y + ns},${x},${y},0,320)\\fad(0,250)}${assText(name)}`);
        if (role) add(4, a + 0.35, b, "Body", `{\\an7\\fs${rs}\\1c&HDDDDDD&\\clip(0,${y + ns + px(12)},${W},${y + ns + px(20) + Math.round(rs * 1.2 * role.split("\n").length)})\\move(${x},${y + ns + px(50)},${x},${y + ns + px(14)},0,320)\\fad(0,250)}${assText(role)}`);
        break;
      }
      case "red": {
        const pad = px(16);
        const bar = px(14);
        const h = ns + pad * 2 + (role ? rs + px(30) : 0);
        rect(3, a, b, x - bar - pad - px(6), y - pad, bar, h, C.primary, { fade: [150, 250] });
        add(4, a, b, "Panel", `{\\an7\\move(${x - px(30)},${y},${x},${y},0,220)\\fs${ns}\\1c&H141414&\\3c&HFFFFFF&\\bord${pad}\\fad(150,250)}${assText(name.toUpperCase())}`);
        if (role) add(4, a + 0.12, b, "Panel", `{\\an7\\move(${x - px(30)},${y + ns + pad * 2},${x},${y + ns + pad * 2},0,220)\\fs${rs}\\3c&H202020&\\bord${px(13)}\\fad(150,250)}${assText(role)}`);
        break;
      }
      case "business": {
        add(4, a, b, "Panel", `{\\an7\\move(${-W},${y},${x},${y},0,300)\\fs${ns}\\1c${col(C.primary)}\\3c&HFFFFFF&\\bord${px(16)}}${assText(name.toUpperCase())}`);
        if (role) add(4, a + 0.1, b, "Panel", `{\\an7\\move(${-W},${y + ns + px(32)},${x},${y + ns + px(32)},0,320)\\fs${rs}\\1c&HFFFFFF&\\3c${col(C.primary)}\\bord${px(14)}}${assText(role)}`);
        rect(5, a + 0.25, b, x - px(16), y + ns + px(16), px(90), px(8), C.secondary, { grow: 250, fade: [0, 250] });
        break;
      }
      case "terminal": {
        rect(3, a, b, x - px(20), y - px(18), px(8), ns + rs + px(60), C.secondary, { fade: [100, 250] });
        add(4, a, b, "Panel", `{\\an7\\pos(${x},${y})\\fs${ns}\\1c&HFFFFFF&\\3c&H000000&\\bord${px(12)}\\fad(100,250)}${assText(name.toUpperCase())}`);
        if (role) add(4, a + 0.15, b, "Panel", `{\\an7\\pos(${x},${y + ns + px(26)})\\fs${rs}\\1c${col(C.primary)}\\3c&H000000&\\bord${px(10)}\\fad(100,250)}${assText(role.toUpperCase())}`);
        break;
      }
      case "corporate": {
        add(4, a, b, "Panel", `{\\an7\\move(${x - px(40)},${y},${x},${y},0,280)\\fs${ns}\\1c&HFFFFFF&\\3c${col(C.primary)}\\bord${px(16)}\\fad(200,250)}${assText(name)}`);
        if (role) add(4, a + 0.12, b, "Panel", `{\\an7\\move(${x - px(40)},${y + ns + px(32)},${x},${y + ns + px(32)},0,280)\\fs${rs}\\1c&HFFFFFF&\\3c${col(C.ink)}\\bord${px(13)}\\fad(200,250)}${assText(role)}`);
        rect(5, a + 0.3, b, x - px(16), y - px(24), px(60), px(6), C.secondary, { grow: 250, fade: [0, 250] });
        break;
      }
      case "exec":
      case "doc": {
        const serif = st.lower === "doc" || st.id === "executive";
        rect(3, a, b, x - px(24), y - px(6), px(3), ns + rs + px(30), C.primary, { fade: [400, 300] });
        add(4, a + 0.1, b, "Shadowed", `{\\an7\\pos(${x},${y})\\fs${ns}\\fn${serif ? "Georgia" : F}\\b0${st.lower === "doc" ? "\\i1" : ""}\\1c&HFFFFFF&\\fad(450,300)}${assText(name)}`);
        if (role) add(4, a + 0.3, b, "Shadowed", `{\\an7\\pos(${x},${y + ns + px(14)})\\fs${rs}\\b0\\1c${col(C.secondary === "#FFFFFF" ? "#DDDDDD" : readable(st.id === "editorial" ? C.primary : C.secondary))}\\fad(450,300)}${assText(st.lower === "doc" ? role : role.toUpperCase())}`);
        break;
      }
      case "kinetic": {
        add(4, a, b, "Head", `{\\an7\\pos(${x},${y})\\fs${ns}\\1c${col(C.primary)}\\fscx140\\fscy140\\t(0,160,\\fscx100\\fscy100)\\fad(0,250)}${assText(name.toUpperCase())}`);
        if (role) add(4, a + 0.15, b, "Shadowed", `{\\an7\\pos(${x},${y + ns + px(10)})\\fs${rs}\\fad(150,250)}${assText(role)}`);
        break;
      }
      default: {
        // minimal
        add(4, a, b, "Shadowed", `{\\an7\\pos(${x},${y})\\fs${px(46)}\\fad(400,300)}${assText(name)}`);
        rect(3, a + 0.2, b, x, y + px(58), px(60), px(3), C.primary, { grow: 300, fade: [0, 300] });
        if (role) add(4, a + 0.3, b, "Shadowed", `{\\an7\\pos(${x},${y + px(72)})\\fs${px(30)}\\b0\\1c&HDDDDDD&\\fad(400,300)}${assText(role)}`);
      }
    }
  }

  // ---------- captions ----------
  // The word being said can light up (look.wordHighlight: none | color | pop | bounce | box | karaoke).
  const hl = ["color", "pop", "bounce", "box", "karaoke"].includes(look.wordHighlight) ? look.wordHighlight : "";
  const hlCol = col(/^#[0-9a-f]{6}$/i.test(look.highlightColor || "") ? look.highlightColor : "#FFD400");
  // words already said take the caption colour; words still to come can have their own
  const saidCol = col(capInk || "#FFFFFF");
  const unsaidCol = /^#[0-9a-f]{6}$/i.test(look.unsaidColor || "") ? col(look.unsaidColor) : saidCol;
  const oneWord = look.captionWords === true;
  // one word's text with its timing tags; a = the line's start, next = when the next word starts
  const wordTags = (w, a, next, { appear = false, upper = false, box = false, lead = "" } = {}) => {
    const s0 = Math.max(0, Math.round((w.start - a) * 1000));
    const e0 = Math.max(s0 + 40, Math.round((next - a) * 1000));
    let tags = "";
    if (appear) tags += `\\alpha&HFF&\\t(${s0},${s0 + 1},\\alpha&H00&)`;
    if (hl) {
      const said = box ? col(capText) : saidCol;
      const before = look.unsaidColor ? unsaidCol : said;
      if (hl === "karaoke") {
        // the colour sweeps across the word as it is said, and stays
        tags += `\\2c${before}\\1c${hlCol}\\kf${Math.max(4, Math.round((e0 - s0) / 10))}`;
      } else if (hl === "box" && box) {
        // boxed captions: the word's own piece of the box turns the highlight colour while it is said
        const ink = col(lightBg(look.highlightColor || "#FFD400") ? "#141414" : "#FFFFFF");
        const base = col(capBgColor);
        tags += `\\3c${base}\\3a&H${capBgAlpha}&\\1c${before}\\t(${s0},${s0 + 1},\\3c${hlCol}\\3a&H00&\\1c${ink})\\t(${e0},${e0 + 1},\\3c${base}\\3a&H${capBgAlpha}&\\1c${said})`;
      } else if (hl === "box" && !box) {
        // a marker-pen block behind the word: a thick outline in the highlight colour, shown while it is said
        const ink = col(lightBg(look.highlightColor || "#FFD400") ? "#141414" : "#FFFFFF");
        tags += `\\bord${Math.max(3, Math.round(capSize * 0.16))}\\shad0\\3c${hlCol}\\3a&HFF&\\1c${before}\\t(${s0},${s0 + 1},\\3a&H00&\\1c${ink})\\t(${e0},${e0 + 1},\\3a&HFF&\\1c${said})`;
      } else {
        tags += `\\1c${before}\\t(${s0},${s0 + 1},\\1c${hlCol})\\t(${e0},${e0 + 1},\\1c${said})`;
        if (hl === "pop" && !box) tags += `\\fscx100\\fscy100\\t(${s0},${s0 + 90},\\fscx114\\fscy114)\\t(${e0},${e0 + 90},\\fscx100\\fscy100)`;
        if (hl === "bounce") tags += `\\fscx100\\fscy100\\t(${s0},${s0 + 80},\\fscx118\\fscy124)\\t(${s0 + 80},${s0 + 200},\\fscx100\\fscy100)`;
      }
    }
    const t = assText(upper ? w.text.toUpperCase() : w.text);
    return tags ? `{${tags}}${lead}${t}` : `${lead}${t}`;
  };
  function captionsFor(words, t1) {
    const lines = chunkWords(words, capMax);
    for (const [li, line] of lines.entries()) {
      const a = line[0].start;
      // never on screen together with the next line
      const b = Math.min(t1, line[line.length - 1].end + 0.05, lines[li + 1] ? lines[li + 1][0].start : Infinity);
      if (b - a < 0.15) continue;
      const plain = line.map((w) => w.text).join(" ");
      srt.push({ start: a, end: b, text: plain });
      const k = emphasis(line);
      const pos = `\\an5\\pos(${W / 2},${capY})`;
      if (oneWord) {
        // only the word being said, each on its own until the next one starts
        const sty = capStyle(capVariant === "clean" || capVariant === "boxed" || capVariant === "editorial" ? "CapBox" : "Cap");
        line.forEach((w, j) => {
          const e = j + 1 < line.length ? line[j + 1].start : b;
          if (e - w.start < 0.06) return;
          const ink = hl === "box" && sty === "CapBox" ? `\\3c${hlCol}\\3a&H00&\\1c${col(lightBg(look.highlightColor || "#FFD400") ? "#141414" : "#FFFFFF")}` : hl === "box" ? `\\bord${Math.max(3, Math.round(capSize * 0.16))}\\shad0\\3c${hlCol}\\1c${col(lightBg(look.highlightColor || "#FFD400") ? "#141414" : "#FFFFFF")}` : hl ? `\\1c${hlCol}` : "";
          const pop = hl === "bounce" ? "\\fscx80\\fscy80\\t(0,80,\\fscx115\\fscy122)\\t(80,200,\\fscx100\\fscy100)" : hl === "pop" || capVariant === "kinetic" ? "\\fscx80\\fscy80\\t(0,90,\\fscx100\\fscy100)" : "";
          add(1, w.start, e, sty, `{${pos}${ink}${pop}}${assText(capVariant === "kinetic" ? w.text.toUpperCase() : w.text)}`);
        });
        continue;
      }
      // the words, each lit up while it is said (the last one until the line goes)
      const timed = (opts) => line.map((w, j) => wordTags(w, a, j + 1 < line.length ? line[j + 1].start : b, { ...opts, lead: j ? " " : "" })).join("");
      if (capVariant === "bold") {
        const big = Math.round(capSize * 1.32);
        const txt = hl ? timed() : line.map((w, j) => (j === k ? `{\\fs${big}}${assText(w.text)}{\\fs${capSize}}` : assText(w.text))).join(" ");
        add(1, a, b, capStyle("Cap"), `{${pos}\\fscx92\\fscy92\\t(0,90,\\fscx100\\fscy100)}${txt}`);
      } else if (capVariant === "kinetic") {
        // each word pops on as it is said
        add(1, a, b, capStyle("Cap"), `{${pos}}${timed({ appear: true, upper: true })}`);
      } else if (capVariant === "clean" || capVariant === "boxed") {
        const sty = capStyle("CapBox");
        add(1, a, b, sty, `{${pos}\\fad(80,60)}${hl ? timed({ box: sty === "CapBox" }) : assText(plain)}`);
      } else if (capVariant === "editorial") {
        const sty = capStyle("CapBox");
        add(1, a, b, sty, `{${pos}${sty === "CapBox" && !capBgCustom ? "\\3c&H101416&\\3a&H40&" : ""}\\fad(80,60)}${hl ? timed({ box: sty === "CapBox" }) : assText(plain)}`);
      } else {
        const sty = capStyle("Cap");
        add(1, a, b, sty, `{${pos}\\fad(120,100)}${hl ? timed({ box: sty === "CapBox" }) : assText(plain)}`);
      }
    }
  }

  // ---------- number callouts ----------
  let lastStat = -10;
  function statPop(words, t1) {
    for (const w of words) {
      const m = /^\$?\d[\d,.]*(%|[kKmMbB]n?|x)?$/.exec(w.text.replace(/[.,;:!?)"']+$/, "").replace(/^["'(]/, ""));
      if (!m || w.start - lastStat < 4 || w.text.replace(/\D/g, "").length < 2) continue;
      const a = w.start;
      const b = Math.min(t1 - 0.05, a + 2.4);
      if (b - a < 1) continue;
      lastStat = a;
      const y = Math.round(H * 0.13);
      const num = w.text.replace(/[.,;:!?)"']+$/, "");
      const idx = words.indexOf(w);
      const label = words.slice(idx + 1, idx + 5).map((x) => x.text).join(" ").replace(/[.,;:!?]+$/, "");
      rect(5, a, b, px(70), y - px(20), W - px(140), px(250), C.ink, { alpha: "30", fade: [150, 250], move: [px(70) - px(40), y - px(20), 220] });
      rect(6, a + 0.1, b, px(110), y + px(170), px(260), px(8), C.primary, { grow: 400, fade: [0, 250] });
      add(7, a + 0.05, b, "Head", `{\\an7\\pos(${px(110)},${y})\\fs${px(140)}\\1c${col(C.primary)}\\fscx70\\fscy70\\t(0,200,\\fscx100\\fscy100)\\fad(0,250)}${assText(num)}`);
      if (label) add(7, a + 0.25, b, "Body", `{\\an7\\pos(${px(400)},${y + px(178)})\\fs${px(34)}\\fad(200,250)}${assText(label.toUpperCase())}`);
    }
  }

  // ---------- go through the timeline ----------
  let lastSpeaker = "";
  for (const it of items) {
    if (it.kind === "opener") {
      opener(it);
      continue;
    }
    if (it.kind === "closer") {
      closer(it);
      continue;
    }
    if (it.kind === "card") {
      cardText?.(it, add, srt);
      continue;
    }
    if (it.kind !== "clip") continue; // v3: the speakers card carries its own words
    const s = it.seg;
    let words;
    if (s.audio === "voice" && s.voiceText) words = timeWords(s.voiceText, it.t0 + 0.1, it.t0 + 0.1 + it.voiceDur);
    else if (it.tightOf) words = []; // v4: a later piece of a clip with its pauses out: the first piece has the words
    else if (it.tight) words = tightWords(it);
    else if (s.sayTimed) words = s.sayTimed.map((w) => ({ ...w, start: it.t0 + w.start - s.start, end: it.t0 + w.end - s.start })).filter((w) => w.start < it.t1 - 0.05 && w.end > it.t0); // v4: timed by the voice
    else {
      // captions edited in the clip editor: one line per transcript line keeps that line's
      // timing; a different number of lines is spread over the clip's speech
      const span = (c) => [Math.max(it.t0, it.t0 + c.start - s.start), Math.min(it.t1, it.t0 + c.end - s.start)];
      const lines = s.captionText ? s.captionText.split("\n").map((l) => l.trim()) : null;
      if (lines && lines.length === it.cues.length) words = it.cues.flatMap((c, k) => timeWords(lines[k], ...span(c)));
      else if (lines && it.cues.length) words = timeWords(lines.join(" "), span(it.cues[0])[0], span(it.cues[it.cues.length - 1])[1]);
      // each subtitle's words timed over its whole line, keeping only those said inside the
      // clip (a clip that starts or ends mid-line doesn't squeeze in the words cut off)
      else words = it.cues.flatMap((c) => timeWords(c.text, it.t0 + c.start - s.start, it.t0 + c.end - s.start)).filter((w) => (w.start + w.end) / 2 >= it.t0 + 0.03 && (w.start + w.end) / 2 <= it.t1 - 0.03);
    }
    const wordsEnd = it.tight ? it.tight.items[it.tight.items.length - 1].t1 : it.t1;
    if (look.captions && words.length) captionsFor(words, wordsEnd);
    if (st.statPop && words.length) statPop(words, wordsEnd);
    // v3: a name on every line and scene (or only when the speaker changes)
    if (look.strap && s.speaker && !s.cont && !s.ownCard && (look.strapWhen !== "change" || s.speaker !== lastSpeaker)) {
      const a = it.t0 + 0.4;
      // v3: over the following parts of the same scene too (they are one scene)
      let end = it.t1;
      for (let j = items.indexOf(it) + 1; j < items.length && items[j].kind === "clip" && items[j].seg.cont; j++) end = items[j].t1;
      const b = Math.min(end - 0.1, a + (st.id === "lower-third" ? Math.max(6, look.strapSeconds) : look.strapSeconds));
      if (b - a > 1) lowerThird(a, b, s.speaker);
    }
    if (s.speaker) lastSpeaker = s.speaker;
    cornerCard(it);
    if (st.letterbox) {
      rect(0, it.t0, it.t1, 0, 0, W, px(110), "#000000", { fade: null });
      rect(0, it.t0, it.t1, 0, H - px(110), W, px(110), "#000000", { fade: null });
    }
    if (look.framing === "split" || st.framing === "split") {
      // the divider between the two halves
      if (W > H) rect(2, it.t0, it.t1, Math.round((W * 0.6) / 2) * 2 - px(3), 0, px(6), H, C.primary, { fade: null });
      else rect(2, it.t0, it.t1, 0, Math.round((H * 0.42) / 2) * 2 - px(3), W, px(6), C.primary, { fade: null });
    }
  }

  // ---------- things that stay on during the clips ----------
  if (span) {
    const [a, b] = span;
    if (st.headline && meta.title) {
      // label box + headline bar, sliding in from the left
      const lab = st.label || "";
      const lw = lab ? Math.round(estW(lab, px(36), 0.62)) + px(40) : 0;
      rect(6, a + 0.3, b, 0, headY, W, headH, "#FFFFFF", { move: [-W, headY, 350], fade: [0, 200] });
      if (lab) {
        rect(7, a + 0.45, b, 0, headY, lw + px(30), headH, C.primary, { move: [-lw - px(30), headY, 300], fade: [0, 200] });
        add(8, a + 0.6, b, "BodyB", `{\\an4\\pos(${px(30)},${headY + headH / 2})\\fs${px(36)}\\fad(150,200)}${assText(lab)}`);
      }
      const hs = px(40);
      const maxChars = Math.floor((W - lw - px(90)) / (hs * 0.55));
      const hl = meta.title.length > maxChars ? `${meta.title.slice(0, maxChars - 1)}…` : meta.title;
      add(8, a + 0.7, b, "BodyB", `{\\an4\\pos(${lw + px(50)},${headY + headH / 2})\\fs${hs}\\q2\\1c&H141414&\\clip(${lw + px(30)},${headY},${W},${headY + headH})\\fad(250,200)}${assText(hl)}`);
    }
    if (st.ticker) {
      // the headline strap already shows the label; the ticker then says LATEST (or MORE if
      // the strap already says LATEST), so the same word is never stacked twice
      const strapLab = (st.label || "NEWS").toUpperCase();
      const lab = st.headline && meta.title ? (strapLab === "LATEST" ? "MORE" : "LATEST") : st.label || "LATEST";
      const lw = Math.round(estW(lab, px(30), 0.62)) + px(40);
      rect(6, a + 0.2, b, 0, tickerY, W, tickerH, C.ink, { alpha: "10", fade: [200, 200] });
      rect(7, a + 0.2, b, 0, tickerY, lw, tickerH, C.primary, { fade: [200, 200] });
      add(8, a + 0.2, b, "BodyB", `{\\an4\\pos(${px(20)},${tickerY + tickerH / 2})\\fs${px(30)}\\fad(200,200)}${assText(lab)}`);
      const items2 = (meta.ticker || [meta.title, meta.event, meta.dateline].filter(Boolean).join("  •  ")) || " ";
      const ts = px(32);
      const unit = `${items2}   •   `;
      const unitW = estW(unit, ts, 0.5);
      const speed = px(150); // px per second
      const need = (b - a) * speed + W;
      const reps = Math.max(1, Math.ceil(need / unitW) + 1);
      const long = unit.repeat(reps);
      const x0 = W;
      const x1 = W - (b - a) * speed;
      add(7, a + 0.2, b, "Body", `{\\an4\\move(${Math.round(x0)},${tickerY + tickerH / 2},${Math.round(x1)},${tickerY + tickerH / 2})\\fs${ts}\\q2\\clip(${lw},${tickerY},${W},${tickerY + tickerH})\\fad(300,200)}${assText(long)}`);
    }
    if (st.bug === "dateline" && (meta.dateline || meta.event)) {
      const y = px(90);
      rect(6, a + 0.3, b, px(60), y + px(6), px(20), px(20), C.primary, { fade: [300, 200] });
      add(6, a + 0.4, b, "Shadowed", `{\\an7\\pos(${px(96)},${y})\\fs${px(30)}\\fsp${px(3)}\\fad(400,200)}${assText((meta.dateline || meta.event).toUpperCase())}`);
    } else if (st.bug === "live") {
      const y = px(80);
      add(6, a + 0.3, b, "Panel", `{\\an7\\pos(${px(70)},${y})\\fs${px(32)}\\3c${col(C.primary)}\\bord${px(10)}\\fad(200,200)}\\h\\h\\h\\hLIVE`);
      // pulsing dot
      const pulses = Math.max(1, Math.floor((b - a) / 1.2));
      let ttag = "";
      for (let k = 0; k < Math.min(pulses, 40); k++) ttag += `\\t(${k * 1200},${k * 1200 + 600},\\alpha&HB0&)\\t(${k * 1200 + 600},${k * 1200 + 1200},\\alpha&H00&)`;
      add(7, a + 0.3, b, "Box", `{\\an7\\pos(${px(72)},${y + px(10)})\\1c&HFFFFFF&\\bord0\\shad0${ttag}\\p1}${circle(px(18))}{\\p0}`);
    }
  }

  // ---------- transitions at each cut ----------
  for (let k = 1; k < items.length; k++) {
    const t = items[k].t0;
    if (items[k].seg?.cont) continue; // v3: a cut inside one scene is a plain cut
    // a transition set for this one cut (Preview timeline), else the style's
    const tr = look.cutTransitions?.[items[k].seg?.id || items[k].key || items[k].kind] || st.transition;
    switch (tr) {
      case "line": {
        // a dark panel with an accent leading edge sweeps across
        const d = 0.36;
        rect(9, t - d / 2, t + d / 2, -W, 0, W, H, C.ink, { move: [-W, 0, d * 1000], fade: null });
        add(9, t - d / 2, t + d / 2, "Box", `{\\an7\\move(${-px(12)},0,${W},0,0,${d * 1000})\\1c${col(C.primary)}\\bord0\\shad0\\p1}m 0 0 l ${px(12)} 0 l ${px(12)} ${H} l 0 ${H}{\\p0}`);
        break;
      }
      case "lines":
      case "slide": {
        const cols = tr === "lines" ? [C.secondary === "#FFFFFF" ? "#DDDDDD" : C.secondary, C.primary, C.ink] : [C.primary];
        cols.forEach((c, j) => {
          const d = 0.42;
          const off = (cols.length - 1 - j) * 0.05;
          add(9, t - d / 2 - off, t + d / 2 - off, "Box", `{\\an7\\move(${-W * 1.15},0,${W * 1.15},0)\\1c${col(c)}\\bord0\\shad0\\p1}m ${px(120)} 0 l ${W + px(120)} 0 l ${W} ${H} l 0 ${H}{\\p0}`);
        });
        break;
      }
      case "flash":
        add(9, t - 0.08, t + 0.14, "Box", `{\\an7\\pos(0,0)\\1c&HFFFFFF&\\bord0\\shad0\\fad(80,140)\\p1}m 0 0 l ${W} 0 l ${W} ${H} l 0 ${H}{\\p0}`);
        break;
      case "dip":
        add(9, t - 0.22, t + 0.22, "Box", `{\\an7\\pos(0,0)\\1c&H000000&\\bord0\\shad0\\fad(220,220)\\p1}m 0 0 l ${W} 0 l ${W} ${H} l 0 ${H}{\\p0}`);
        break;
      default:
    }
  }
  return { ass: head + ev.join("\n") + "\n", srt };
}

// ffmpeg colour grade for the clips.
export function gradeFilter(st) {
  return (
    {
      news: "eq=contrast=1.06:saturation=1.08",
      cool: "colorbalance=bs=0.05:bm=0.03:rh=-0.02,eq=contrast=1.05",
      warm: "colorbalance=rs=0.05:rm=0.03:bs=-0.03,eq=contrast=1.04:saturation=1.1",
      doc: "eq=contrast=1.08:saturation=0.78:gamma=0.96,colorbalance=rs=0.03:bs=-0.02,vignette=PI/5",
    }[st.grade] || ""
  );
}

// Opener / closer background for ffmpeg: a lavfi source or the video itself.
export function bgFor(st, which, look = {}) {
  if (which === "closer" && /^#[0-9a-f]{6}$/i.test(look.closerBgColor || "")) return { type: "color", color: look.closerBgColor };
  const kind = which === "opener" ? st.opener : st.closer;
  const C = st.colors;
  if (kind === "news" || kind === "breaking") return { type: "video", dim: 0.45 };
  if (kind === "corporate" || kind === "lines" || kind === "data") return { type: "gradient", c0: C.ink, c1: kind === "data" ? C.ink : C.primary };
  if (kind === "documentary") return { type: "color", color: "#000000" };
  if (kind === "minimal") return { type: "color", color: st.id === "editorial" ? C.light : C.ink };
  if (kind === "kinetic") return { type: "color", color: C.ink };
  return { type: "gradient", c0: C.ink, c1: "#3A3A3A" }; // wire, logo
}
