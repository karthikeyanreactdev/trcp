// The GFTN "quantum" background of the sign-in and Programs pages: a quiet, live quantum computer
// across the whole page.
//  - chip: a faint lattice of qubit nodes; now and then a coupler between two neighbours fires;
//  - circuit: qubit wires (q0, q1, …) with columns of gates (H, X, Z, S, T, CNOT) and meters at the
//    end; pulses run along the wires, light each gate they pass, and the meter reads 0 or 1;
//  - Bloch spheres: a state arrow moves between |0⟩, |1⟩, |+⟩, |−⟩, |±i⟩ and precesses; hovering a
//    sphere turns its arrow towards the pointer;
//  - entangled pairs: two particles on a thread, always opposite; when one flips, so does the other,
//    at once. They lean towards the pointer; hovering one flips its pair.
// The mouse: a probe ring follows it and nearby chip nodes link to it; crossing a wire sends a pulse
// along it; a click (not on a control) sends a measurement ring out: spheres it reaches collapse to
// |0⟩ or |1⟩ (as likely as their state says), pairs flip, gates flash.
// Solid colours only, all faint so the page reads first. Still (one frame) when the person asks for
// less motion; paused in a hidden tab; about 30 frames a second.
import { useEffect, useRef } from "react";

const DARK = { ink: "17,215,247", hot: "208,239,27", text: "160,180,220" };
const LIGHT = { ink: "0,127,255", hot: "0,153,133", text: "40,50,100" };
const MONO = 'ui-monospace, "SF Mono", Menlo, monospace';
const GRID = 64;
const STATES = [
  ["|0⟩", 0, 0], ["|1⟩", Math.PI, 0], ["|+⟩", Math.PI / 2, 0], ["|−⟩", Math.PI / 2, Math.PI],
  ["|+i⟩", Math.PI / 2, Math.PI / 2], ["|−i⟩", Math.PI / 2, -Math.PI / 2],
];

// a seeded random, so the circuit is the same on every visit
function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const ease = (k) => (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2);
const fade = (t0, now, len) => (t0 == null ? 0 : Math.max(0, 1 - (now - t0) / len));

// the whole scene for a page of w × h
function build(w, h) {
  const r = rng(20261222);
  const pick = (a) => a[Math.floor(r() * a.length)];
  // chip lattice
  const cols = Math.ceil(w / GRID), rows = Math.ceil(h / GRID);
  // circuit wires, evenly down the page
  const n = Math.max(3, Math.min(7, Math.round(h / 165)));
  const wires = Array.from({ length: n }, (_, i) => ({ y: Math.round(((i + 0.75) * h) / (n + 0.5)), x: -80 - r() * w * 0.8, speed: 70 + r() * 50, wait: 0, read: null, readAt: null }));
  // gate columns: single gates, a CNOT now and then, meters at the end
  const gates = [];
  for (let x = 150 + r() * 60; x < w - 170; x += 150 + r() * 90) {
    const busy = new Set();
    if (r() < 0.45 && n > 1) {
      const c = Math.floor(r() * (n - 1));
      const [ctrl, tgt] = r() < 0.5 ? [c, c + 1] : [c + 1, c];
      gates.push({ kind: "cx", x, ctrl, tgt, lit: null });
      busy.add(ctrl).add(tgt);
    }
    for (let i = 0; i < n; i++) if (!busy.has(i) && r() < 0.55) gates.push({ kind: "g", x: x + (r() - 0.5) * 10, wire: i, label: pick(["H", "X", "Z", "S", "T", "H", "Y"]), lit: null });
  }
  for (let i = 0; i < n; i++) gates.push({ kind: "m", x: w - 90, wire: i, lit: null });
  // Bloch spheres
  const R = Math.max(44, Math.min(86, Math.min(w, h) * 0.09));
  const spots = w > 1100 ? [[0.12, 0.76], [0.9, 0.2], [0.58, 0.8]] : [[0.18, 0.8], [0.82, 0.16]];
  const spheres = spots.map(([fx, fy], i) => {
    const s = STATES[(i * 2 + 2) % STATES.length];
    return { x: w * fx, y: h * fy, R, name: s[0], th: s[1], ph: s[2], from: [s[1], s[2]], to: [s[1], s[2]], t0: -9, next: 2 + i * 1.7, yaw: r() * 6, cool: 0, measured: false };
  });
  // entangled pairs, away from the spheres
  const pairs = [];
  for (let tries = 0; pairs.length < (w > 1100 ? 5 : 3) && tries < 200; tries++) {
    const ax = 60 + r() * (w - 120), ay = 60 + r() * (h - 120);
    const ang = r() * Math.PI, d = 110 + r() * 150;
    const bx = ax + Math.cos(ang) * d, by = ay + Math.sin(ang) * d;
    if (bx < 40 || bx > w - 40 || by < 40 || by > h - 40) continue;
    if (spheres.some((s) => Math.hypot(s.x - ax, s.y - ay) < s.R * 2.2 || Math.hypot(s.x - bx, s.y - by) < s.R * 2.2)) continue;
    if (pairs.some((p) => Math.hypot(p.a[0] - ax, p.a[1] - ay) < 200)) continue;
    pairs.push({ a: [ax, ay], b: [bx, by], s: r() < 0.5 ? 1 : -1, flip: null, next: 2 + r() * 6, ph: r() * 6, cool: 0 });
  }
  return { cols, rows, wires, gates, spheres, pairs, links: [], nextLink: 0, sparks: [], ripples: [], rand: r };
}

