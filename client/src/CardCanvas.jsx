import { ask, askText } from "./dialog.jsx";
import { useEffect, useMemo, useRef, useState } from "react";
import Icon from "./Icon.jsx";

// Canvas editor for Shorts v2 start/end cards: a background plus layers of text, pictures and
// shapes you can drag, resize and style. Drawn with the same rules as scripts/layers.py (the
// renderer), so the editor shows what the video will show. Keep the two in step.

const W0 = 1080;
const H0 = 1920;
const FONTS = [
  ["serif", "Serif (Georgia Bold)"],
  ["sans", "Sans bold (Arial Bold)"],
  ["body", "Sans regular (Arial)"],
  ["black", "Heavy (Arial Black)"],
  ["condensed", "Condensed (DIN)"],
];
const cssFont = (name, px) =>
  ({
    serif: `bold ${px}px Georgia`,
    sans: `bold ${px}px Arial`,
    body: `${px}px Arial`,
    black: `${px}px "Arial Black"`,
    condensed: `bold ${px}px "DIN Condensed"`,
  })[name] || `bold ${px}px Arial`;
const newId = () => Math.random().toString(16).slice(2, 10);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// ---------- drawing (mirrors scripts/layers.py) ----------

const images = new Map(); // url → HTMLImageElement
function getImage(url, onLoad) {
  if (!url) return null;
  let img = images.get(url);
  if (!img) {
    img = new Image();
    img.onload = () => img._cbs?.forEach((f) => f());
    img.src = url;
    img._cbs = new Set();
    images.set(url, img);
  }
  if (onLoad) img._cbs.add(onLoad);
  return img.complete && img.naturalWidth ? img : null;
}

function parse(text, upper) {
  if (upper) text = text.toUpperCase();
  const paras = [];
  let hot = false;
  for (const para of text.split("\n")) {
    const words = [];
    for (const raw of para.split(" ")) {
      if (raw === "") continue;
      const parts = [];
      let cur = "";
      for (const ch of raw) {
        if (ch === "*") {
          if (cur) parts.push([cur, hot]);
          cur = "";
          hot = !hot;
        } else cur += ch;
      }
      if (cur) parts.push([cur, hot]);
      if (parts.length) words.push(parts);
    }
    paras.push(words);
  }
  return paras;
}

