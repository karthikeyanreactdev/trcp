// ---------- Signals v1 · Graphic video: HyperFrames slides (trial) ----------
// A slide written as an HTML page with a GSAP timeline and rendered to video by HyperFrames
// (heygen-com/hyperframes: headless Chrome, frame by frame, all on this machine). For now only the
// "quote" slide layout. Each rendered clip is the whole slide at the drawing canvas's size
// (background, kicker, number and the quote); scripts/signals1-graphic.py reads its frames in
// place of drawing that slide, and still draws the name strap, captions, logos and the cross-fades
// on top. A slide that fails to render is drawn by Pillow as before.
// Clips are kept in graphic/hf-cache/<hash of the page>.mp4, so a re-render of an unchanged slide
// is free. Telemetry is off for every render.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { track } from "./jobctx.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HF_BIN = path.join(ROOT, "node_modules", ".bin", "hyperframes");
const GSAP = path.join(ROOT, "node_modules", "gsap", "dist", "gsap.min.js");
export const HF_LAYOUTS = ["quote"];

export const hyperframesInstalled = () => fs.existsSync(HF_BIN) && fs.existsSync(GSAP);

// The colours of scripts/signals1-graphic.py, so a HyperFrames slide sits among Pillow ones.
const C = { bg1: "#0a1026", bg2: "#180e3a", cyan: "#40d6ff", pink: "#ff5ca8", gold: "#ffc846", violet: "#a078ff", sky: "#5ac8ff", white: "#f5f7ff", muted: "#96a0c8", card: "#1e2450" };
// the two glows of each slide's background (py _slide_bg), by slide number
const GLOWS = [
  [[0.1, 0.12, C.cyan], [0.9, 0.85, C.violet]],
  [[0.92, 0.1, C.pink], [0.05, 0.8, C.sky]],
  [[0.5, 0.05, C.violet], [0.85, 0.9, C.gold]],
  [[0.05, 0.45, C.sky], [0.95, 0.55, C.pink]],
];

// The drawing canvas of a job, as the Python script sets it up (its class Geo): 1080x1920 for the
// phone modes; for a panel, the panel's shape at least 1350 tall.
export function canvasOf(job) {
  if (job.mode !== "panel") return { w: 1080, h: 1920, chip: 212, bottom: 1500 };
  const cw = Number(job.width), ch = Number(job.height), k = Math.min(1, cw / 1080, ch / 1350);
  const w = Math.round(cw / k), h = Math.round(ch / k);
  return { w, h, chip: job.logo ? 200 : 90, bottom: h - (job.captions?.length ? 300 : 215) };
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const hexA = (hex, a) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};
const initials = (name) => String(name || "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");

// Who the quote is from: the name strap running as the slide starts, else the slide's own speaker.
function speakerFor(sc, straps) {
  const t = sc.start + 0.3;
  return (straps || []).find((x) => x.t0 - 0.05 <= t && t < x.t1) || sc.speaker || {};
}

// When the quote starts to be said (py item_times / ly_quote), in the slide's own time.
function quoteStart(sc) {
  const it = (sc.items || [])[0];
  if (!it) return 0.6;
  if (it.at != null && Number.isFinite(Number(it.at))) return Math.max(0.2, Number(it.at) - sc.start);
  return 0.9; // py spread(1, s, e): s + lead
}