export default function QuantumField() {
  const ref = useRef(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas.getContext("2d");
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let C = DARK;
    let bg = "5,8,34";
    let w = 0, h = 0, S = null;
    let raf = 0, last = 0, prev = 0;
    const pointer = { x: -999, y: -999, py: null, moved: -1e9 };
    const live = (now) => Math.max(0, 1 - (now - pointer.moved) / 2500); // fades when the mouse rests

    const theme = () => {
      C = document.documentElement.dataset.theme === "light" ? LIGHT : DARK;
      const m = getComputedStyle(canvas.parentElement).backgroundColor.match(/\d+/g);
      if (m) bg = m.slice(0, 3).join(",");
    };
    const watch = new MutationObserver(() => {
      theme();
      if (still) frame(performance.now());
    });
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

    function size() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      S = build(w, h);
      theme();
    }

    const line = (x1, y1, x2, y2, rgb, a, lw = 1) => {
      ctx.strokeStyle = `rgba(${rgb},${a})`;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    };
    const dot = (x, y, rad, rgb, a) => {
      ctx.fillStyle = `rgba(${rgb},${a})`;
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, 6.283);
      ctx.fill();
    };
    const ring = (x, y, rad, rgb, a, lw = 1) => {
      ctx.strokeStyle = `rgba(${rgb},${a})`;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, 6.283);
      ctx.stroke();
    };
    const text = (s, x, y, rgb, a, size = 10, align = "center") => {
      ctx.fillStyle = `rgba(${rgb},${a})`;
      ctx.font = `500 ${size}px ${MONO}`;
      ctx.textAlign = align;
      ctx.textBaseline = "middle";
      ctx.fillText(s, x, y);
    };

    // ---- chip: the lattice and the couplers that fire ----
    function chip(t) {
      ctx.fillStyle = `rgba(${C.ink},0.18)`;
      for (let i = 0; i <= S.cols; i++) for (let j = 0; j <= S.rows; j++) ctx.fillRect(i * GRID + GRID / 2 - 1, j * GRID + GRID / 2 - 1, 2, 2);
      if (!still && t > S.nextLink && S.links.length < 4) {
        const i = Math.floor(S.rand() * S.cols), j = Math.floor(S.rand() * S.rows);
        const [di, dj] = S.rand() < 0.5 ? [1, 0] : [0, 1];
        S.links.push({ a: [i * GRID + GRID / 2, j * GRID + GRID / 2], b: [(i + di) * GRID + GRID / 2, (j + dj) * GRID + GRID / 2], t0: t });
        S.nextLink = t + 0.35 + S.rand() * 0.5;
      }
      S.links = S.links.filter((l) => t - l.t0 < 1.4);
      // nodes near the pointer link to it
      const on = live(performance.now());
      if (on > 0) {
        const reach = 150;
        const i0 = Math.max(0, Math.floor((pointer.x - reach) / GRID)), i1 = Math.min(S.cols, Math.ceil((pointer.x + reach) / GRID));
        const j0 = Math.max(0, Math.floor((pointer.y - reach) / GRID)), j1 = Math.min(S.rows, Math.ceil((pointer.y + reach) / GRID));
        for (let i = i0; i <= i1; i++)
          for (let j = j0; j <= j1; j++) {
            const x = i * GRID + GRID / 2, y = j * GRID + GRID / 2;
            const d = Math.hypot(x - pointer.x, y - pointer.y);
            if (d > reach) continue;
            const k = (1 - d / reach) * on;
            line(x, y, pointer.x, pointer.y, C.hot, 0.32 * k, 0.8);
            dot(x, y, 1.6 + 1.4 * k, C.hot, 0.75 * k);
          }
      }
      for (const l of S.links) {
        const g = Math.sin(((t - l.t0) / 1.4) * Math.PI);
        line(l.a[0], l.a[1], l.b[0], l.b[1], C.hot, 0.45 * g, 1.2);
        for (const p of [l.a, l.b]) (dot(p[0], p[1], 2.2, C.hot, 0.8 * g), ring(p[0], p[1], 6, C.hot, 0.3 * g));
      }
    }

    // ---- circuit: wires, gates, pulses, meters ----
    // a pulse on wire i moved from x0 to x1: light the gates it passed, read the meter
    function hitGates(i, x0, x1, t) {
      for (const g of S.gates) {
        const on = g.kind === "cx" ? g.ctrl === i || g.tgt === i : g.wire === i;
        if (on && x0 < g.x && x1 >= g.x) flash(g, t);
      }
    }
    function flash(g, t) {
      g.lit = t;
      if (g.kind === "m") {
        const wr = S.wires[g.wire];
        (wr.read = S.rand() < 0.5 ? "0" : "1"), (wr.readAt = t);
      }
    }
    function circuit(t, dt) {
      const { wires, gates } = S;
      wires.forEach((wr, i) => {
        line(34, wr.y, w, wr.y, C.ink, 0.15);
        text(`q${i}`, 18, wr.y, C.text, 0.45, 10);
        if (still) return;
        // the pulse
        if (wr.wait > 0) wr.wait -= dt;
        else {
          const x0 = wr.x;
          wr.x += wr.speed * dt;
          hitGates(i, x0, wr.x, t);
          if (wr.x > w + 80) (wr.x = -80), (wr.wait = 0.4 + S.rand() * 2);
        }
        if (wr.wait <= 0 && wr.x > -80) {
          for (let k = 6; k >= 1; k--) line(wr.x - k * 12, wr.y, wr.x - (k - 1) * 12, wr.y, C.ink, 0.5 * (1 - k / 7), 1.4);
          dot(wr.x, wr.y, 2.4, C.hot, 0.9);
        }
      });
      // pulses the pointer sent (it crossed a wire)
      S.sparks = S.sparks.filter((sp) => {
        const x0 = sp.x;
        sp.x += sp.speed * dt;
        hitGates(sp.wire, x0, sp.x, t);
        const y = wires[sp.wire].y;
        for (let k = 6; k >= 1; k--) line(sp.x - k * 12, y, sp.x - (k - 1) * 12, y, C.hot, 0.5 * (1 - k / 7), 1.4);
        dot(sp.x, y, 2.6, C.hot, 0.95);
        return sp.x < w + 40;
      });
      for (const g of gates) {
        const lit = fade(g.lit, t, 0.7);
        const edge = lit > 0 ? `rgba(${C.hot},${0.3 + 0.6 * lit})` : `rgba(${C.ink},0.34)`;
        if (g.kind === "cx") {
          const yc = wires[g.ctrl].y, yt = wires[g.tgt].y;
          line(g.x, yc, g.x, yt, lit > 0 ? C.hot : C.ink, lit > 0 ? 0.3 + 0.6 * lit : 0.34);
          dot(g.x, yc, 3.2, lit > 0 ? C.hot : C.ink, lit > 0 ? 0.9 : 0.4);
          dot(g.x, yt, 8, bg, 1);
          ctx.strokeStyle = edge;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(g.x, yt, 8, 0, 6.283);
          ctx.moveTo(g.x - 8, yt);
          ctx.lineTo(g.x + 8, yt);
          ctx.moveTo(g.x, yt - 8);
          ctx.lineTo(g.x, yt + 8);
          ctx.stroke();
          continue;
        }
        const y = wires[g.wire].y;
        const s = 22;
        ctx.fillStyle = `rgb(${bg})`;
        ctx.fillRect(g.x - s / 2, y - s / 2, s, s);
        ctx.strokeStyle = edge;
        ctx.lineWidth = 1;
        ctx.strokeRect(g.x - s / 2 + 0.5, y - s / 2 + 0.5, s - 1, s - 1);
        if (g.kind === "g") text(g.label, g.x, y + 0.5, lit > 0 ? C.hot : C.text, lit > 0 ? 0.95 : 0.62, 11);
        else {
          // a meter: an arc and a needle, and the bit it read
          ctx.beginPath();
          ctx.arc(g.x, y + 5, 7, Math.PI * 1.15, Math.PI * 1.85);
          ctx.stroke();
          const wr = wires[g.wire];
          const ang = Math.PI * (wr.read === "1" ? 1.72 : 1.28);
          line(g.x, y + 5, g.x + Math.cos(ang) * 8, y + 5 + Math.sin(ang) * 8, lit > 0 ? C.hot : C.ink, lit > 0 ? 0.9 : 0.35);
          const rd = fade(wr.readAt, t, 2.2);
          if (rd > 0) text(wr.read, g.x + 24, y, C.hot, 0.85 * rd, 12, "left");
        }
      }
    }

    // a measurement: the sphere collapses to |0⟩ or |1⟩, as likely as its state says
    function measure(s, t) {
      const p0 = Math.cos(s.th / 2) ** 2;
      const [name, th, ph] = S.rand() < p0 ? STATES[0] : STATES[1];
      Object.assign(s, { from: [s.th, s.ph], to: [th, ph], name, t0: t, next: t + 4, measured: true, steering: false });
    }
    const flipPair = (p, t) => ((p.s = -p.s), (p.flip = t), (p.next = t + 3 + S.rand() * 6), (p.cool = t + 1.2));

    // ---- Bloch spheres ----
    function bloch(t, now) {
      for (const s of S.spheres) {
        // its next state: on its own every few seconds, or measured when hovered
        // near the pointer, the arrow turns towards it
        const dx = pointer.x - s.x, dy = pointer.y - s.y, reach = s.R * 2;
        const steer = !still && live(now) > 0.5 && Math.hypot(dx, dy) < reach;
        if (steer) {
          // the direction on screen, facing the viewer, turned back into the sphere's own θ and φ
          let xr = dx / reach, z = -dy / reach;
          const m = Math.hypot(xr, z);
          if (m > 0.98) (xr *= 0.98 / m), (z *= 0.98 / m);
          const yr = -Math.sqrt(Math.max(0, 1 - xr * xr - z * z));
          const yaw = s.yaw + t * 0.22;
          const x = xr * Math.cos(yaw) + yr * Math.sin(yaw), y = -xr * Math.sin(yaw) + yr * Math.cos(yaw);
          const th = Math.acos(Math.max(-1, Math.min(1, z)));
          const ph = Math.atan2(y, x) - t * 0.35;
          s.th += (th - s.th) * 0.25;
          s.ph += Math.atan2(Math.sin(ph - s.ph), Math.cos(ph - s.ph)) * 0.25;
          Object.assign(s, { from: [s.th, s.ph], to: [s.th, s.ph], t0: t - 9, next: t + 2, name: "ψ", steering: true, measured: false });
        } else if (s.steering) s.steering = false;
        else if (!still && t > s.next) {
          let st;
          do st = STATES[Math.floor(S.rand() * STATES.length)];
          while (st[0] === s.name);
          Object.assign(s, { from: [s.th, s.ph], to: [st[1], st[2]], name: st[0], t0: t, next: t + 4.5 + S.rand() * 3, measured: false });
        }
        if (!steer) {
          const k = ease(Math.min(1, (t - s.t0) / 1.6));
          s.th = s.from[0] + (s.to[0] - s.from[0]) * k;
          s.ph = s.from[1] + (s.to[1] - s.from[1]) * k;
        }
        const yaw = s.yaw + t * 0.22;
        const pit = 0.4;
        const P = (x, y, z) => {
          const xr = x * Math.cos(yaw) - y * Math.sin(yaw);
          const yr = x * Math.sin(yaw) + y * Math.cos(yaw);
          return [s.x + s.R * xr, s.y + s.R * (-z * Math.cos(pit) + yr * Math.sin(pit)), yr * Math.cos(pit) + z * Math.sin(pit)];
        };
        dot(s.x, s.y, s.R, bg, 0.92); // hides the wires behind it
        ring(s.x, s.y, s.R, C.ink, 0.4);
        // equator and one meridian: the near half stronger
        const curve = (fn) => {
          for (let i = 0; i < 48; i++) {
            const a = (i / 48) * 6.283, b = ((i + 1) / 48) * 6.283;
            const p = P(...fn(a)), q = P(...fn(b));
            line(p[0], p[1], q[0], q[1], C.ink, p[2] < 0 ? 0.32 : 0.1);
          }
        };
        curve((a) => [Math.cos(a), Math.sin(a), 0]);
        curve((a) => [Math.sin(a), 0, Math.cos(a)]);
        const top = P(0, 0, 1), bot = P(0, 0, -1);
        line(top[0], top[1], bot[0], bot[1], C.ink, 0.14);
        text("|0⟩", top[0], top[1] - 11, C.text, 0.45, 10);
        text("|1⟩", bot[0], bot[1] + 11, C.text, 0.45, 10);
        // the state: θ from |0⟩, φ round the equator (precessing a little)
        const ph = s.ph + (still ? 0 : t * 0.35);
        const v = [Math.sin(s.th) * Math.cos(ph), Math.sin(s.th) * Math.sin(ph), Math.cos(s.th)];
        const tip = P(...v), foot = P(v[0], v[1], 0);
        line(tip[0], tip[1], foot[0], foot[1], C.ink, 0.22);
        line(s.x, s.y, tip[0], tip[1], C.hot, 0.85, 1.6);
        dot(tip[0], tip[1], 3.2, C.hot, 0.95);
        dot(s.x, s.y, 1.8, C.ink, 0.5);
        text(s.steering ? "ψ follows you" : s.measured ? `measured ${s.name}` : s.name, s.x, s.y + s.R + 26, s.measured ? C.hot : C.text, 0.6, 11);
      }
    }

    // ---- entangled pairs ----
    function entangled(t, now) {
      for (const p of S.pairs) {
        const wob = (base, f1, f2) => [base[0] + Math.sin(t * f1 + p.ph) * 16, base[1] + Math.cos(t * f2 + p.ph) * 12];
        const on = live(now);
        const lean = (q) => {
          const dx = pointer.x - q[0], dy = pointer.y - q[1], d = Math.hypot(dx, dy);
          if (!on || d > 180 || d < 1) return q;
          const k = (1 - d / 180) * 26 * on;
          return [q[0] + (dx / d) * k, q[1] + (dy / d) * k];
        };
        p.pa = p.pa || p.a.slice();
        p.pb = p.pb || p.b.slice();
        const ta = still ? p.a : lean(wob(p.a, 0.31, 0.27)), tb = still ? p.b : lean(wob(p.b, 0.23, 0.35));
        // ease towards where they want to be, so the lean is smooth
        for (const [cur, to] of [[p.pa, ta], [p.pb, tb]]) (cur[0] += (to[0] - cur[0]) * 0.2), (cur[1] += (to[1] - cur[1]) * 0.2);
        const a = still ? p.a : p.pa, b = still ? p.b : p.pb;
        p.at = [a, b];
        const hover = now - pointer.moved < 600 && (Math.hypot(pointer.x - a[0], pointer.y - a[1]) < 22 || Math.hypot(pointer.x - b[0], pointer.y - b[1]) < 22);
        if (!still && ((hover && t > p.cool) || t > p.next)) flipPair(p, t);
        const f = fade(p.flip, t, 0.9);
        // the thread, with a slow wave in it
        const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
        const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1;
        const off = Math.sin(t * 0.9 + p.ph) * 16;
        ctx.strokeStyle = f > 0 ? `rgba(${C.hot},${0.15 + 0.5 * f})` : `rgba(${C.ink},0.17)`;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 4]);
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.quadraticCurveTo(mx - (dy / len) * off, my + (dx / len) * off, b[0], b[1]);
        ctx.stroke();
        ctx.setLineDash([]);
        [[a, p.s], [b, -p.s]].forEach(([q, s]) => {
          const rgb = s > 0 ? C.ink : C.hot;
          dot(q[0], q[1], 3.6, rgb, 0.9);
          ring(q[0], q[1], 8, rgb, 0.3);
          text(s > 0 ? "↑" : "↓", q[0] + 15, q[1] - 1, rgb, 0.6, 11);
          if (f > 0) ring(q[0], q[1], 8 + (1 - f) * 30, C.hot, 0.5 * f, 1.2);
        });
      }
    }

    // ---- the click: a measurement ring going out ----
    function ripples(t) {
      S.ripples = S.ripples.filter((rp) => t - rp.t0 < 1.6);
      for (const rp of S.ripples) {
        const k = (t - rp.t0) / 1.6;
        const rad = 20 + k * Math.max(w, h) * 0.55;
        ring(rp.x, rp.y, rad, C.hot, 0.5 * (1 - k), 1.4);
        ring(rp.x, rp.y, rad * 0.86, C.ink, 0.25 * (1 - k));
        const reached = (x, y) => Math.hypot(x - rp.x, y - rp.y) <= rad;
        S.spheres.forEach((s, i) => !rp.hit.has(`s${i}`) && reached(s.x, s.y) && (rp.hit.add(`s${i}`), measure(s, t)));
        S.pairs.forEach((p, i) => p.at && !rp.hit.has(`p${i}`) && reached(...p.at[0]) && (rp.hit.add(`p${i}`), flipPair(p, t)));
        S.gates.forEach((g, i) => {
          const y = g.kind === "cx" ? S.wires[g.ctrl].y : S.wires[g.wire].y;
          if (!rp.hit.has(`g${i}`) && reached(g.x, y)) (rp.hit.add(`g${i}`), flash(g, t));
        });
      }
    }
    // ---- the probe at the pointer ----
    function probe(now) {
      const on = live(now);
      if (!on) return;
      const { x, y } = pointer;
      ring(x, y, 11, C.hot, 0.7 * on, 1.2);
      ring(x, y, 22, C.ink, 0.22 * on);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) line(x + dx * 15, y + dy * 15, x + dx * 27, y + dy * 27, C.hot, 0.55 * on, 1.2);
      dot(x, y, 1.8, C.hot, 0.9 * on);
    }

    function frame(now) {
      if (!still && now - last < 32) return void (raf = requestAnimationFrame(frame)); // ~30 fps
      const t = still ? 0 : now / 1000;
      const dt = prev ? Math.min(0.1, (now - prev) / 1000) : 0;
      prev = last = now;
      ctx.clearRect(0, 0, w, h);
      chip(t);
      circuit(t, dt);
      entangled(t, now);
      bloch(t, now);
      ripples(t);
      probe(now);
      if (!still && !document.hidden) raf = requestAnimationFrame(frame);
    }

    const start = () => {
      cancelAnimationFrame(raf);
      prev = 0;
      raf = requestAnimationFrame(frame);
    };
    const onMove = (e) => {
      if (S && pointer.py != null)
        S.wires.forEach((wr, i) => {
          if ((pointer.py - wr.y) * (e.clientY - wr.y) <= 0 && pointer.py !== e.clientY && S.sparks.length < 8 && !S.sparks.some((sp) => sp.wire === i && sp.x - e.clientX < 60))
            S.sparks.push({ wire: i, x: e.clientX, speed: 240 });
        });
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.py = e.clientY;
      pointer.moved = performance.now();
      // the light inside cards and the form follows the pointer
      const spot = e.target.closest?.(".gqspot");
      if (spot) {
        const r = spot.getBoundingClientRect();
        spot.style.setProperty("--x", `${e.clientX - r.left}px`);
        spot.style.setProperty("--y", `${e.clientY - r.top}px`);
      }
    };
    // a click on the page (not on a control) sends a measurement ring out
    const onDown = (e) => {
      if (e.button !== 0 || e.target.closest?.("button, a, input, textarea, select, label, video, [role=button], [contenteditable], .qchat")) return;
      if (S.ripples.length < 3) S.ripples.push({ x: e.clientX, y: e.clientY, t0: performance.now() / 1000, hit: new Set() });
    };
    const onResize = () => {
      size();
      start();
    };
    size();
    start();
    window.addEventListener("resize", onResize);
    if (!still) window.addEventListener("pointermove", onMove, { passive: true });
    if (!still) window.addEventListener("pointerdown", onDown, { passive: true });
    document.addEventListener("visibilitychange", start);
    return () => {
      cancelAnimationFrame(raf);
      watch.disconnect();
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", onDown);
      document.removeEventListener("visibilitychange", start);
    };
  }, []);
  return (
    <div className="qfield" aria-hidden="true">
      <canvas ref={ref} />
      <div className="qgrain" />
    </div>
  );
}
