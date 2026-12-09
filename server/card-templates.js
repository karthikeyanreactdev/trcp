// Shorts v2 card designs: layers (text, pictures, shapes) over a background, edited like a
// canvas in the app. Built-in covers for the start and end of a Short, plus the user's own
// designs saved as templates (workspace/shorts-templates/) for future projects.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

// The canvas card editor is switched off: cards use the simple form (Dark / Editorial) and
// render the old way. Designs already made are kept in each card's "layers", so setting this
// (and CANVAS_CARDS in client/src/ShortsStudio.jsx) back to true brings them back.
export const CANVAS_CARDS = false;

const uid = () => crypto.randomBytes(4).toString("hex");
const HEX = /^#[0-9a-f]{6}$/i;
const num = (v, lo, hi, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d;
};
const color = (v, d = null) => (HEX.test(String(v || "")) ? String(v) : d);
export const FONT_NAMES = ["serif", "sans", "body", "black", "condensed"];

// Clean up one layer from the editor (never trust what comes in).
export function tidyLayer(L = {}) {
  const type = ["text", "image", "shape"].includes(L.type) ? L.type : "text";
  const base = {
    id: String(L.id || uid()).replace(/[^\w-]/g, "").slice(0, 20) || uid(),
    type,
    role: ["title", "text", "kicker", "photo", "logo"].includes(L.role) ? L.role : "",
    name: String(L.name || "").slice(0, 40),
    x: num(L.x, -1, 2, 0.1),
    y: num(L.y, -1, 2, 0.1),
    w: num(L.w, 0.01, 2, 0.8),
    h: num(L.h, 0.005, 2, 0.1),
    opacity: num(L.opacity, 0, 1, 1),
    hidden: !!L.hidden,
    locked: !!L.locked,
  };
  if (type === "text") {
    return {
      ...base,
      text: String(L.text ?? "").slice(0, 400),
      font: FONT_NAMES.includes(L.font) ? L.font : "sans",
      size: num(L.size, 0.01, 0.4, 0.06),
      color: color(L.color, "#ffffff"),
      align: ["left", "center", "right"].includes(L.align) ? L.align : "left",
      lh: num(L.lh, 0.8, 2.5, 1.12),
      letter: num(L.letter, 0, 0.5, 0),
      upper: !!L.upper,
      shadow: !!L.shadow,
      box: color(L.box),
      hl: color(L.hl),
      hlText: color(L.hlText),
    };
  }
  if (type === "image") {
    return {
      ...base,
      src: String(L.src || "").replace(/\.\.+/g, "").slice(0, 200),
      fit: L.fit === "cover" ? "cover" : "contain",
      shape: ["rect", "round", "circle"].includes(L.shape) ? L.shape : "rect",
      sticker: !!L.sticker,
      border: color(L.border),
      borderW: num(L.borderW, 0, 0.05, 0),
    };
  }
  return { ...base, shape: ["rect", "round", "circle"].includes(L.shape) ? L.shape : "rect", fill: color(L.fill, "#ffffff") };
}

// ---------- built-in covers ----------

const T = (o) => ({ type: "text", font: "sans", size: 0.05, color: "#ffffff", align: "left", lh: 1.12, x: 0.1, w: 0.8, h: 0.06, ...o });
const S = (o) => ({ type: "shape", shape: "rect", fill: "#ffffff", ...o });
const I = (o) => ({ type: "image", fit: "contain", shape: "rect", src: "", ...o });
// a circle in a 9:16 card: height fraction that makes it round
const round = (w) => +(w * (9 / 16)).toFixed(4);

const PAPER = "#F3EEE3";
const INK = "#161412";

