// A GFTN program's own settings (new UI, Program › Settings): its logo and sponsor logos, its
// details (dates, times, venue…), its theme colours, and which style and speaker templates its
// videos use. Kept on this Mac in workspace/program-settings/<event id>/ (settings.json and the
// logo files), served at /program-files/<event id>/<file>.
import fs from "node:fs";
import path from "node:path";
import express from "express";

const safeId = (v) => String(v || "").replace(/[^\w-]/g, "").slice(0, 40);
const clean = (v, n = 200) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const text = (v, n = 2000) => String(v ?? "").replace(/\r/g, "").trim().slice(0, n);
const hex = (v, d) => (/^#[0-9a-f]{6}$/i.test(String(v || "")) ? String(v).toUpperCase() : d);
const date = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : "");
const time = (v) => (/^\d{2}:\d{2}$/.test(String(v || "")) ? String(v) : "");
const url = (v) => (/^https?:\/\/\S+$/i.test(clean(v, 400)) ? clean(v, 400) : "");
const file = (v) => (/^[\w-]+\.(png|jpe?g|webp|svg)$/i.test(String(v || "")) ? String(v) : "");
const audio = (v) => (/^[\w-]+\.(mp3|m4a|wav|ogg)$/i.test(String(v || "")) ? String(v) : "");
// the background sound: where the music comes from, and how loud it plays
export const MUSIC_MOODS = ["corporate", "upbeat", "calm", "news", "cinematic", "tech", "lofi", "inspire"];
const OLD_MOODS = ["corporate", "upbeat", "calm", "news"];
const pick = (v, list, d) => (list.includes(v) ? v : d);

export const STRAP_STYLES = ["auto", "minimal", "wire", "red", "business", "corporate", "terminal", "exec", "doc", "kinetic"];
const CUSTOM = /^custom-[a-z0-9]{4,24}$/;
const strapOk = (v) => STRAP_STYLES.includes(v) || CUSTOM.test(String(v || ""));
const ASPECTS = ["9:16", "16:9", "4:5", "1:1"];
const TIERS = ["Host", "Title", "Platinum", "Gold", "Silver", "Partner", "Media", "Supporter"];

// GFTN's own colours until changed
const DEFAULT_THEME = { primary: "#191970", secondary: "#231F20", accent: "#D0EF1B", highlight: "#11D7F7", background: "#050822", text: "#FFFFFF" };

// The style template's parts as set for this program (starts as the template's own; any can change).
const num = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : d);
function tidyLook(c = {}) {
  c = c || {};
  return {
    opener: pick(c.opener, ["wire", "news", "breaking", "corporate", "kinetic", "documentary", "minimal", "data", "none"], "corporate"),
    openerSeconds: num(c.openerSeconds, 2, 8, 3.4),
    logoAnim: pick(c.logoAnim, ["wipe", "pop", "slide", "rise", "fade"], "wipe"),
    captions: pick(c.captions, ["clean", "bold", "boxed", "kinetic", "minimal", "editorial", "doc"], "clean"),
    capPos: pick(c.capPos, ["bottom", "middle", "top"], "bottom"),
    capAlign: pick(c.capAlign, ["left", "center", "right"], "center"),
    capY: num(c.capY, 3, 90, c.capPos === "top" ? 82 : c.capPos === "middle" ? 45 : 8), // % of the frame from the bottom
    capWidth: num(c.capWidth, 40, 100, 84), // % of the frame width
    capSize: pick(c.capSize, ["s", "m", "l"], "m"),
    capCase: pick(c.capCase, ["normal", "upper"], "normal"),
    capWords: num(c.capWords, 2, 10, 6),
    capBox: pick(c.capBox, ["none", "box", "bar"], "none"),
    capHighlight: c.capHighlight !== false,
    capColor: pick(c.capColor, ["accent", "highlight", "primary", "custom"], "accent"),
    capColorHex: hex(c.capColorHex, "#D0EF1B"),
    transition: pick(c.transition, ["cut", "line", "lines", "slide", "flash", "dip"], "line"),
    headline: !!c.headline,
    headlineLabel: clean(c.headlineLabel, 24),
    ticker: !!c.ticker,
    closer: pick(c.closer, ["wire", "logo", "lines", "documentary", "minimal", "none"], "logo"),
    closerSeconds: num(c.closerSeconds, 2, 8, 3),
    closerSite: c.closerSite !== false,
    closerHashtag: c.closerHashtag !== false,
    musicVolume: num(c.musicVolume, 0, 100, 35),
    grade: pick(c.grade, ["none", "news", "cool", "warm", "doc"], "none"),
  };
}