// Lays out (and, with paint, draws) a text layer. Returns its box in card pixels.
function textLayer(ctx, L, W, H, paint) {
  const s = (L.size ?? 0.06) * W;
  const px = Math.max(4, Math.round(s));
  const lh = L.lh ?? 1.12;
  const letter = (L.letter || 0) * s;
  const maxw = (L.w ?? 0.8) * W;
  const x0 = (L.x ?? 0.1) * W;
  const y0 = (L.y ?? 0.1) * H;
  ctx.font = cssFont(L.font, px);
  const meas = (t) => (t ? ctx.measureText(t).width + letter * [...t].length : 0);
  const space = meas(" ");
  const wordw = (wd) => wd.reduce((a, [p]) => a + meas(p), 0);
  const lines = [];
  for (const para of parse(String(L.text ?? ""), L.upper)) {
    let cur = [];
    let cw = 0;
    for (const wd of para) {
      const ww = wordw(wd);
      if (cur.length && cw + space + ww > maxw) {
        lines.push(cur);
        cur = [wd];
        cw = ww;
      } else {
        cw = cw + (cur.length ? space : 0) + ww;
        cur.push(wd);
      }
    }
    lines.push(cur);
  }
  const placed = lines.map((line, k) => {
    const top = y0 + k * s * lh;
    const lw = line.reduce((a, wd) => a + wordw(wd), 0) + space * Math.max(0, line.length - 1);
    const lx = x0 + (L.align === "right" ? maxw - lw : L.align === "center" ? (maxw - lw) / 2 : 0);
    return { line, top, lw, lx };
  });
  if (paint) {
    // boxes and highlights under the text
    for (const { line, top, lw, lx } of placed) {
      if (L.box && line.length) {
        ctx.fillStyle = L.box;
        ctx.fillRect(lx - 0.3 * s, top - 0.1 * s, lw + 0.6 * s, 1.2 * s);
      }
      let cx = lx;
      line.forEach((wd, j) => {
        wd.forEach(([part, hot], pi) => {
          const pw = meas(part);
          if (hot && L.hl) {
            const joined = pi === wd.length - 1 && j + 1 < line.length && line[j + 1][0][1];
            ctx.fillStyle = L.hl;
            ctx.fillRect(cx - 0.05 * s, top + 0.45 * s, pw + 0.1 * s + (joined ? space : 0), 0.53 * s);
          }
          cx += pw;
        });
        cx += space;
      });
    }
    ctx.save();
    if (L.shadow) {
      ctx.shadowColor = "rgba(0,0,0,0.55)";
      ctx.shadowBlur = s * 0.12;
      ctx.shadowOffsetY = s * 0.04;
    }
    ctx.textBaseline = "alphabetic";
    for (const { line, top, lx } of placed) {
      let cx = lx;
      for (const wd of line) {
        for (const [part, hot] of wd) {
          ctx.fillStyle = hot ? L.hlText || L.color || "#fff" : L.color || "#fff";
          if (letter) {
            let p = cx;
            for (const ch of part) {
              ctx.fillText(ch, p, top + 0.8 * s);
              p += ctx.measureText(ch).width + letter;
            }
          } else ctx.fillText(part, cx, top + 0.8 * s);
          cx += meas(part);
        }
        cx += space;
      }
    }
    ctx.restore();
  }
  const n = Math.max(1, placed.length);
  return { x: x0, y: y0, w: maxw, h: (n - 1) * s * lh + 1.05 * s };
}

function shapePath(ctx, kind, x, y, w, h, r) {
  ctx.beginPath();
  if (kind === "circle") ctx.ellipse(x + w / 2, y + h / 2, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2);
  else if (kind === "round") ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
}

function imageLayer(ctx, L, W, H, assetUrl, redraw, placeholders) {
  const bx = L.x * W;
  const by = L.y * H;
  const bw = L.w * W;
  const bh = L.h * H;
  const img = L.src ? getImage(assetUrl(L.src), redraw) : null;
  if (!img) {
    if (placeholders) {
      ctx.save();
      ctx.strokeStyle = "rgba(128,128,128,0.9)";
      ctx.setLineDash([W * 0.012, W * 0.01]);
      ctx.lineWidth = W * 0.004;
      ctx.strokeRect(bx, by, bw, bh);
      ctx.fillStyle = "rgba(128,128,128,0.18)";
      ctx.fillRect(bx, by, bw, bh);
      ctx.fillStyle = "rgba(128,128,128,1)";
      ctx.font = cssFont("sans", Math.round(W * 0.04));
      ctx.textAlign = "center";
      ctx.fillText(L.role === "logo" ? "Logo" : "Picture", bx + bw / 2, by + bh / 2 + W * 0.014);
      ctx.restore();
    }
    return;
  }
  let dw;
  let dh;
  let dx;
  let dy;
  let sx = 0;
  let sy = 0;
  let sw = img.naturalWidth;
  let sh = img.naturalHeight;
  if (L.fit === "cover") {
    const k = Math.max(bw / sw, bh / sh);
    const cw = bw / k;
    const ch = bh / k;
    sx = (sw - cw) / 2;
    sy = (sh - ch) / 2;
    sw = cw;
    sh = ch;
    [dw, dh, dx, dy] = [bw, bh, bx, by];
  } else {
    const k = Math.min(bw / sw, bh / sh);
    dw = sw * k;
    dh = sh * k;
    dx = bx + (bw - dw) / 2;
    dy = by + (bh - dh) / 2;
  }
  const radius = Math.min(dw, dh) * 0.08;
  if (L.sticker) {
    const r = Math.max(2, W * 0.008);
    const off = document.createElement("canvas");
    off.width = Math.ceil(dw);
    off.height = Math.ceil(dh);
    const o = off.getContext("2d");
    o.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);
    o.globalCompositeOperation = "source-in";
    o.fillStyle = "#fff";
    o.fillRect(0, 0, dw, dh);
    for (let a = 0; a < 16; a++) ctx.drawImage(off, dx + Math.cos((a / 16) * Math.PI * 2) * r, dy + Math.sin((a / 16) * Math.PI * 2) * r);
  }
  const bwid = (L.borderW || 0) * W;
  if (L.border && bwid > 0) {
    ctx.fillStyle = L.border;
    shapePath(ctx, L.shape, dx - bwid, dy - bwid, dw + 2 * bwid, dh + 2 * bwid, radius + bwid);
    ctx.fill();
  }
  ctx.save();
  if (L.shape && L.shape !== "rect") {
    shapePath(ctx, L.shape, dx, dy, dw, dh, radius);
    ctx.clip();
  }
  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
  ctx.restore();
}