export const BUILTIN = [
  {
    id: "bold-centre",
    name: "Bold centre",
    kind: "start",
    card: {
      seconds: 3,
      bg: { type: "frame", dim: 0.35, blur: true },
      layers: [
        S({ name: "Accent", x: 0.43, y: 0.375, w: 0.14, h: 0.006, fill: "#F5C518" }),
        T({ role: "title", font: "black", size: 0.085, align: "center", x: 0.07, y: 0.395, w: 0.86, shadow: true, text: "Your big headline", hl: null, hlText: "#F5C518" }),
        T({ role: "text", font: "sans", size: 0.04, align: "center", x: 0.1, y: 0.58, w: 0.8, shadow: true, text: "Speaker · Event" }),
      ],
    },
  },
  {
    id: "editorial",
    name: "Editorial",
    kind: "start",
    card: {
      seconds: 3.5,
      bg: { type: "color", color: PAPER },
      layers: [
        S({ name: "Dot", shape: "circle", x: 0.1, y: 0.079, w: 0.016, h: round(0.016), fill: "#C8102E" }),
        T({ role: "kicker", size: 0.028, color: INK, letter: 0.08, upper: true, x: 0.135, y: 0.073, w: 0.8, text: "Your brand" }),
        T({ name: "Tag", font: "condensed", size: 0.042, box: INK, upper: true, x: 0.128, y: 0.115, w: 0.6, text: "Series name" }),
        T({ name: "Count", font: "condensed", size: 0.042, box: "#C8102E", upper: true, x: 0.385, y: 0.115, w: 0.2, text: "1/5" }),
        T({ role: "title", font: "serif", size: 0.105, color: INK, lh: 1.08, hl: "#F5C518", hlText: "#C8102E", x: 0.1, y: 0.19, w: 0.82, text: "Your headline with a *highlight*?" }),
        T({ role: "text", font: "body", size: 0.036, color: "#46423C", x: 0.1, y: 0.47, w: 0.8, text: "One line of context" }),
        S({ name: "Sun", shape: "circle", x: 0.12, y: 0.6, w: 0.64, h: round(0.64), fill: "#F5C518" }),
        I({ role: "photo", name: "Photo (cut-out PNG)", x: 0.22, y: 0.55, w: 0.66, h: 0.45, sticker: true }),
      ],
    },
  },
  {
    id: "news",
    name: "News headline",
    kind: "start",
    card: {
      seconds: 3,
      bg: { type: "frame", dim: 0.12, blur: false },
      layers: [
        T({ name: "Tag", font: "condensed", size: 0.045, box: "#BB1919", upper: true, x: 0.09, y: 0.645, w: 0.6, text: "Breaking" }),
        T({ role: "title", font: "sans", size: 0.06, color: "#141414", box: "#FFFFFF", lh: 1.3, x: 0.09, y: 0.7, w: 0.82, text: "Your headline goes here" }),
        T({ role: "text", font: "sans", size: 0.034, box: "#202020", x: 0.09, y: 0.86, w: 0.82, text: "Speaker, role · Event" }),
      ],
    },
  },
  {
    id: "quote",
    name: "Quote",
    kind: "start",
    card: {
      seconds: 4,
      bg: { type: "color", color: "#101418" },
      layers: [
        T({ name: "Quote mark", font: "serif", size: 0.32, color: "#F5C518", x: 0.07, y: 0.12, w: 0.4, text: "“" }),
        T({ role: "title", font: "serif", size: 0.075, lh: 1.2, hlText: "#F5C518", x: 0.1, y: 0.3, w: 0.8, text: "A short quote from the talk, with one *key phrase*." }),
        T({ role: "text", font: "sans", size: 0.036, color: "#B8BEC6", x: 0.1, y: 0.64, w: 0.8, text: "— Speaker name, role" }),
      ],
    },
  },
  {
    id: "logo-title",
    name: "Logo + title",
    kind: "start",
    card: {
      seconds: 3,
      bg: { type: "color", color: "#0E1A2B" },
      layers: [
        I({ role: "logo", name: "Logo", x: 0.28, y: 0.16, w: 0.44, h: 0.12 }),
        T({ role: "title", font: "black", size: 0.08, align: "center", x: 0.07, y: 0.42, w: 0.86, text: "Your big headline" }),
        T({ role: "text", font: "sans", size: 0.038, color: "#9FB3C8", align: "center", x: 0.1, y: 0.6, w: 0.8, text: "Event · Date" }),
      ],
    },
  },
  {
    id: "follow",
    name: "Follow",
    kind: "end",
    card: {
      seconds: 2.5,
      bg: { type: "frame", dim: 0.45, blur: true },
      layers: [
        T({ role: "title", font: "black", size: 0.085, align: "center", x: 0.07, y: 0.36, w: 0.86, shadow: true, text: "Follow for more" }),
        T({ role: "text", font: "sans", size: 0.04, align: "center", x: 0.1, y: 0.52, w: 0.8, shadow: true, text: "New clips every week" }),
        S({ name: "Button", shape: "round", x: 0.3, y: 0.61, w: 0.4, h: 0.052, fill: "#FF2D55" }),
        T({ name: "Button text", font: "sans", size: 0.045, align: "center", upper: true, x: 0.3, y: 0.6215, w: 0.4, text: "Follow" }),
      ],
    },
  },
  {
    id: "editorial-end",
    name: "Editorial question",
    kind: "end",
    card: {
      seconds: 3,
      bg: { type: "color", color: PAPER },
      layers: [
        S({ name: "Dot", shape: "circle", x: 0.1, y: 0.079, w: 0.016, h: round(0.016), fill: "#C8102E" }),
        T({ role: "kicker", size: 0.028, color: INK, letter: 0.08, upper: true, x: 0.135, y: 0.073, w: 0.8, text: "Your brand" }),
        T({ role: "title", font: "serif", size: 0.1, color: INK, lh: 1.08, hl: "#F5C518", hlText: "#C8102E", x: 0.1, y: 0.3, w: 0.82, text: "Which one did *you* know?" }),
        T({ role: "text", font: "serif", size: 0.045, color: "#C8102E", x: 0.1, y: 0.55, w: 0.8, text: "Comment your answer below" }),
      ],
    },
  },
  {
    id: "logo-outro",
    name: "Logo outro",
    kind: "end",
    card: {
      seconds: 2.5,
      bg: { type: "color", color: "#000000" },
      layers: [
        T({ role: "title", font: "sans", size: 0.05, align: "center", x: 0.1, y: 0.3, w: 0.8, text: "Thanks for watching" }),
        I({ role: "logo", name: "Logo", x: 0.25, y: 0.38, w: 0.5, h: 0.14 }),
        T({ role: "text", font: "sans", size: 0.038, color: "#BBBBBB", align: "center", x: 0.1, y: 0.58, w: 0.8, text: "yourwebsite.com" }),
      ],
    },
  },
];