// The page for one quote slide. `photo` is the headshot's file name inside the project folder.
export function quoteHtml(sc, { canvas, fps, straps, avoid, photo }) {
  const { w: W, h: H, chip } = canvas;
  const wide = W / H >= 1;
  const m = W <= 1200 ? 80 : 120;
  let x0 = m, x1 = W - m;
  // the kicker keeps clear of the speaker's picture when it sits in the top band (py slide_chrome)
  if (avoid && avoid.y < chip + 350 && avoid.y + avoid.h > chip - 30) {
    if (avoid.x + avoid.w / 2 > W / 2) x1 = Math.min(x1, avoid.x - 30);
    else x0 = Math.max(x0, avoid.x + avoid.w + 30);
  }
  const dur = Math.max(0.5, sc.end - sc.start);
  const spk = speakerFor(sc, straps);
  const q = (sc.items || [])[0]?.text || sc.sub || "";
  const words = q.split(/\s+/).filter(Boolean);
  const t0 = quoteStart(sc);
  const per = Math.max(1.2, words.length * 0.28) / Math.max(1, words.length); // as in py: word by word, as it is said
  const y0 = chip + 80, y1 = canvas.bottom;
  const g = GLOWS[(sc._i || 0) % 4], r = Math.min(W, H) * 0.26, blur = Math.min(W, H) * 0.15;
  const glowCss = g.map(([fx, fy, col]) => `radial-gradient(circle at ${fx * 100}% ${fy * 100}%, ${hexA(col, 0.34)} 0, ${hexA(col, 0.18)} ${r}px, transparent ${r + blur * 1.6}px)`).join(",");
  // where things go: the photo above the quote on a tall screen, to its left on a wide one
  const P = wide ? { x: x0 + 230, y: (y0 + y1) / 2 - 60, r: 130 } : { x: W / 2, y: y0 + 140, r: 120 };
  const Q = wide ? { x: x0 + 520, w: x1 - x0 - 520, cy: (y0 + y1) / 2 } : { x: x0 + 40, w: x1 - x0 - 80, top: P.y + P.r + 330 - 150 };
  const kicker = String(sc.kicker || "").toUpperCase();
  const num = sc._n ? `${String(sc._i).padStart(2, "0")} / ${String(sc._n).padStart(2, "0")}` : "";
  const face = spk.name
    ? `<div id="face" class="face">${photo ? `<img src="${esc(photo)}" alt="">` : `<span>${esc(initials(spk.name))}</span>`}</div>
       <div id="who" class="who"><div class="name">${esc(spk.name)}</div>${spk.org ? `<div class="org">${esc(spk.org)}</div>` : ""}</div>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=${W}, height=${H}">
<script src="gsap.min.js"></script>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body { width: ${W}px; height: ${H}px; overflow: hidden; background: ${C.bg1}; }
  #root { position: relative; width: ${W}px; height: ${H}px; overflow: hidden;
    font-family: "Avenir Next", "Tamil Sangam MN", "Helvetica Neue", Arial, sans-serif; color: ${C.white};
    background: ${glowCss}, linear-gradient(180deg, ${C.bg1}, ${C.bg2}); }
  .kicker { position: absolute; left: ${x0}px; top: ${chip - 25}px; height: 50px; padding: 0 22px; border-radius: 25px;
    display: flex; align-items: center; font-size: 28px; font-weight: 600; letter-spacing: 0.02em;
    background: ${hexA(C.pink, 0.25)}; border: 2px solid ${C.pink}; }
  .num { position: absolute; right: ${W - x1}px; top: ${chip - 20}px; font-size: 28px; font-weight: 600; color: ${C.muted}; }
  .face { position: absolute; left: ${P.x - P.r - 7}px; top: ${P.y - P.r - 7}px; width: ${2 * P.r + 14}px; height: ${2 * P.r + 14}px;
    border-radius: 50%; border: 7px solid ${C.cyan}; background: ${C.card}; overflow: hidden;
    display: flex; align-items: center; justify-content: center; box-shadow: 0 0 60px ${hexA(C.cyan, 0.35)}; }
  .face img { width: 100%; height: 100%; object-fit: cover; }
  .face span { font-size: ${Math.round(P.r * 0.8)}px; font-weight: 800; }
  .who { position: absolute; left: ${P.x - 400}px; width: 800px; top: ${P.y + P.r + 22}px; text-align: center; }
  .who .name { font-size: 44px; font-weight: 600; }
  .who .org { margin-top: 10px; font-size: 34px; font-weight: 500; color: ${C.cyan}; }
  .quote { position: absolute; left: ${Q.x}px; width: ${Q.w}px; ${wide ? "" : `top: ${Q.top}px;`} text-align: ${wide ? "left" : "center"}; }
  .mark { font-size: 200px; line-height: 0.9; height: 110px; font-weight: 800; color: ${C.pink}; ${wide ? "margin-left: 10px;" : ""} }
  .text { font-weight: 600; line-height: 1.2; }
  .w { display: inline-block; white-space: pre; will-change: transform, opacity; }
  .bar { height: 6px; border-radius: 3px; background: linear-gradient(90deg, ${C.cyan}, ${C.pink}); margin-top: 34px; width: 160px; ${wide ? "" : "margin-left: auto; margin-right: auto;"} transform-origin: ${wide ? "left" : "center"}; }
</style>
</head>
<body>
<div id="root" data-composition-id="main" data-start="0" data-duration="${dur.toFixed(3)}" data-width="${W}" data-height="${H}" data-fps="${fps}">
  <div id="slide" class="clip" data-start="0" data-duration="${dur.toFixed(3)}">
    ${kicker ? `<div id="kicker" class="kicker">${esc(kicker)}</div>` : ""}
    ${num ? `<div id="num" class="num">${esc(num)}</div>` : ""}
    ${face}
    <div id="quote" class="quote">
      <div id="mark" class="mark">\u201C</div>
      <div id="text" class="text">${words.map((x) => `<span class="w">${esc(x)} </span>`).join("")}</div>
      <div id="bar" class="bar"></div>
    </div>
  </div>
</div>
<script>
  // the biggest size, 70 down to 34, that keeps the quote within 4 lines (py fit(q, 70, qw, 4))
  const text = document.getElementById("text"), quote = document.getElementById("quote");
  let size = 70;
  for (; size > 34; size -= 2) {
    text.style.fontSize = size + "px";
    if (text.getBoundingClientRect().height <= 4 * size * 1.2 + 2) break;
  }
  text.style.fontSize = size + "px";
  ${wide ? `quote.style.top = (${Q.cy} - quote.getBoundingClientRect().height / 2) + "px";` : ""}

  const tl = gsap.timeline({ paused: true });
  const t0 = ${t0.toFixed(3)}, per = ${per.toFixed(4)}, dur = ${dur.toFixed(3)};
  if (document.getElementById("kicker")) tl.fromTo("#kicker", { opacity: 0, x: -30 }, { opacity: 1, x: 0, duration: 0.45, ease: "power3.out" }, 0);
  if (document.getElementById("num")) tl.fromTo("#num", { opacity: 0 }, { opacity: 1, duration: 0.4 }, 0);
  if (document.getElementById("face")) {
    tl.fromTo("#face", { opacity: 0, scale: 0.6 }, { opacity: 1, scale: 1, duration: 0.7, ease: "back.out(1.7)" }, 0.1);
    tl.fromTo("#who", { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: 0.5, ease: "power3.out" }, 0.3);
  }
  tl.fromTo("#mark", { opacity: 0, scale: 0.4, rotation: -12 }, { opacity: 1, scale: 1, rotation: 0, duration: 0.55, ease: "back.out(2)" }, Math.max(0, t0 - 0.2));
  tl.fromTo("#text .w", { opacity: 0, y: 26, filter: "blur(6px)" }, { opacity: 1, y: 0, filter: "blur(0px)", duration: 0.35, ease: "power2.out", stagger: per }, t0);
  tl.fromTo("#bar", { scaleX: 0 }, { scaleX: 1, duration: 0.6, ease: "power3.out" }, t0 + per * ${words.length});
  // a slow push-in on the quote while it holds
  tl.fromTo("#quote", { scale: 1 }, { scale: 1.035, duration: dur, ease: "none" }, 0);
  window.__timelines = window.__timelines || {};
  window.__timelines["main"] = tl;
  tl.seek(0);
</script>
</body>
</html>
`;
}