// Draws a whole card. Returns each layer's box (card pixels) for selecting and dragging.
export function drawCard(ctx, card, { W, H, frameUrl, assetUrl, redraw, placeholders = true }) {
  const bg = card.bg || {};
  ctx.save();
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = bg.type === "color" ? bg.color || "#111" : "#111";
  ctx.fillRect(0, 0, W, H);
  const src = bg.type === "image" ? (bg.image ? assetUrl(bg.image) : "") : bg.type === "frame" ? frameUrl(bg.at || 0) : "";
  const img = src ? getImage(src, redraw) : null;
  if (img) {
    const k = Math.max(W / img.naturalWidth, H / img.naturalHeight);
    const w = img.naturalWidth * k;
    const h = img.naturalHeight * k;
    if (bg.type === "frame" && bg.blur !== false) ctx.filter = `blur(${(0.017 * W).toFixed(1)}px)`;
    ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
    ctx.filter = "none";
  }
  if (bg.type !== "color" && (bg.dim ?? 0.22) > 0) {
    ctx.fillStyle = `rgba(0,0,0,${bg.dim ?? 0.22})`;
    ctx.fillRect(0, 0, W, H);
  }
  const boxes = {};
  for (const L of card.layers || []) {
    if (L.hidden) continue;
    ctx.save();
    ctx.globalAlpha = L.opacity ?? 1;
    if (L.type === "text") boxes[L.id] = textLayer(ctx, L, W, H, true);
    else {
      if (L.type === "image") imageLayer(ctx, L, W, H, assetUrl, redraw, placeholders);
      else {
        ctx.fillStyle = L.fill || "#fff";
        shapePath(ctx, L.shape, L.x * W, L.y * H, L.w * W, L.h * H, Math.min(L.w * W, L.h * H) * 0.25);
        ctx.fill();
      }
      boxes[L.id] = { x: L.x * W, y: L.y * H, w: L.w * W, h: L.h * H };
    }
    ctx.restore();
  }
  ctx.restore();
  return boxes;
}

// A small, static drawing of a card (template gallery).
export function CardThumb({ card, frameUrl, assetUrl, width = 96 }) {
  const ref = useRef(null);
  const [tick, setTick] = useState(0);
  const H = Math.round((width * 16) / 9);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = width * dpr;
    c.height = H * dpr;
    const ctx = c.getContext("2d");
    ctx.setTransform(dpr * (width / W0), 0, 0, dpr * (width / W0), 0, 0);
    drawCard(ctx, card, { W: W0, H: H0, frameUrl, assetUrl, redraw: () => setTick((t) => t + 1), placeholders: true });
  }, [card, tick, width]);
  return <canvas ref={ref} style={{ width, height: H }} className="cthumb" />;
}