// ---------- the user's own templates ----------
// workspace/shorts-templates/templates.json + files/ (pictures the designs use).
export function createTemplateStore(root) {
  const files = path.join(root, "files");
  const index = path.join(root, "templates.json");
  fs.mkdirSync(files, { recursive: true });
  const read = () => {
    try {
      return JSON.parse(fs.readFileSync(index, "utf8"));
    } catch {
      return [];
    }
  };
  const write = (list) => {
    fs.writeFileSync(`${index}.tmp`, JSON.stringify(list, null, 2));
    fs.renameSync(`${index}.tmp`, index);
  };
  // Every picture a card uses: the background and image layers.
  const pics = (card) => [card.bg?.type === "image" ? card.bg.image : null, ...(card.layers || []).filter((l) => l.type === "image").map((l) => l.src)].filter(Boolean);
  const remap = (card, fn) => ({
    ...card,
    bg: card.bg?.image ? { ...card.bg, image: fn(card.bg.image) } : card.bg,
    layers: (card.layers || []).map((l) => (l.type === "image" && l.src ? { ...l, src: fn(l.src) } : l)),
  });

  return {
    root,
    files,
    list: () => [...BUILTIN.map((t) => ({ ...t, builtin: true })), ...read()],
    // Save a card from a project as a template: its pictures are copied in with it.
    save(projectDir, { name, kind, card }) {
      const id = `my-${uid()}`;
      const clean = remap(card, (src) => {
        if (src.startsWith("tpl/")) return src;
        const from = path.join(projectDir, src);
        if (!fs.existsSync(from) || !from.startsWith(projectDir)) return "";
        const to = `${id}-${path.basename(src)}`;
        fs.copyFileSync(from, path.join(files, to));
        return `tpl/${to}`;
      });
      const t = { id, name: String(name || "My design").slice(0, 50), kind: kind === "end" ? "end" : "start", card: { seconds: clean.seconds, voiceText: "", bg: clean.bg, layers: clean.layers }, createdAt: new Date().toISOString() };
      write([...read(), t]);
      return t;
    },
    remove(id) {
      const list = read();
      const t = list.find((x) => x.id === id);
      if (!t) return;
      for (const src of pics(t.card)) if (src.startsWith("tpl/")) fs.rmSync(path.join(files, path.basename(src)), { force: true });
      write(list.filter((x) => x.id !== id));
    },
    rename(id, name) {
      write(read().map((x) => (x.id === id ? { ...x, name: String(name || x.name).slice(0, 50) } : x)));
    },
    // Copy a template's pictures into a project so the project keeps working on its own.
    async copyIntoProject(card, projectDir) {
      fs.mkdirSync(path.join(projectDir, "assets"), { recursive: true });
      return remap(card, (src) => {
        if (!src.startsWith("tpl/")) return src;
        const from = path.join(files, path.basename(src));
        if (!fs.existsSync(from)) return "";
        const to = `assets/${path.basename(src)}`;
        if (!fs.existsSync(path.join(projectDir, to))) fs.copyFileSync(from, path.join(projectDir, to));
        return to;
      });
    },
  };
}