function runHf(args, cwd) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, HYPERFRAMES_NO_TELEMETRY: "1", DO_NOT_TRACK: "1", HYPERFRAMES_SKIP_SKILLS: "1" };
    const pr = track(spawn(HF_BIN, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] }));
    let err = "";
    const keep = (d) => (err = (err + d.toString()).slice(-2000));
    pr.stdout.on("data", keep);
    pr.stderr.on("data", keep);
    pr.on("error", reject);
    pr.on("close", (code) => (code === 0 ? resolve() : reject(new Error(err.trim().split("\n").slice(-3).join(" ") || `hyperframes exited ${code}`))));
  });
}

// Renders each quote slide of a job (the job the Python script gets) with HyperFrames and marks it
// with `_hf` (the clip) so the script uses it. Slides are numbered here as the script numbers them.
// Returns { rendered, cached, failed, seconds }.
export async function renderHfSlides(job, cacheDir, update = () => {}, { from = 0, to = 0 } = {}) {
  const stats = { rendered: 0, cached: 0, failed: 0, seconds: 0 };
  if (!hyperframesInstalled()) {
    update({ log: "HyperFrames is not installed (npm install): slides drawn as before." });
    return stats;
  }
  const scenes = [...(job.scenes || [])].sort((a, b) => a.start - b.start);
  const slides = scenes.filter((s) => s.type === "slide");
  slides.forEach((s, k) => Object.assign(s, { _i: k + 1, _n: slides.length }));
  const todo = slides.filter((s) => HF_LAYOUTS.includes(s.layout));
  if (!todo.length) return stats;
  const canvas = canvasOf(job), fps = Number(job.fps) || 30;
  fs.mkdirSync(cacheDir, { recursive: true });
  const started = Date.now();
  for (const [n, sc] of todo.entries()) {
    update({ step: `HyperFrames: quote slide ${n + 1} of ${todo.length}…`, progress: from + ((to - from) * n) / todo.length });
    const spk = speakerFor(sc, job.straps);
    const photoSrc = spk.photo && fs.existsSync(spk.photo) ? spk.photo : "";
    const photo = photoSrc ? `photo${path.extname(photoSrc).toLowerCase() || ".png"}` : "";
    const html = quoteHtml(sc, { canvas, fps, straps: job.straps, avoid: job.avoid, photo });
    const hash = crypto.createHash("sha1").update(html).update(String(job.crf ?? 18)).update(photoSrc ? String(fs.statSync(photoSrc).mtimeMs) : "").digest("hex").slice(0, 16);
    const out = path.join(cacheDir, `${hash}.mp4`);
    if (fs.existsSync(out)) {
      sc._hf = out;
      stats.cached++;
      continue;
    }
    const proj = path.join(cacheDir, `proj-${hash}`);
    try {
      fs.rmSync(proj, { recursive: true, force: true });
      fs.mkdirSync(proj, { recursive: true });
      fs.writeFileSync(path.join(proj, "index.html"), html);
      fs.copyFileSync(GSAP, path.join(proj, "gsap.min.js"));
      if (photo) fs.copyFileSync(photoSrc, path.join(proj, photo));
      const tmp = path.join(cacheDir, `tmp-${hash}.mp4`);
      await runHf(["render", proj, "-o", tmp, "--fps", String(fps), "--crf", String(job.crf ?? 18), "--quiet", "--refuse-outside-files"], proj);
      fs.renameSync(tmp, out);
      sc._hf = out;
      stats.rendered++;
    } catch (e) {
      stats.failed++;
      update({ log: `HyperFrames could not render quote slide ${n + 1} (drawn as before): ${e.message}` });
    } finally {
      fs.rmSync(proj, { recursive: true, force: true });
    }
  }
  stats.seconds = +((Date.now() - started) / 1000).toFixed(1);
  return stats;
}