// ---------- templates ----------

// A card from a template, keeping what the user already wrote (title, text, brand line) and
// the moment of the video it shows.
export function cardFromTemplate(tpl, prev = {}) {
  const old = Object.fromEntries((prev.layers || []).filter((l) => l.type === "text" && l.role).map((l) => [l.role, l.text]));
  if (!prev.layers?.length) {
    if (prev.title) old.title = prev.title;
    if (prev.text) old.text = prev.text;
    if (prev.kicker) old.kicker = prev.kicker;
  }
  const oldPics = Object.fromEntries((prev.layers || []).filter((l) => l.type === "image" && l.role && l.src).map((l) => [l.role, l.src]));
  if (!prev.layers?.length && prev.logo?.image) oldPics.logo = prev.logo.image;
  if (!prev.layers?.length && prev.photo) oldPics.photo = prev.photo;
  const t = tpl.card;
  return {
    id: prev.id || newId(),
    template: tpl.id,
    seconds: prev.seconds || t.seconds || 3,
    voiceText: prev.voiceText || "",
    // keep the card's video moment whatever design it moves to
    bg: { ...t.bg, at: prev.bg?.at || t.bg?.at || 0 },
    layers: t.layers.map((l) => ({
      ...l,
      id: newId(),
      ...(l.type === "text" && l.role && old[l.role] ? { text: old[l.role] } : {}),
      ...(l.type === "image" && l.role && oldPics[l.role] ? { src: oldPics[l.role] } : {}),
    })),
  };
}

