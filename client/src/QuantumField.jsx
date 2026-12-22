// The GFTN "quantum" background of the sign-in and Programs pages:
//  - a field of points in three depths, linked when close (a network: GFTN is the Global Finance &
//    Technology Network), drifting with parallax and reaching for the pointer; now and then a
//    lime pulse runs along a link;
//  - glows, a fine grid and a perspective floor (CSS);
//  - a light that follows the pointer inside anything marked .gqspot (cards, the form).
// Still when the person asks for less motion; paused in a hidden tab.
import { useEffect, useRef } from "react";

// dark mode: cyan, lime and azure on midnight; light mode: azure, midnight and teal on white
let CYAN = "17,215,247";
let LIME = "208,239,27";
let AZURE = "0,127,255";
function setColours() {
  const light = document.documentElement.dataset.theme === "light";
  CYAN = light ? "0,127,255" : "17,215,247";
  LIME = light ? "25,25,112" : "208,239,27";
  AZURE = light ? "0,153,133" : "0,127,255";
}

export default function QuantumField() {
  const ref = useRef(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas.getContext("2d");
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let w = 0;
    let h = 0;
    let pts = [];
    let pulses = [];
    let raf = 0;
    const mouse = { x: -9999, y: -9999, tx: 0, ty: 0, px: 0, py: 0 };
    const LINK = 140;

    function size() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const n = Math.round(Math.min(170, (w * h) / 9000));
      pts = Array.from({ length: n }, () => {
        const z = Math.random(); // 0 far … 1 near
        return { x: Math.random() * w, y: Math.random() * h, z, vx: (Math.random() - 0.5) * (0.1 + z * 0.25), vy: (Math.random() - 0.5) * (0.1 + z * 0.25), ph: Math.random() * 6.28 };
      });
      pulses = [];
    }

    function frame(t) {
      setColours();
      ctx.clearRect(0, 0, w, h);
      // the whole field leans a little with the pointer (parallax by depth)
      mouse.px += (mouse.tx - mouse.px) * 0.04;
      mouse.py += (mouse.ty - mouse.py) * 0.04;
      const pos = [];
      for (const p of pts) {
        if (!still) {
          p.x += p.vx;
          p.y += p.vy;
          if (p.x < -30) p.x = w + 30;
          if (p.x > w + 30) p.x = -30;
          if (p.y < -30) p.y = h + 30;
          if (p.y > h + 30) p.y = -30;
          // near points drift towards the pointer, gently
          const dx = mouse.x - p.x;
          const dy = mouse.y - p.y;
          const d = Math.hypot(dx, dy);
          if (d < 220 && d > 1) {
            p.x += (dx / d) * 0.25 * p.z;
            p.y += (dy / d) * 0.25 * p.z;
          }
        }
        pos.push([p.x + mouse.px * (0.4 + p.z) * 18, p.y + mouse.py * (0.4 + p.z) * 18, p]);
      }
      const links = [];
      ctx.lineWidth = 0.7;
      for (let i = 0; i < pos.length; i++) {
        const [ax, ay, a] = pos[i];
        for (let j = i + 1; j < pos.length; j++) {
          const [bx, by, b] = pos[j];
          if (Math.abs(a.z - b.z) > 0.45) continue;
          const d = Math.hypot(ax - bx, ay - by);
          if (d > LINK) continue;
          const o = (1 - d / LINK) * (0.08 + 0.22 * Math.min(a.z, b.z));
          ctx.strokeStyle = `rgba(${CYAN},${o})`;
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(bx, by);
          ctx.stroke();
          links.push([ax, ay, bx, by]);
        }
        // the pointer is a node too: it links to what is near
        const dm = Math.hypot(ax - mouse.x, ay - mouse.y);
        if (dm < 190) {
          ctx.strokeStyle = `rgba(${LIME},${(1 - dm / 190) * 0.45})`;
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(mouse.x, mouse.y);
          ctx.stroke();
        }
      }
      for (const [x, y, p] of pos) {
        const r = 0.6 + p.z * 1.9;
        const glow = 0.35 + 0.45 * (0.5 + 0.5 * Math.sin(t / 1100 + p.ph));
        if (p.z > 0.78) {
          // a soft solid halo (no colour blends)
          ctx.fillStyle = `rgba(${CYAN},${glow * 0.12})`;
          ctx.beginPath();
          ctx.arc(x, y, r * 3.2, 0, 6.283);
          ctx.fill();
        }
        ctx.fillStyle = p.z > 0.93 ? `rgba(${LIME},${glow})` : `rgba(${p.z > 0.5 ? CYAN : AZURE},${glow})`;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, 6.283);
        ctx.fill();
      }
      if (!still) {
        if (links.length && pulses.length < 10 && Math.random() < 0.06) pulses.push({ l: links[(Math.random() * links.length) | 0], k: 0, s: 0.008 + Math.random() * 0.012 });
        pulses = pulses.filter((q) => (q.k += q.s) < 1);
      }
      for (const q of pulses) {
        const [ax, ay, bx, by] = q.l;
        const x = ax + (bx - ax) * q.k;
        const y = ay + (by - ay) * q.k;
        ctx.fillStyle = `rgba(${LIME},0.22)`;
        ctx.beginPath();
        ctx.arc(x, y, 7, 0, 6.283);
        ctx.fill();
        ctx.fillStyle = `rgba(${LIME},0.95)`;
        ctx.beginPath();
        ctx.arc(x, y, 2.6, 0, 6.283);
        ctx.fill();
      }
      if (!still && !document.hidden) raf = requestAnimationFrame(frame);
    }

    const start = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(frame);
    };
    const onMove = (e) => {
      mouse.x = e.clientX;
      mouse.y = e.clientY;
      mouse.tx = e.clientX / w - 0.5;
      mouse.ty = e.clientY / h - 0.5;
      // the light inside cards and the form follows the pointer
      const spot = e.target.closest?.(".gqspot");
      if (spot) {
        const r = spot.getBoundingClientRect();
        spot.style.setProperty("--x", `${e.clientX - r.left}px`);
        spot.style.setProperty("--y", `${e.clientY - r.top}px`);
      }
    };
    const onLeave = () => {
      mouse.x = mouse.y = -9999;
    };
    const onResize = () => {
      size();
      start();
    };
    size();
    start();
    window.addEventListener("resize", onResize);
    window.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("pointerleave", onLeave);
    document.addEventListener("visibilitychange", start);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerleave", onLeave);
      document.removeEventListener("visibilitychange", start);
    };
  }, []);
  return (
    <div className="qfield" aria-hidden="true">
      <div className="qaurora" />
      <div className="qfloor" />
      <canvas ref={ref} />
      <div className="qglow a" />
      <div className="qglow b" />
      <div className="qglow c" />
      <div className="qgrain" />
    </div>
  );
}

// An atom of light behind the sign-in form: three tilted orbits, each with an electron, round a
// glowing core.
export function QuantumOrbit() {
  return (
    <div className="qorbit" aria-hidden="true">
      <div className="qcore" />
      {[0, 1, 2].map((i) => (
        <div key={i} className={`qring r${i}`}>
          <div className="qspin">
            <i className="qe" />
          </div>
        </div>
      ))}
    </div>
  );
}