export function tidySettings(s = {}) {
  const i = s.info || {};
  const t = s.theme || {};
  const st = s.style || {};
  const sp = s.speaker || {};
  // before the Background sound section, the music was a mood in style.music and a volume in its config
  const so = s.sound || { source: st.music === "none" ? "none" : st.music && st.music !== "auto" ? "mood" : "template", mood: st.music, volume: st.config?.musicVolume };
  const sound = {
    source: pick(so.source, ["template", "mood", "library", "file", "none"], "template"),
    mood: pick(so.mood, MUSIC_MOODS, "corporate"),
    track: clean(so.track, 120).replace(/[\\/]/g, ""), // a file in the music library
    file: audio(so.file), // your own, kept next to the settings
    volume: num(so.volume, 0, 100, 35), // % under speech
    beatSync: so.beatSync !== false, // cuts land on the music's beat
  };
  if (sound.source === "library" && !sound.track) sound.source = "template";
  if (sound.source === "file" && !sound.file) sound.source = "template";
  return {
    info: {
      name: clean(i.name, 160),
      tagline: clean(i.tagline, 200),
      description: text(i.description, 2000),
      startDate: date(i.startDate),
      endDate: date(i.endDate),
      startTime: time(i.startTime),
      endTime: time(i.endTime),
      timezone: clean(i.timezone, 60),
      venue: clean(i.venue, 160),
      city: clean(i.city, 80),
      country: clean(i.country, 80),
      website: url(i.website),
      hashtag: clean(i.hashtag, 60).replace(/^([^#])/, "#$1"),
    },
    logos: { program: file(s.logos?.program), programDark: file(s.logos?.programDark) },
    sponsors: (Array.isArray(s.sponsors) ? s.sponsors : []).slice(0, 40).map((x) => ({
      name: clean(x?.name, 100),
      tier: pick(x?.tier, TIERS, "Partner"),
      logo: file(x?.logo),
      website: url(x?.website),
    })).filter((x) => x.name || x.logo),
    theme: {
      primary: hex(t.primary, DEFAULT_THEME.primary),
      secondary: hex(t.secondary, DEFAULT_THEME.secondary),
      accent: hex(t.accent, DEFAULT_THEME.accent),
      highlight: hex(t.highlight, DEFAULT_THEME.highlight),
      background: hex(t.background, DEFAULT_THEME.background),
      text: hex(t.text, DEFAULT_THEME.text),
      font: pick(t.font, ["Montserrat", "Open Sans", "Inter", "Playfair Display", "IBM Plex Sans"], "Montserrat"),
      mood: clean(t.mood, 200),
    },
    style: {
      template: clean(st.template, 60) || "corporate-event",
      colors: pick(st.colors, ["theme", "style"], "theme"), // the program's theme colours, or the template's own
      aspects: [...new Set((Array.isArray(st.aspects) ? st.aspects : []).filter((a) => ASPECTS.includes(a)))].slice(0, 4),
      captions: st.captions !== false,
      music: pick(st.music, ["auto", ...OLD_MOODS, "none"], "auto"), // before the sound section: read once into it
      opener: st.opener !== false,
      closer: st.closer !== false,
      sponsorsOnCloser: st.sponsorsOnCloser !== false,
      config: tidyLook(st.config),
    },
    sound,
    speaker: {
      strapStyle: strapOk(sp.strapStyle) ? sp.strapStyle : "auto",
      strapPos: pick(sp.strapPos, ["bl", "bc", "br", "tl", "tc", "tr"], "bl"),
      strapY: num(sp.strapY, 3, 90, 26), // % of the frame from the bottom (from the top for tl/tc/tr)
      show: pick(sp.show, ["name-title-org", "name-org", "name-title", "name"], "name-title-org"),
      photos: sp.photos !== false,
      card: sp.card !== false,
      cardLayout: pick(sp.cardLayout, ["grid", "list", "spotlight"], "grid"),
      cardTitle: clean(sp.cardTitle, 40),
      cardPhoto: pick(sp.cardPhoto, ["circle", "square", "none"], "circle"),
      cardShow: pick(sp.cardShow, ["name-title-org", "name-org", "name-title", "name"], "name-title-org"),
      cardAlign: pick(sp.cardAlign, ["left", "center"], "center"),
      cardBg: pick(sp.cardBg, ["background", "primary", "secondary", "blur"], "background"),
      cardSeconds: num(sp.cardSeconds, 2, 8, 3.5),
      when: pick(sp.when, ["change", "every"], "change"),
    },
  };
}

// ---------- custom templates (one library, for every program) ----------
const OPENERS = ["wire", "news", "breaking", "corporate", "kinetic", "documentary", "minimal", "data", "none"];
const CAPTIONS = ["clean", "bold", "boxed", "kinetic", "minimal", "editorial", "doc"];
const TRANSITIONS = ["cut", "line", "lines", "slide", "flash", "dip"];
const CLOSERS = ["wire", "logo", "lines", "documentary", "minimal", "none"];
const LOGO_ANIMS = ["wipe", "pop", "slide", "rise", "fade"];
const FONTS = ["Montserrat", "Open Sans", "Inter", "Playfair Display", "IBM Plex Sans"];
const newId = () => `custom-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function tidyStyleTemplate(x = {}) {
  const c = x.colors || {};
  return {
    ...tidyLook(x), // caption, opener and closer options too
    id: CUSTOM.test(String(x.id || "")) ? x.id : newId(),
    name: clean(x.name, 60) || "My style",
    base: clean(x.base, 60), // the built-in style it started from
    opener: pick(x.opener, OPENERS, "corporate"),
    captions: pick(x.captions, CAPTIONS, "clean"),
    transition: pick(x.transition, TRANSITIONS, "line"),
    closer: pick(x.closer, CLOSERS, "logo"),
    logoAnim: pick(x.logoAnim, LOGO_ANIMS, "wipe"),
    music: pick(x.music, ["corporate", "upbeat", "calm", "news", "none"], "corporate"),
    headline: !!x.headline,
    ticker: !!x.ticker,
    grade: pick(x.grade, ["none", "news", "cool", "warm", "doc"], "none"),
    font: pick(x.font, FONTS, "Montserrat"),
    colors: { primary: hex(c.primary, "#191970"), secondary: hex(c.secondary, "#007FFF"), accent: hex(c.accent, "#D0EF1B"), text: hex(c.text, "#FFFFFF"), panel: hex(c.panel, "#050822") },
  };
}

export function tidySpeakerTemplate(x = {}) {
  return {
    id: CUSTOM.test(String(x.id || "")) ? x.id : newId(),
    name: clean(x.name, 60) || "My name strap",
    layout: pick(x.layout, ["bar", "split", "pill", "glass", "plain", "tag"], "bar"),
    fill: pick(x.fill, ["primary", "secondary", "accent", "highlight", "glass", "custom"], "primary"),
    fillHex: hex(x.fillHex, "#191970"),
    text: pick(x.text, ["auto", "light", "dark"], "auto"),
    corner: pick(x.corner, ["square", "round", "pill"], "round"),
    photo: pick(x.photo, ["circle", "square", "none"], "circle"),
    letters: pick(x.letters, ["normal", "upper"], "normal"),
    size: pick(x.size, ["s", "m", "l"], "m"),
    animation: pick(x.animation, ["slide", "fade", "pop", "wipe"], "slide"),
  };
}

// ---------- a project's own settings: only what it changes from its program's ----------
const plain = (x) => x && typeof x === "object" && !Array.isArray(x);
// what `val` changes from `base` (objects key by key; lists and values as a whole)
export function changesFrom(base, val) {
  if (plain(base) && plain(val)) {
    const out = {};
    for (const k of Object.keys(val)) {
      const d = changesFrom(base[k], val[k]);
      if (d !== undefined) out[k] = d;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return JSON.stringify(base) === JSON.stringify(val) ? undefined : val;
}
export function withChanges(base, over) {
  if (!plain(base) || !plain(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = withChanges(base[k], v);
  return out;
}
const SETTING_PARTS = ["info", "logos", "sponsors", "theme", "style", "speaker", "sound"];
const partsOnly = (x) => Object.fromEntries(SETTING_PARTS.map((k) => [k, x[k]]));

export function mountProgramSettings(app, { root, chapterRoute }) {
  fs.mkdirSync(root, { recursive: true });
  const dirOf = (eid) => {
    const id = safeId(eid);
    if (!id) throw Object.assign(new Error("Which program?"), { status: 400 });
    return path.join(root, id);
  };
  const load = (eid) => {
    const f = path.join(dirOf(eid), "settings.json");
    const saved = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : {};
    return { ...tidySettings(saved), updatedAt: saved.updatedAt || null, base: `/program-files/${safeId(eid)}/` };
  };

  // logos only: an SVG opened on its own can't run scripts
  // the template library lives outside any program folder (and outside /program-files)
  const libFile = path.join(path.dirname(root), "program-templates.json");
  const lib = () => {
    const d = fs.existsSync(libFile) ? JSON.parse(fs.readFileSync(libFile, "utf8")) : {};
    return { styles: (d.styles || []).map(tidyStyleTemplate), speakers: (d.speakers || []).map(tidySpeakerTemplate) };
  };
  app.get("/api/gftn/templates", chapterRoute(() => lib()));
  app.put("/api/gftn/templates", chapterRoute((req) => {
    const b = req.body || {};
    const uniq = (a) => [...new Map(a.map((x) => [x.id, x])).values()];
    const out = { styles: uniq((b.styles || []).slice(0, 100).map(tidyStyleTemplate)), speakers: uniq((b.speakers || []).slice(0, 100).map(tidySpeakerTemplate)), updatedAt: new Date().toISOString() };
    const tmp = `${libFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2));
    fs.renameSync(tmp, libFile);
    return lib();
  }));

  app.use("/program-files", express.static(root, { index: false, setHeaders: (res) => res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox") }));
  app.get("/api/gftn/events/:eid/settings", chapterRoute((req) => load(req.params.eid)));
  app.put("/api/gftn/events/:eid/settings", chapterRoute((req) => {
    const dir = dirOf(req.params.eid);
    fs.mkdirSync(dir, { recursive: true });
    const out = { ...tidySettings(req.body || {}), updatedAt: new Date().toISOString() };
    const tmp = path.join(dir, `settings.${process.pid}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2));
    fs.renameSync(tmp, path.join(dir, "settings.json"));
    return load(req.params.eid);
  }));
  // a project's settings: its program's, with what this project changes. Saving keeps only the
  // changes, so later changes to the program still reach every part the project left alone.
  const projFile = (eid, pid) => {
    const p = safeId(pid);
    if (!p || p !== String(pid)) throw Object.assign(new Error("Which project?"), { status: 400 });
    return path.join(dirOf(eid), "projects", `${p}.json`);
  };
  const loadProject = (eid, pid) => {
    const program = load(eid);
    const f = projFile(eid, pid);
    const own = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : {};
    const changes = changesFrom(partsOnly(program), partsOnly(tidySettings(withChanges(partsOnly(program), own.changes || {})))) || {};
    return { ...tidySettings(withChanges(partsOnly(program), changes)), changes, program: partsOnly(program), programUpdatedAt: program.updatedAt, updatedAt: own.updatedAt || null, base: program.base };
  };
  app.get("/api/gftn/events/:eid/projects/:pid/settings", chapterRoute((req) => loadProject(req.params.eid, req.params.pid)));
  app.put("/api/gftn/events/:eid/projects/:pid/settings", chapterRoute((req) => {
    const f = projFile(req.params.eid, req.params.pid);
    const program = partsOnly(load(req.params.eid));
    const changes = changesFrom(program, partsOnly(tidySettings(req.body || {}))) || {};
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ changes, updatedAt: new Date().toISOString() }, null, 2));
    fs.renameSync(tmp, f);
    return loadProject(req.params.eid, req.params.pid);
  }));

  // { name, data: "data:image/png;base64,…" } → { file } (a logo, or a music track, kept next to the settings)
  const AUDIO = { mpeg: "mp3", mp3: "mp3", mp4: "m4a", "x-m4a": "m4a", m4a: "m4a", wav: "wav", "x-wav": "wav", wave: "wav", ogg: "ogg" };
  app.post("/api/gftn/events/:eid/settings/asset", chapterRoute((req) => {
    const data = String(req.body?.data || "");
    const snd = /^data:audio\/([\w.+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(data);
    const m = snd ? (AUDIO[snd[1]] ? [null, AUDIO[snd[1]], snd[2]] : null) : /^data:image\/(png|jpe?g|webp|svg\+xml);base64,([A-Za-z0-9+/=]+)$/.exec(data);
    if (!m) throw Object.assign(new Error(snd ? "Pick an MP3, M4A, WAV or OGG file." : "Pick a PNG, JPG, WebP or SVG image."), { status: 400 });
    const buf = Buffer.from(m[2], "base64");
    if (buf.length > (snd ? 14 : 8) * 1024 * 1024) throw Object.assign(new Error(snd ? "That music file is over 14 MB." : "That image is over 8 MB."), { status: 400 });
    const ext = m[1] === "svg+xml" ? "svg" : m[1] === "jpeg" ? "jpg" : m[1];
    const stem = clean(req.body?.name, 40).replace(/\.[a-z0-9]+$/i, "").replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || (snd ? "music" : "logo");
    const dir = dirOf(req.params.eid);
    fs.mkdirSync(dir, { recursive: true });
    const name = `${stem}-${Date.now().toString(36)}.${ext}`;
    fs.writeFileSync(path.join(dir, name), buf);
    return { file: name };
  }));
}