export function TemplateGallery({ templates, kind, frameUrl, assetUrl, onPick, onDelete, onRename, onClose, at = 0 }) {
  const mine = templates.filter((t) => !t.builtin);
  const groups = [
    [kind === "end" ? "For the end" : "For the start", templates.filter((t) => t.builtin && t.kind === kind)],
    ["My templates", mine],
    [kind === "end" ? "Start designs" : "End designs", templates.filter((t) => t.builtin && t.kind !== kind)],
  ];
  return (
    <div className="tgallery">
      <div className="shhead">
        <b>Pick a design</b>
        {onClose && <button className="ghost sm" onClick={onClose}>Cancel</button>}
      </div>
      {groups.map(([label, list]) =>
        list.length || label === "My templates" ? (
          <div key={label} className="tgroup">
            <small className="muted">{label}</small>
            {list.length === 0 ? (
              <p className="hint">Designs you save with “Save as template” appear here, ready for future projects.</p>
            ) : (
              <div className="tgrid">
                {list.map((t) => (
                  <div key={t.id} className="titem">
                    <button className="tpick" onClick={() => onPick(t)} title={`Use “${t.name}”`}>
                      <CardThumb card={t.card.bg?.type === "frame" ? { ...t.card, bg: { ...t.card.bg, at: t.card.bg.at || at } } : t.card} frameUrl={frameUrl} assetUrl={assetUrl} />
                      <span>{t.name}</span>
                    </button>
                    {!t.builtin && (
                      <span className="tactions">
                        <button className="ghost xs" onClick={() => { askText("Template name", { value: t.name }).then((n) => n && onRename(t, n)); }}>Rename</button>
                        <button className="ghost xs" onClick={() => ask(`Delete the template “${t.name}”?`, { ok: "Delete", danger: true }).then((yes) => yes && onDelete(t))}>Delete</button>
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null
      )}
    </div>
  );
}

// ---------- the editor ----------

const ColorPick = ({ value, onChange, none, label }) => (
  <span className="cpick">
    {none && (
      <label className="check tight">
        <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked ? none : null)} /> {label}
      </label>
    )}
    {(!none || value) && <input type="color" value={value || "#000000"} onChange={(e) => onChange(e.target.value)} />}
  </span>
);

const Slider = ({ label, value, min, max, step, onChange, fmt = (v) => v }) => (
  <label className="cslider">
    <span>{label} <b>{fmt(value)}</b></span>
    <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
  </label>
);

export function CardEditor({ card, set, frameUrl, assetUrl, upload, now, TimeBox, width = 280 }) {
  const H = Math.round((width * 16) / 9);
  const k = width / W0; // screen px per card px
  const canvasRef = useRef(null);
  const stageRef = useRef(null);
  const textRef = useRef(null);
  const [sel, setSel] = useState(null);
  const [drag, setDrag] = useState(null); // {id, x, y, w, h} while dragging
  const [boxes, setBoxes] = useState({});
  const [guides, setGuides] = useState({ v: false, h: false });
  const [tick, setTick] = useState(0);

  // the card as shown: with the layer being dragged at its live position
  const shown = useMemo(
    () => (drag ? { ...card, layers: card.layers.map((l) => (l.id === drag.id ? { ...l, ...drag } : l)) } : card),
    [card, drag]
  );
  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = width * dpr;
    c.height = H * dpr;
    const ctx = c.getContext("2d");
    ctx.setTransform(dpr * k, 0, 0, dpr * k, 0, 0);
    setBoxes(drawCard(ctx, shown, { W: W0, H: H0, frameUrl, assetUrl, redraw: () => setTick((t) => t + 1) }));
  }, [shown, tick, width]);
  useEffect(() => {
    // fonts the canvas uses: make sure they're ready, then draw again
    Promise.all(["serif", "sans", "body", "black", "condensed"].map((f) => document.fonts.load(cssFont(f, 40)))).then(() => setTick((t) => t + 1)).catch(() => {});
  }, []);

  const layers = card.layers || [];
  const selected = layers.find((l) => l.id === sel) || null;
  const setLayers = (next) => set({ layers: next });
  const upd = (id, patch) => setLayers(layers.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  const setBg = (patch) => set({ bg: { ...card.bg, ...patch } });

  function startDrag(e, L, mode) {
    if (L.locked) return setSel(L.id);
    e.preventDefault();
    e.stopPropagation();
    setSel(L.id);
    stageRef.current?.focus();
    const b = boxes[L.id];
    const start = { px: e.clientX, py: e.clientY, x: L.x, y: L.y, w: L.w, h: L.h, bh: b ? b.h / H0 : L.h };
    const move = (ev) => {
      const dx = (ev.clientX - start.px) / width;
      const dy = (ev.clientY - start.py) / H;
      if (mode === "move") {
        let x = start.x + dx;
        let y = start.y + dy;
        // snap the middle to the centre lines
        const v = Math.abs(x + start.w / 2 - 0.5) < 0.012;
        const h = Math.abs(y + start.bh / 2 - 0.5) < 0.008;
        if (v) x = 0.5 - start.w / 2;
        if (h) y = 0.5 - start.bh / 2;
        setGuides({ v, h });
        setDrag({ id: L.id, x: +x.toFixed(4), y: +y.toFixed(4) });
      } else {
        const w = clamp(start.w + dx, 0.03, 1.5);
        const patch = { id: L.id, w: +w.toFixed(4) };
        if (L.type !== "text") {
          // keep circles round; Shift-free: pictures and shapes scale with their shape
          patch.h = +(L.shape === "circle" ? (w * W0) / H0 : clamp(start.h + dy, 0.005, 1.5)).toFixed(4);
        }
        setDrag(patch);
      }
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setGuides({ v: false, h: false });
      setDrag((d) => {
        if (d) {
          const { id, ...patch } = d;
          upd(id, patch);
        }
        return null;
      });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  function onKey(e) {
    if (!selected || /input|textarea|select/i.test(e.target.tagName)) return;
    const step = e.shiftKey ? 0.02 : 0.004;
    const nudge = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (nudge) {
      e.preventDefault();
      upd(selected.id, { x: +(selected.x + nudge[0]).toFixed(4), y: +(selected.y + nudge[1]).toFixed(4) });
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      remove(selected.id);
    } else if ((e.metaKey || e.ctrlKey) && e.key === "d") {
      e.preventDefault();
      duplicate(selected);
    } else if (e.key === "Escape") setSel(null);
  }

  const add = (L) => {
    const l = { id: newId(), opacity: 1, ...L };
    setLayers([...layers, l]);
    setSel(l.id);
  };
  const remove = (id) => {
    setLayers(layers.filter((l) => l.id !== id));
    setSel(null);
  };
  const duplicate = (L) => add({ ...L, id: newId(), role: "", x: L.x + 0.03, y: L.y + 0.02 });
  const reorder = (id, d) => {
    const i = layers.findIndex((l) => l.id === id);
    const j = i + d;
    if (j < 0 || j >= layers.length) return;
    const next = [...layers];
    [next[i], next[j]] = [next[j], next[i]];
    setLayers(next);
  };
  async function pickImage(file, apply) {
    const a = await upload(file);
    if (a) apply(a);
  }
  const center = (L) => upd(L.id, { x: +(0.5 - L.w / 2).toFixed(4) });

  return (
    <div className="ceditor">
      <div className="cstagewrap">
        <div
          className="cstage"
          ref={stageRef}
          tabIndex={0}
          onKeyDown={onKey}
          style={{ width, height: H }}
          onPointerDown={(e) => e.target === e.currentTarget && setSel(null)}
        >
          <canvas ref={canvasRef} style={{ width, height: H }} />
          {guides.v && <div className="cguide v" />}
          {guides.h && <div className="cguide h" />}
          {[...layers].reverse().map((L) => {
            const b = boxes[L.id];
            if (!b || L.hidden) return null;
            return (
              <div
                key={L.id}
                className={`chit${sel === L.id ? " on" : ""}${L.locked ? " locked" : ""}`}
                style={{ left: b.x * k, top: b.y * k, width: Math.max(8, b.w * k), height: Math.max(8, b.h * k) }}
                onPointerDown={(e) => startDrag(e, L, "move")}
                onDoubleClick={() => setTimeout(() => textRef.current?.focus(), 0)}
                title={L.name || L.role || L.type}
              >
                {sel === L.id && !L.locked && <span className="chandle" onPointerDown={(e) => startDrag(e, L, "resize")} title="Drag to resize" />}
              </div>
            );
          })}
        </div>
        <p className="hint ctip">Drag to move, corner to resize. Arrow keys nudge, Delete removes, ⌘D duplicates.</p>
      </div>

      <div className="cpanel">
        <div className="cadd">
          <button className="ghost xs" onClick={() => add({ type: "text", text: "New text", font: "sans", size: 0.06, color: "#ffffff", align: "center", lh: 1.12, x: 0.1, y: 0.45, w: 0.8, h: 0.06, shadow: true })}>
            <Icon name="new" /> Text
          </button>
          <label className="btn ghost xs">
            <Icon name="image" /> Picture
            <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) pickImage(f, (src) => add({ type: "image", src, fit: "contain", shape: "rect", x: 0.25, y: 0.3, w: 0.5, h: 0.2 })); }} />
          </label>
          <button className="ghost xs" onClick={() => add({ type: "shape", shape: "rect", fill: "#F5C518", x: 0.1, y: 0.5, w: 0.8, h: 0.01 })}>▬ Bar</button>
          <button className="ghost xs" onClick={() => add({ type: "shape", shape: "circle", fill: "#F5C518", x: 0.25, y: 0.4, w: 0.5, h: (0.5 * W0) / H0 })}>● Circle</button>
          <button className="ghost xs" onClick={() => add({ type: "shape", shape: "round", fill: "#FF2D55", x: 0.3, y: 0.6, w: 0.4, h: 0.052 })}>▢ Button</button>
        </div>

        <div className="clayers">
          {[...layers].reverse().map((L) => (
            <div key={L.id} className={`clayer${sel === L.id ? " on" : ""}`} onClick={() => setSel(L.id)}>
              <span className="cname">
                {L.type === "text" ? "T" : L.type === "image" ? "▣" : "■"} {L.name || (L.type === "text" ? String(L.text).replace(/\*/g, "").slice(0, 26) || "Text" : L.role || L.type)}
                {L.role && <small> · {L.role}</small>}
              </span>
              <span className="ctools">
                <button className="iconbtn xs" title={L.hidden ? "Show" : "Hide"} onClick={(e) => { e.stopPropagation(); upd(L.id, { hidden: !L.hidden }); }}>{L.hidden ? "◌" : "◉"}</button>
                <button className="iconbtn xs" title={L.locked ? "Unlock" : "Lock in place"} onClick={(e) => { e.stopPropagation(); upd(L.id, { locked: !L.locked }); }}>{L.locked ? "🔒" : "🔓"}</button>
                <button className="iconbtn xs" title="Bring forward" onClick={(e) => { e.stopPropagation(); reorder(L.id, 1); }}><Icon name="up" /></button>
                <button className="iconbtn xs" title="Send back" onClick={(e) => { e.stopPropagation(); reorder(L.id, -1); }}><Icon name="down" /></button>
              </span>
            </div>
          ))}
        </div>

        {selected ? (
          <div className="cprops">
            {selected.type === "text" && (
              <>
                <textarea
                  ref={textRef}
                  rows={2}
                  value={selected.text}
                  onChange={(e) => upd(selected.id, { text: e.target.value })}
                  placeholder="Text. *Stars* around words highlight them."
                />
                <div className="crow">
                  <select value={selected.font} onChange={(e) => upd(selected.id, { font: e.target.value })}>
                    {FONTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                  <div className="seg sm">
                    {["left", "center", "right"].map((a) => (
                      <button key={a} className={selected.align === a ? "on" : ""} onClick={() => upd(selected.id, { align: a })}>{a === "left" ? "⇤" : a === "center" ? "↔" : "⇥"}</button>
                    ))}
                  </div>
                </div>
                <Slider label="Size" value={selected.size} min={0.015} max={0.3} step={0.001} onChange={(v) => upd(selected.id, { size: v })} fmt={(v) => Math.round(v * W0)} />
                <div className="crow">
                  <span className="cl">Colour</span> <ColorPick value={selected.color} onChange={(v) => upd(selected.id, { color: v })} />
                  <ColorPick value={selected.box} none="#000000" label="Box" onChange={(v) => upd(selected.id, { box: v })} />
                </div>
                <div className="crow">
                  <span className="cl">*Highlight*</span>
                  <ColorPick value={selected.hl} none="#F5C518" label="Marker" onChange={(v) => upd(selected.id, { hl: v })} />
                  <ColorPick value={selected.hlText} none="#C8102E" label="Word colour" onChange={(v) => upd(selected.id, { hlText: v })} />
                </div>
                <div className="crow">
                  <label className="check tight"><input type="checkbox" checked={!!selected.upper} onChange={(e) => upd(selected.id, { upper: e.target.checked })} /> CAPITALS</label>
                  <label className="check tight"><input type="checkbox" checked={!!selected.shadow} onChange={(e) => upd(selected.id, { shadow: e.target.checked })} /> Shadow</label>
                </div>
                <Slider label="Line spacing" value={selected.lh ?? 1.12} min={0.8} max={2} step={0.02} onChange={(v) => upd(selected.id, { lh: v })} />
                <Slider label="Letter spacing" value={selected.letter || 0} min={0} max={0.4} step={0.01} onChange={(v) => upd(selected.id, { letter: v })} />
              </>
            )}
            {selected.type === "image" && (
              <>
                <div className="crow">
                  <label className="btn ghost xs">
                    <Icon name="folder" /> {selected.src ? "Replace picture" : "Choose picture"}
                    <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) pickImage(f, (src) => upd(selected.id, { src })); }} />
                  </label>
                  <div className="seg sm">
                    {[["contain", "Fit"], ["cover", "Fill"]].map(([v, l]) => <button key={v} className={selected.fit === v ? "on" : ""} onClick={() => upd(selected.id, { fit: v })}>{l}</button>)}
                  </div>
                </div>
                <div className="crow">
                  <div className="seg sm">
                    {[["rect", "Square"], ["round", "Rounded"], ["circle", "Circle"]].map(([v, l]) => <button key={v} className={selected.shape === v ? "on" : ""} onClick={() => upd(selected.id, { shape: v })}>{l}</button>)}
                  </div>
                  <label className="check tight" title="White outline around a cut-out PNG"><input type="checkbox" checked={!!selected.sticker} onChange={(e) => upd(selected.id, { sticker: e.target.checked })} /> Sticker outline</label>
                </div>
                <div className="crow">
                  <ColorPick value={selected.border} none="#ffffff" label="Border" onChange={(v) => upd(selected.id, { border: v, borderW: v ? selected.borderW || 0.008 : 0 })} />
                </div>
              </>
            )}
            {selected.type === "shape" && (
              <div className="crow">
                <div className="seg sm">
                  {[["rect", "Bar"], ["round", "Button"], ["circle", "Circle"]].map(([v, l]) => (
                    <button key={v} className={selected.shape === v ? "on" : ""} onClick={() => upd(selected.id, { shape: v, ...(v === "circle" ? { h: (selected.w * W0) / H0 } : {}) })}>{l}</button>
                  ))}
                </div>
                <span className="cl">Fill</span> <ColorPick value={selected.fill} onChange={(v) => upd(selected.id, { fill: v })} />
              </div>
            )}
            <Slider label="Opacity" value={selected.opacity ?? 1} min={0.1} max={1} step={0.05} onChange={(v) => upd(selected.id, { opacity: v })} fmt={(v) => `${Math.round(v * 100)}%`} />
            <div className="crow">
              <button className="ghost xs" onClick={() => center(selected)}>Centre</button>
              <button className="ghost xs" onClick={() => duplicate(selected)}>Duplicate</button>
              <button className="ghost xs danger" onClick={() => remove(selected.id)}><Icon name="trash" /> Delete</button>
            </div>
          </div>
        ) : (
          <div className="cprops">
            <b className="cl">Background</b>
            <div className="crow">
              <select value={card.bg.type} onChange={(e) => setBg({ type: e.target.value })}>
                <option value="frame">Video moment</option>
                <option value="color">Colour</option>
                <option value="image">Picture</option>
              </select>
              {card.bg.type === "frame" && <TimeBox label="at" value={card.bg.at || 0} now={now} onChange={(t) => setBg({ at: t })} />}
              {card.bg.type === "color" && <ColorPick value={card.bg.color} onChange={(v) => setBg({ color: v })} />}
              {card.bg.type === "image" && (
                <label className="btn ghost xs">
                  <Icon name="folder" /> {card.bg.image ? "Replace picture" : "Choose picture"}
                  <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) pickImage(f, (image) => setBg({ image })); }} />
                </label>
              )}
            </div>
            {card.bg.type !== "color" && (
              <>
                <Slider label="Darken" value={card.bg.dim ?? 0.22} min={0} max={0.8} step={0.05} onChange={(v) => setBg({ dim: v })} fmt={(v) => `${Math.round(v * 100)}%`} />
                {card.bg.type === "frame" && (
                  <label className="check tight"><input type="checkbox" checked={card.bg.blur !== false} onChange={(e) => setBg({ blur: e.target.checked })} /> Blur the video</label>
                )}
              </>
            )}
            <p className="hint">Click a layer on the card (or in the list) to edit it.</p>
          </div>
        )}
      </div>
    </div>
  );
}
