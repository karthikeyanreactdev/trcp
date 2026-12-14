"""Shorts v5 · Graphic video: draws a talk's key points as animated scenes.

Reads one JSON job on stdin and writes an H.264 video (no sound) with ffmpeg:
{
  "out": "/path/graphics.mp4",
  "duration": 67.8, "fps": 30,
  "mode": "full" (1080x1920, captions at the bottom) | "inset" (full, with room top right for the
          speaker's corner picture) | "half" (1080x960, for the split screen),
  "captions": [[start, end, "text"], ...]   (optional; already split into short chunks),
  "scenes": [ {"type": ..., "start": s, "end": e, "kicker": "...", "title": "...", ...}, ... ]
}
Scene types (times are seconds in the video):
  hero       kicker, title, sub
  cards      kicker, title, items: [{text, at}]                 (up to 4)
  merge      kicker, title, count, result, sub, at              (many versions → one)
  orbit      kicker, title, center, items: [text]               (up to 6)
  checklist  kicker, title, items: [{text, ok, at}]             (up to 4)
  counter    kicker, title, value, prefix, suffix, label, highlight, at
  speed      kicker, title, sub
  features   kicker, items: [{title, sub, done, at}], footer, footerAt   (up to 2)
  session    kicker (city · date), title (the session), sub (stage · event),
             items: [{text: name, sub: organisation, photo: "/abs/headshot.png"}]   (up to 6)
Any scene can also have "speaker": {"name", "org", "photo"}: a name strap near the bottom.
"logos": {"event": "/abs/logo.png", "end": "/abs/end.png"} (optional): the event logo on the
intro and as a small corner logo; the end logo in the corner for the last seconds.
Progress lines "progress <0..1>" go to stderr.
"""
import json, math, os, re, subprocess, sys
from PIL import Image, ImageDraw, ImageFont

W, FULL_H = 1080, 1920
AV = "/System/Library/Fonts/Avenir Next.ttc"
TAMIL = "/System/Library/Fonts/Supplemental/Tamil Sangam MN.ttc"
FALLBACK = "/System/Library/Fonts/Supplemental/Arial Bold.ttf"
IDX = {"bold": 0, "demi": 2, "med": 5, "reg": 7, "heavy": 8}
_fonts = {}


def F(size, w="bold", text=""):
    """Avenir Next for Latin text; a Tamil font when the text has Tamil letters."""
    tamil = bool(re.search(r"[஀-௿]", text or ""))
    key = (size, w, tamil)
    if key not in _fonts:
        try:
            if tamil and os.path.exists(TAMIL):
                _fonts[key] = ImageFont.truetype(TAMIL, int(size * 0.9), index=1 if w in ("bold", "heavy", "demi") else 0)
            elif os.path.exists(AV):
                _fonts[key] = ImageFont.truetype(AV, size, index=IDX.get(w, 0))
            else:
                _fonts[key] = ImageFont.truetype(FALLBACK, size)
        except OSError:
            _fonts[key] = ImageFont.load_default()
    return _fonts[key]


BG1, BG2 = (10, 16, 38), (24, 14, 58)
CYAN, PINK, GOLD, GREEN, RED, WHITE, MUTED = (64, 214, 255), (255, 92, 168), (255, 200, 70), (70, 230, 150), (255, 86, 86), (245, 247, 255), (150, 160, 200)
VIOLET, ORANGE, SKY = (160, 120, 255), (255, 150, 80), (90, 200, 255)
PALETTE = [CYAN, PINK, GOLD, GREEN, VIOLET, ORANGE, SKY]
CARD = (30, 36, 80)


# ---------- helpers ----------
def clamp(x, a=0.0, b=1.0): return max(a, min(b, x))
def ease(x): x = clamp(x); return 1 - (1 - x) ** 3
def back(x): x = clamp(x); c = 1.7; return 1 + (c + 1) * (x - 1) ** 3 + c * (x - 1) ** 2
def prog(t, start, dur=0.6): return ease((t - start) / dur)
def mix(c1, c2, a): return tuple(int(c1[i] + (c2[i] - c1[i]) * a) for i in range(3))
def fade(col, a): return mix(BG1, col, clamp(a))


def base_image():
    img = Image.new("RGB", (W, FULL_H)); d = ImageDraw.Draw(img)
    for y in range(FULL_H): d.line([(0, y), (W, y)], fill=mix(BG1, BG2, y / FULL_H))
    return img


BASE = base_image()


def wrap(s, font, maxw):
    out, cur = [], ""
    for w in str(s).split():
        t = (cur + " " + w).strip()
        if font.getlength(t) <= maxw or not cur: cur = t
        else: out.append(cur); cur = w
    if cur: out.append(cur)
    return out


def fit(s, size, maxw, lines=2, w="heavy", min_size=34):
    """The biggest font (from size down) that fits s in maxw on at most `lines` lines."""
    while size > min_size:
        f = F(size, w, s)
        if len(wrap(s, f, maxw)) <= lines: return f, size
        size -= 4
    return F(min_size, w, s), min_size


def text_c(d, xy, s, font, fill, anchor="mm"):
    d.text(xy, str(s), font=font, fill=fill, anchor=anchor)


def text_fit(d, xy, s, size, maxw, fill, w="bold", anchor="lm"):
    f, _ = fit(s, size, maxw, 1, w, 22)
    text_c(d, xy, s, f, fill, anchor)


def kicker(d, t, t0, s, y=200, col=CYAN):
    if not s: return
    p = prog(t, t0, 0.5); txt = " ".join(str(s).upper())
    f, _ = fit(txt, 34, 960, 1, "demi", 20)
    text_c(d, (W // 2, y), txt, f, fade(col, p))
    wl = min(f.getlength(txt), 960) / 2 * p
    d.line([(W // 2 - wl, y + 34), (W // 2 + wl, y + 34)], fill=fade(col, p), width=4)


def title(d, t, t0, s, y=310, col=WHITE, size=84):
    if not s: return 0
    p = prog(t, t0, 0.7); f, sz = fit(s, size, 940, 2)
    lines = wrap(s, f, 940)
    for i, line in enumerate(lines):
        text_c(d, (W // 2, y + i * (sz + 14) + (1 - p) * 40), line, f, fade(col, p))
    return len(lines) * (sz + 14)


def ring(d, cx, cy, r, col, width=6, start=-90, frac=1.0):
    if frac > 0: d.arc([cx - r, cy - r, cx + r, cy + r], start, start + 360 * frac, fill=col, width=width)


def check(d, x, y, c, a, s=1.0):
    d.line([(x - 22 * s, y), (x - 6 * s, y + 18 * s), (x + 24 * s, y - 18 * s)], fill=fade(c, a), width=int(9 * s))


def cross(d, x, y, c, a, s=1.0):
    c = fade(c, a); k = 18 * s
    d.line([(x - k, y - k), (x + k, y + k)], fill=c, width=int(9 * s)); d.line([(x - k, y + k), (x + k, y - k)], fill=c, width=int(9 * s))


def person(d, x, y, c, a, s=1.0):
    c = fade(c, a); d.ellipse([x - 22 * s, y - 60 * s, x + 22 * s, y - 16 * s], fill=c); d.pieslice([x - 44 * s, y - 8 * s, x + 44 * s, y + 80 * s], 180, 360, fill=c)


def ic_bulb(d, x, y, c, a):
    c = fade(c, a); d.ellipse([x - 26, y - 34, x + 26, y + 16], outline=c, width=5); d.rectangle([x - 12, y + 18, x + 12, y + 30], fill=c)
def ic_gear(d, x, y, c, a):
    c = fade(c, a)
    for k in range(8):
        g = k * math.pi / 4; d.line([(x + 20 * math.cos(g), y + 20 * math.sin(g)), (x + 32 * math.cos(g), y + 32 * math.sin(g))], fill=c, width=8)
    d.ellipse([x - 22, y - 22, x + 22, y + 22], outline=c, width=6)
def ic_chart(d, x, y, c, a):
    c = fade(c, a)
    for i, hh in enumerate([20, 36, 52]): d.rectangle([x - 30 + i * 22, y + 28 - hh, x - 16 + i * 22, y + 28], fill=c)
def ic_box(d, x, y, c, a):
    c = fade(c, a); d.polygon([(x, y - 30), (x + 30, y - 14), (x + 30, y + 20), (x, y + 34), (x - 30, y + 20), (x - 30, y - 14)], outline=c, width=5)
    d.line([(x - 30, y - 14), (x, y + 2), (x + 30, y - 14)], fill=c, width=5); d.line([(x, y + 2), (x, y + 34)], fill=c, width=5)
def ic_star(d, x, y, c, a):
    c = fade(c, a); pts = []
    for k in range(10):
        r = 32 if k % 2 == 0 else 14; g = -math.pi / 2 + k * math.pi / 5; pts.append((x + r * math.cos(g), y + r * math.sin(g)))
    d.polygon(pts, fill=c)
ICONS = [ic_gear, ic_chart, ic_box, ic_star]


def at_of(item, default):
    try: return float(item.get("at", default))
    except (TypeError, ValueError): return default


def spread(n, s, e, lead=0.9, tail=0.6):
    """Default appear times for n items between a scene's start and end."""
    a, b = s + lead, max(s + lead + 0.1, e - tail - 0.5)
    return [a + (b - a) * i / max(1, n) for i in range(n)]


# ---------- scene templates ----------
def sc_hero(d, t, sc):
    s, e = sc["start"], sc["end"]
    kicker(d, t, s + 0.2, sc.get("kicker"))
    title(d, t, s + 0.5, sc.get("title"), 320, WHITE, 92)
    cx, cy = W // 2, 960; p = prog(t, s + 1.1, 1.0); pulse = 1 + 0.06 * math.sin(t * 3)
    for k in range(3):
        ring(d, cx, cy, (180 + k * 110) * p * pulse, fade(mix(CYAN, PINK, k / 2), p * (0.8 - k * 0.2)), 3)
    for k in range(12):
        g = k * math.pi / 6 + t * 0.25; rr = 400 * prog(t, s + 1.5 + k * 0.12, 0.7)
        if rr > 5:
            x, y = cx + rr * math.cos(g), cy + rr * math.sin(g)
            d.line([(cx, cy), (x, y)], fill=fade(CYAN, 0.35), width=2)
            d.ellipse([x - 14, y - 14, x + 14, y + 14], fill=PINK if k % 3 == 0 else CYAN)
    sz = back(prog(t, s + 0.9, 0.8)); r = 120 * sz
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=GOLD)
    if sz > 0.5: ic_bulb(d, cx, cy + 4, BG1, 1)
    if sc.get("sub"):
        p2 = prog(t, s + min(3.0, (e - s) * 0.5), 0.6); f, _ = fit(sc["sub"], 48, 940, 1, "med", 26)
        text_c(d, (W // 2, 1480 + (1 - p2) * 30), sc["sub"], f, fade(MUTED, p2))


def sc_cards(d, t, sc):
    s, e = sc["start"], sc["end"]; items = (sc.get("items") or [])[:4]
    kicker(d, t, s, sc.get("kicker"), col=PINK)
    title(d, t, s + 0.1, sc.get("title"), 320, WHITE, 88)
    times = spread(len(items), s, e)
    top = 700 if len(items) <= 3 else 640; gap = 260 if len(items) <= 3 else 225
    for i, it in enumerate(items):
        col = PALETTE[i % len(PALETTE)]; p = prog(t, at_of(it, times[i]), 0.5)
        if p <= 0: continue
        cx, cy, w, h = W // 2, top + i * gap, 880, 190
        sz = back(p); w2, h2 = w * sz / 2, h * sz / 2
        d.rounded_rectangle([cx - w2, cy - h2, cx + w2, cy + h2], radius=int(28 * sz), fill=fade(CARD, p), outline=fade(col, p), width=5)
        if sz > 0.6:
            a = clamp((sz - 0.6) / 0.4); ICONS[i % len(ICONS)](d, cx - w2 + 80, cy, col, a)
            text_fit(d, (cx - w2 + 150, cy), it.get("text", ""), 48, 700, fade(WHITE, a))


def sc_merge(d, t, sc):
    s, e = sc["start"], sc["end"]
    kicker(d, t, s, sc.get("kicker"), col=GOLD)
    title(d, t, s + 0.1, sc.get("title"), 300, WHITE, 78)
    n = int(clamp(int(sc.get("count") or 5), 2, 7)); cx, cy = W // 2, 1050
    mat = at_of(sc, s + (e - s) * 0.62); merge = prog(t, mat, 1.4)
    for i in range(n):
        g = -math.pi / 2 + i * 2 * math.pi / n; R = 330 * (1 - merge)
        x, y = cx + R * math.cos(g), cy + R * math.sin(g)
        ap = back(prog(t, s + 0.8 + i * 0.25, 0.45)); sz = 70 * ap * (1 - 0.3 * merge)
        if sz <= 1: continue
        d.rounded_rectangle([x - sz, y - sz, x + sz, y + sz], radius=18, fill=fade(PALETTE[i % 7], 0.85), outline=WHITE, width=3)
        if merge < 0.6 and sz > 30: text_c(d, (x, y), f"v{i + 1}", F(44, "heavy"), BG1)
    shown = sum(1 for i in range(n) if t >= s + 0.8 + i * 0.25)
    if shown: text_c(d, (W // 2, 1520), f"{shown} versions", F(64, "heavy"), fade(GOLD, prog(t, s + 0.8, 0.4) * (1 - merge)))
    if merge > 0:
        r = 190 * back(merge); ring(d, cx, cy, r, fade(CYAN, merge), 10)
        for k in range(16):
            g = k * math.pi / 8 + t; px, py = cx + r * math.cos(g), cy + r * math.sin(g)
            d.ellipse([px - 5, py - 5, px + 5, py + 5], fill=fade(WHITE, merge))
        if sc.get("result"):
            f, _ = fit(sc["result"], 68, 960, 1, "heavy", 30); text_c(d, (W // 2, 1440), sc["result"], f, fade(CYAN, prog(t, mat + 1.0, 0.5)))
        if sc.get("sub"):
            f, _ = fit(sc["sub"], 40, 960, 1, "med", 22); text_c(d, (W // 2, 1520), sc["sub"], f, fade(MUTED, prog(t, mat + 1.3, 0.5)))


def sc_orbit(d, t, sc):
    s, e = sc["start"], sc["end"]; items = (sc.get("items") or [])[:6]
    kicker(d, t, s + 0.2, sc.get("kicker"), col=CYAN)
    title(d, t, s + 0.8, sc.get("title"), 300, WHITE, 76)
    cx, cy = W // 2, 1050
    sz = back(prog(t, s + 0.5, 0.7)); r = 135 * sz
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(40, 48, 100), outline=MUTED, width=4)
    if sz > 0.5 and sc.get("center"):
        f, _ = fit(str(sc["center"]).upper(), 46, 220, 1, "heavy", 20); text_c(d, (cx, cy), str(sc["center"]).upper(), f, WHITE)
    times = spread(len(items), s + 0.6, e)
    for i, lab in enumerate(items):
        lab = lab.get("text", "") if isinstance(lab, dict) else str(lab)
        p = prog(t, times[i], 0.6)
        if p <= 0: continue
        col = PALETTE[i % len(PALETTE)]; g = -math.pi / 2 + i * 2 * math.pi / max(len(items), 1) + (t - s) * 0.12
        R = 330 * back(p); x, y = cx + R * math.cos(g), cy + R * math.sin(g)
        d.line([(cx + r * math.cos(g), cy + r * math.sin(g)), (x, y)], fill=fade(col, p * 0.5), width=3)
        f, _ = fit(lab, 36, 300, 1, "bold", 20); w = min(f.getlength(lab), 300) / 2 + 30
        x = clamp(x, w + 10, W - w - 10)
        d.rounded_rectangle([x - w, y - 38, x + w, y + 38], radius=38, fill=fade(col, p))
        text_c(d, (x, y), lab, f, BG1)


def sc_checklist(d, t, sc):
    s, e = sc["start"], sc["end"]; items = (sc.get("items") or [])[:4]
    kicker(d, t, s, sc.get("kicker"), col=GOLD)
    title(d, t, s + 0.3, sc.get("title"), 300, WHITE, 78)
    times = spread(len(items), s, e)
    for i, it in enumerate(items):
        p = prog(t, at_of(it, times[i]), 0.5); y = 650 + i * 230
        if p <= 0: continue
        ok = bool(it.get("ok", True)); col = GREEN if ok else RED; x0 = 100 - (1 - p) * 60
        d.rounded_rectangle([x0, y - 85, x0 + 880, y + 85], radius=26, fill=fade(CARD, p), outline=fade(col, p), width=4)
        cx = x0 + 90; rr = 48 * back(p)
        d.ellipse([cx - rr, y - rr, cx + rr, y + rr], fill=fade(col, p))
        (check if ok else cross)(d, cx, y, BG1, 1, 1.1)
        text_fit(d, (x0 + 175, y - 14 if it.get("note") else y), it.get("text", ""), 46, 680, fade(WHITE, p))
        if it.get("note"): text_fit(d, (x0 + 175, y + 34), it["note"], 30, 680, fade(col, p), "med")


def sc_counter(d, t, sc):
    s, e = sc["start"], sc["end"]
    kicker(d, t, s, sc.get("kicker"), col=GREEN)
    title(d, t, s + 0.3, sc.get("title"), 300, WHITE, 84)
    cx, cy, R = W // 2, 980, 300
    try: target = float(sc.get("value") or 0)
    except (TypeError, ValueError): target = 0
    at = at_of(sc, s + 1.0); p = ease((t - at) / 2.0)
    frac = clamp(target / 100) if sc.get("suffix", "") == "%" else 0.75
    ring(d, cx, cy, R, (44, 52, 100), 44)
    ring(d, cx, cy, R, mix(CYAN, GREEN, p), 44, frac=frac * p)
    v = target * p; dec = 0 if float(target).is_integer() else 1
    num = f"{sc.get('prefix', '')}{v:,.{dec}f}{sc.get('suffix', '')}"
    f, _ = fit(num, 190, 470, 1, "heavy", 60)
    text_c(d, (cx, cy - 10), num, f, fade(WHITE, prog(t, s + 0.6, 0.6)))
    if sc.get("label"):
        f, _ = fit(sc["label"], 42, 420, 1, "med", 22); text_c(d, (cx, cy + 120), sc["label"], f, MUTED)
    if sc.get("highlight"):
        hs = max(at + 2.6, s + (e - s) * 0.6); pv = prog(t, hs, 0.7)
        if pv > 0:
            sz = back(pv)
            d.rounded_rectangle([140, 1400 - 70 * sz, 940, 1400 + 70 * sz], radius=30, fill=fade(GOLD, pv))
            if sz > 0.6:
                f, _ = fit(sc["highlight"], 56, 740, 1, "heavy", 26); text_c(d, (W // 2, 1400), sc["highlight"], f, BG1)
            for k in range(14):
                g = k * 2 * math.pi / 14; rr = 180 + 260 * clamp((t - hs) / 1.5); a = 1 - clamp((t - hs - 1.0) / 1.0)
                if a > 0:
                    x, y = W // 2 + rr * math.cos(g) * 1.6, 1400 + rr * math.sin(g) * 0.5
                    d.ellipse([x - 9, y - 9, x + 9, y + 9], fill=fade(GOLD, a * pv))


def sc_speed(d, t, sc):
    s, e = sc["start"], sc["end"]
    kicker(d, t, s, sc.get("kicker"), col=PINK)
    title(d, t, s + 0.4, sc.get("title"), 300, WHITE, 78)
    cy = 1050
    for k in range(18):
        y = 760 + k * 34; L = 120 + (k * 53) % 260; x = (W + 300) - ((t * 1400 + k * 237) % (W + 600))
        d.line([(x, y), (x + L, y)], fill=fade(mix(CYAN, PINK, (k % 6) / 5), 0.55 * prog(t, s + 0.3, 0.6)), width=6)
    p = prog(t, s + 1.2, 0.6); x = W // 2 - (1 - p) * 500
    person(d, x - 120, cy + 10, PINK, p, 1.8)
    bx = x + 140; c = fade(CYAN, p)
    d.polygon([(bx - 90, cy - 60), (bx, cy - 120), (bx + 90, cy - 60)], fill=c)
    for i in range(4): d.rectangle([bx - 75 + i * 45, cy - 50, bx - 55 + i * 45, cy + 60], fill=c)
    d.rectangle([bx - 95, cy + 65, bx + 95, cy + 85], fill=c)
    if sc.get("sub"):
        f, _ = fit(sc["sub"], 46, 940, 1, "med", 24); text_c(d, (W // 2, 1440), sc["sub"], f, fade(MUTED, prog(t, s + 2.0, 0.6)))


def shield(d, x, y, sz, col, a):
    d.polygon([(x, y - 90 * sz), (x + 80 * sz, y - 60 * sz), (x + 70 * sz, y + 30 * sz), (x, y + 95 * sz), (x - 70 * sz, y + 30 * sz), (x - 80 * sz, y - 60 * sz)], fill=fade(col, a))


def sc_features(d, t, sc):
    s, e = sc["start"], sc["end"]; items = (sc.get("items") or [])[:2]
    kicker(d, t, s, sc.get("kicker"), col=CYAN)
    if sc.get("title") and not items: title(d, t, s + 0.3, sc.get("title"), 320)
    times = spread(len(items) + (1 if sc.get("footer") else 0), s, e)
    for i, it in enumerate(items):
        st = at_of(it, times[i]); p = prog(t, st, 0.5); y = 640 + i * 360
        if p <= 0: continue
        col = RED if i == 0 else GREEN
        d.rounded_rectangle([90, y - 150, 990, y + 150], radius=34, fill=fade(CARD, p), outline=fade(col, p), width=5)
        done = t > st + 2.2
        if i == 0:
            shield(d, 230, y, 0.95 * back(p), col, p)
            if done: check(d, 230, y, WHITE, 1, 1.4)
            else: text_c(d, (230, y), "!", F(110, "heavy"), WHITE)
        else:
            ring(d, 230, y, 80, fade((50, 60, 110), p), 14); ring(d, 230, y, 80, fade(col, p), 14, frac=clamp((t - st) / 2.2))
            person(d, 230, y + 10, col, p, 0.75)
        text_fit(d, (350, y - 40), it.get("title", ""), 54, 600, fade(WHITE, p), "heavy")
        if it.get("sub"): text_fit(d, (350, y + 25), it["sub"], 34, 600, fade(MUTED, p), "med")
        tag = (it.get("done") or "DONE") if done else "working…"
        text_fit(d, (350, y + 75), str(tag).upper() if done else tag, 34, 600, fade(GREEN if done else GOLD, p))
    if sc.get("footer"):
        p3 = prog(t, at_of(sc, times[-1]) if "footerAt" not in sc else float(sc["footerAt"]), 0.7); y3 = 640 + len(items) * 360 + 20
        if p3 > 0:
            sz = back(p3)
            d.rounded_rectangle([W // 2 - 450 * sz, y3 - 90, W // 2 + 450 * sz, y3 + 90], radius=90, fill=fade(GOLD, p3))
            if sz > 0.6:
                f, _ = fit(sc["footer"], 64, 820, 1, "heavy", 26); text_c(d, (W // 2, y3), sc["footer"], f, BG1)
            for xx in (300, 780): d.line([(xx, y3 - 210), (xx, y3 - 90)], fill=fade(GOLD, p3 * 0.6), width=8)


# ---------- event data: headshots, the session intro, name straps ----------
_photos = {}
def headshot(path, r):
    """A round headshot of radius r (cached): the top-centred square of the picture."""
    key = (path, r)
    if key not in _photos:
        try:
            im = Image.open(path).convert("RGB"); w, h = im.size; sq = min(w, h)
            im = im.crop(((w - sq) // 2, 0, (w - sq) // 2 + sq, sq)).resize((2 * r, 2 * r), Image.LANCZOS)
            m = Image.new("L", (2 * r * 4, 2 * r * 4), 0); ImageDraw.Draw(m).ellipse([0, 0, 8 * r - 1, 8 * r - 1], fill=255)
            _photos[key] = (im, m.resize((2 * r, 2 * r), Image.LANCZOS))
        except Exception:
            _photos[key] = None
    return _photos[key]


def initials(name):
    return "".join(w[0] for w in str(name).split()[:2]).upper()


def face(d, cx, cy, r, path, name, col, a):
    """A headshot in a coloured ring (or the person's initials when there is no photo), faded in by a."""
    if a <= 0: return
    d.ellipse([cx - r - 7, cy - r - 7, cx + r + 7, cy + r + 7], fill=fade(col, a))
    hs = headshot(path, r) if path else None
    if hs:
        im, m = hs
        if a < 1: m = m.point(lambda v: int(v * a))
        d._image.paste(im, (int(cx - r), int(cy - r)), m)
    else:
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=fade(CARD, a))
        text_c(d, (cx, cy), initials(name), F(int(r * 0.8), "heavy"), fade(WHITE, a))


_logos = {}
def logo_img(path, maxw, maxh):
    """A logo (RGBA, cached) scaled to fit maxw x maxh."""
    key = (path, maxw, maxh)
    if key not in _logos:
        try:
            im = Image.open(path).convert("RGBA"); im.thumbnail((maxw, maxh), Image.LANCZOS); _logos[key] = im
        except Exception:
            _logos[key] = None
    return _logos[key]


_dark = {}
def is_dark(path, lg):
    """Is the logo mostly dark (it would vanish on the navy background)?"""
    if path not in _dark:
        px = [p for p in lg.getdata() if p[3] > 128]
        lum = sum(0.3 * r + 0.59 * g + 0.11 * b for r, g, b, _ in px) / max(1, len(px))
        _dark[path] = lum < 90
    return _dark[path]


def paste_logo(img, path, cx, cy, maxw, maxh, a=1.0, anchor="c"):
    lg = logo_img(path, maxw, maxh) if path else None
    if not lg or a <= 0: return
    x = int(cx - lg.width / 2) if anchor == "c" else int(cx)
    y = int(cy - lg.height / 2)
    if is_dark(path, lg):  # a white plate behind a dark logo
        pad = 14; d = ImageDraw.Draw(img)
        d.rounded_rectangle([x - pad, y - pad, x + lg.width + pad, y + lg.height + pad], radius=16, fill=mix(BG1, WHITE, a))
    if a < 1:
        lg = lg.copy(); lg.putalpha(lg.getchannel("A").point(lambda v: int(v * a)))
    img.paste(lg, (x, y), lg)


LOGOS = {}


def sc_session(d, t, sc):
    s, e = sc["start"], sc["end"]; people = (sc.get("items") or [])[:6]
    if not people:  # without the speakers: the logo, date and session title in the middle
        y = 640
        if LOGOS.get("event"):
            paste_logo(d._image, LOGOS["event"], W // 2, y, 520, 150, prog(t, s, 0.6)); y += 170
        kicker(d, t, s + 0.1, sc.get("kicker"), y, GOLD); y += 120
        f, sz = fit(sc.get("title") or "", 80, 940, 3, "heavy", 40); lines = wrap(sc.get("title") or "", f, 940)[:3]
        p = prog(t, s + 0.3, 0.7)
        for i, line in enumerate(lines):
            text_c(d, (W // 2, y + i * (sz + 12) + (1 - p) * 40), line, f, fade(WHITE, p))
        if sc.get("sub"):
            fs, _ = fit(sc["sub"], 36, 940, 1, "med", 20)
            text_c(d, (W // 2, y + len(lines) * (sz + 12) + 60), sc["sub"], fs, fade(MUTED, prog(t, s + 0.9, 0.6)))
        return
    if LOGOS.get("event"):
        paste_logo(d._image, LOGOS["event"], W // 2, 300, 460, 130, prog(t, s, 0.6))
        kicker(d, t, s + 0.1, sc.get("kicker"), 420, GOLD)
        f, sz = fit(sc.get("title") or "", 70, 940, 3, "heavy", 40); lines = wrap(sc.get("title") or "", f, 940)[:3]
        p = prog(t, s + 0.3, 0.7)
        for i, line in enumerate(lines):
            text_c(d, (W // 2, 520 + i * (sz + 12) + (1 - p) * 40), line, f, fade(WHITE, p))
        return session_people(d, t, sc, people, 960, 330)
    kicker(d, t, s + 0.1, sc.get("kicker"), 230, GOLD)
    f, sz = fit(sc.get("title") or "", 74, 940, 3, "heavy", 40); lines = wrap(sc.get("title") or "", f, 940)[:3]
    p = prog(t, s + 0.3, 0.7)
    for i, line in enumerate(lines):
        text_c(d, (W // 2, 340 + i * (sz + 12) + (1 - p) * 40), line, f, fade(WHITE, p))
    session_people(d, t, sc, people, 820 if len(people) <= 3 else 760, 380)


def session_people(d, t, sc, people, top, gap):
    s = sc["start"]; n = len(people)
    rows = [people] if n <= 3 else [people[: (n + 1) // 2], people[(n + 1) // 2:]]
    r = (112 if n <= 3 else 96) if gap >= 380 else (100 if n <= 3 else 84)
    k = 0
    for ri, row in enumerate(rows):
        step = W / (len(row) + 1)
        for ci, it in enumerate(row):
            cx, cy = step * (ci + 1), top + ri * gap; col = PALETTE[k % len(PALETTE)]
            a = prog(t, it.get("at") or (s + 0.8 + k * 0.25), 0.5); k += 1
            sc2 = back(a); rr = max(1, int(r * (0.6 + 0.4 * sc2)))
            face(d, cx, cy, rr, it.get("photo"), it.get("text"), col, a)
            if a > 0:
                maxw = int(step * 0.95)
                fn, _ = fit(it.get("text", ""), 38, maxw, 1, "demi", 22); text_c(d, (cx, cy + r + 46), it.get("text", ""), fn, fade(WHITE, a))
                if it.get("sub"):
                    fo, _ = fit(it["sub"], 28, maxw, 1, "med", 18); text_c(d, (cx, cy + r + 86), it["sub"], fo, fade(col, a))
    if sc.get("sub"):
        p2 = prog(t, s + 1.6, 0.6); fs, _ = fit(sc["sub"], 36, 940, 1, "med", 20)
        text_c(d, (W // 2, 1560), sc["sub"], fs, fade(MUTED, p2))


STRAPS = []


def name_strap(d, t, sc, cy=1600, k=1.0):
    """Who is talking: a headshot, their name and organisation (k scales it), centred on cy.
    With the job's "straps" (who speaks when) it follows the voice; else the scene's speaker."""
    if STRAPS:
        cur = next((x for x in STRAPS if x["t0"] - 0.05 <= t < x["t1"]), None)
        if not cur or not cur.get("name") or (sc or {}).get("type") == "session": return
        sc = {"start": cur["t0"] - 0.6 if cur["t0"] < 0.3 else cur["t0"] - 0.3, "speaker": cur}
    sp = (sc or {}).get("speaker") or {}
    if not sp.get("name"): return
    a = prog(t, sc["start"] + 0.6, 0.5)
    if a <= 0: return
    fn = F(int(40 * k), "demi"); fo = F(int(30 * k), "med")
    tw = max(fn.getlength(sp["name"]), fo.getlength(sp.get("org") or ""))
    tw = min(tw, 760 * k); r = int(40 * k); h = int(96 * k); w = 2 * r + 34 * k + tw + 40 * k
    x0 = (W - w) / 2 + (1 - a) * -40
    d.rounded_rectangle([x0, cy - h / 2, x0 + w, cy + h / 2], radius=h // 2, fill=fade((0, 0, 0), a), outline=fade(CYAN, a), width=3)
    face(d, x0 + 8 * k + r, cy, r, sp.get("photo"), sp["name"], CYAN, a)
    tx = x0 + 2 * r + 34 * k
    text_fit(d, (tx, cy - 18 * k), sp["name"], int(40 * k), int(760 * k), fade(WHITE, a), "demi")
    if sp.get("org"): text_fit(d, (tx, cy + 22 * k), sp["org"], int(30 * k), int(760 * k), fade(CYAN, a), "med")


# ---------- live scenes: built from what is said ----------
# More icons, drawn at any size (s = 1 is about 70 px across).
def _ic(fn):
    def draw(d, x, y, c, a, s=1.0): fn(d, x, y, fade(c, a), s)
    return draw
def _shield(d, x, y, c, s):
    d.polygon([(x, y - 34 * s), (x + 30 * s, y - 22 * s), (x + 26 * s, y + 12 * s), (x, y + 36 * s), (x - 26 * s, y + 12 * s), (x - 30 * s, y - 22 * s)], outline=c, width=int(6 * s))
def _lock(d, x, y, c, s):
    d.rounded_rectangle([x - 26 * s, y - 6 * s, x + 26 * s, y + 32 * s], radius=int(6 * s), fill=c); d.arc([x - 17 * s, y - 36 * s, x + 17 * s, y + 4 * s], 180, 360, fill=c, width=int(7 * s))
def _wallet(d, x, y, c, s):
    d.rounded_rectangle([x - 32 * s, y - 22 * s, x + 32 * s, y + 26 * s], radius=int(8 * s), outline=c, width=int(6 * s)); d.ellipse([x + 10 * s, y - 2 * s, x + 22 * s, y + 10 * s], fill=c)
def _card(d, x, y, c, s):
    d.rounded_rectangle([x - 34 * s, y - 22 * s, x + 34 * s, y + 22 * s], radius=int(6 * s), outline=c, width=int(5 * s)); d.rectangle([x - 34 * s, y - 10 * s, x + 34 * s, y - 2 * s], fill=c)
def _cart(d, x, y, c, s):
    d.line([(x - 36 * s, y - 26 * s), (x - 24 * s, y - 26 * s), (x - 14 * s, y + 14 * s), (x + 26 * s, y + 14 * s), (x + 32 * s, y - 14 * s), (x - 20 * s, y - 14 * s)], fill=c, width=int(6 * s), joint="curve")
    for k in (-8, 20): d.ellipse([x + (k - 6) * s, y + 22 * s, x + (k + 6) * s, y + 34 * s], fill=c)
def _coin(d, x, y, c, s):
    d.ellipse([x - 30 * s, y - 30 * s, x + 30 * s, y + 30 * s], outline=c, width=int(6 * s)); text_c(d, (x, y), "$", F(int(40 * s), "heavy"), c)
def _globe(d, x, y, c, s):
    r = 32 * s; w = int(5 * s); d.ellipse([x - r, y - r, x + r, y + r], outline=c, width=w); d.ellipse([x - r * 0.45, y - r, x + r * 0.45, y + r], outline=c, width=w); d.line([(x - r, y), (x + r, y)], fill=c, width=w)
def _bolt(d, x, y, c, s):
    d.polygon([(x + 6 * s, y - 36 * s), (x - 22 * s, y + 6 * s), (x - 2 * s, y + 6 * s), (x - 8 * s, y + 36 * s), (x + 22 * s, y - 6 * s), (x + 2 * s, y - 6 * s)], fill=c)
def _people(d, x, y, c, s):
    for dx, k in ((-20, 0.8), (20, 0.8), (0, 1.0)): person(d, x + dx * s, y + 6 * s, c, 1, 0.45 * s * k)
def _chat(d, x, y, c, s):
    d.rounded_rectangle([x - 34 * s, y - 26 * s, x + 34 * s, y + 16 * s], radius=int(12 * s), outline=c, width=int(6 * s)); d.polygon([(x - 14 * s, y + 14 * s), (x - 22 * s, y + 32 * s), (x + 2 * s, y + 14 * s)], fill=c)
def _clock(d, x, y, c, s):
    r = 32 * s; d.ellipse([x - r, y - r, x + r, y + r], outline=c, width=int(6 * s)); d.line([(x, y), (x, y - 20 * s)], fill=c, width=int(6 * s)); d.line([(x, y), (x + 14 * s, y + 8 * s)], fill=c, width=int(6 * s))
def _heart(d, x, y, c, s):
    d.ellipse([x - 32 * s, y - 26 * s, x + 2 * s, y + 6 * s], fill=c); d.ellipse([x - 2 * s, y - 26 * s, x + 32 * s, y + 6 * s], fill=c); d.polygon([(x - 31 * s, y - 4 * s), (x + 31 * s, y - 4 * s), (x, y + 32 * s)], fill=c)
def _check(d, x, y, c, s):
    d.line([(x - 26 * s, y), (x - 6 * s, y + 20 * s), (x + 28 * s, y - 22 * s)], fill=c, width=int(10 * s), joint="curve")
def _warn(d, x, y, c, s):
    d.polygon([(x, y - 34 * s), (x + 36 * s, y + 28 * s), (x - 36 * s, y + 28 * s)], outline=c, width=int(6 * s)); d.line([(x, y - 10 * s), (x, y + 8 * s)], fill=c, width=int(6 * s)); d.ellipse([x - 4 * s, y + 14 * s, x + 4 * s, y + 22 * s], fill=c)
def _rocket(d, x, y, c, s):
    d.ellipse([x - 14 * s, y - 36 * s, x + 14 * s, y + 22 * s], fill=c); d.polygon([(x - 14 * s, y + 4 * s), (x - 28 * s, y + 28 * s), (x - 8 * s, y + 20 * s)], fill=c); d.polygon([(x + 14 * s, y + 4 * s), (x + 28 * s, y + 28 * s), (x + 8 * s, y + 20 * s)], fill=c)
def _target(d, x, y, c, s):
    for r in (32, 20, 8): d.ellipse([x - r * s, y - r * s, x + r * s, y + r * s], outline=c, width=int(5 * s))
BEAT_ICONS = {"bulb": lambda d, x, y, c, a, s=1: ic_bulb(d, x, y, c, a), "gear": lambda d, x, y, c, a, s=1: ic_gear(d, x, y, c, a),
              "chart": lambda d, x, y, c, a, s=1: ic_chart(d, x, y, c, a), "box": lambda d, x, y, c, a, s=1: ic_box(d, x, y, c, a),
              "star": lambda d, x, y, c, a, s=1: ic_star(d, x, y, c, a), "person": lambda d, x, y, c, a, s=1: person(d, x, y + 8 * s, c, a, 0.6 * s),
              "shield": _ic(_shield), "lock": _ic(_lock), "wallet": _ic(_wallet), "card": _ic(_card), "cart": _ic(_cart), "coin": _ic(_coin),
              "globe": _ic(_globe), "bolt": _ic(_bolt), "people": _ic(_people), "chat": _ic(_chat), "clock": _ic(_clock), "heart": _ic(_heart),
              "check": _ic(_check), "warn": _ic(_warn), "rocket": _ic(_rocket), "target": _ic(_target)}


def beat_icon(d, name, x, y, col, a, s=1.0):
    BEAT_ICONS.get(name or "", BEAT_ICONS["star"])(d, x, y, col, a, s)


# how tall each kind of beat is (at full size)
BEAT_H = {"word": 190, "stat": 300, "list": 140, "quote": 250, "vs": 230, "icon": 250}


def live_layout(sc, t, top=470, bottom=1500, gap=46):
    """Where each beat is at time t: they come in on their word, push the others up and make room
    (the newest is big, the older ones shrink), and the oldest leave when there is no more room."""
    beats = sc.get("beats") or []
    n = len(beats)
    # which beat pushes which out: for each new beat, the oldest that no longer fit
    gone_at = [None] * n; first = 0
    for k in range(n):
        while True:
            h = sum(BEAT_H[beats[i]["kind"]] * (1.0 if i == k else 0.72) + gap for i in range(first, k + 1)) - gap
            if h <= bottom - top or first >= k: break
            gone_at[first] = beats[k]["at"]; first += 1
    rows = []
    for i, b in enumerate(beats):
        come = prog(t, b["at"], 0.45)
        if come <= 0: continue
        go = prog(t, gone_at[i], 0.45) if gone_at[i] is not None else 0
        w = come * (1 - go)
        if w <= 0.01: continue
        nxt = beats[i + 1]["at"] if i + 1 < n else None
        sz = 1 - 0.28 * (prog(t, nxt, 0.5) if nxt is not None else 0)
        rows.append((b, w, sz, i, come))
    total = sum(BEAT_H[b["kind"]] * sz * w + gap * w for b, w, sz, _, _ in rows) - gap
    y = top + max(0, (bottom - top - total) / 2)  # the block stays centred as it grows
    out = []
    for b, w, sz, i, come in rows:
        h = BEAT_H[b["kind"]] * sz
        out.append((b, y + h * w / 2, sz, w, i, come))
        y += h * w + gap * w
    return out


def draw_beat(d, t, b, cy, sz, a, i, come):
    col = PALETTE[i % len(PALETTE)]; kind = b.get("kind"); txt = b.get("text") or ""
    pop = back(come) if come < 1 else 1.0
    k = sz * (0.85 + 0.15 * pop)
    if kind == "stat":
        v = float(b.get("value") or 0); shown = v * ease((t - b["at"]) / 0.9)
        num = (f"{shown:,.0f}" if abs(v) >= 100 or float(v).is_integer() else f"{shown:.1f}")
        s = f'{b.get("prefix") or ""}{num}{b.get("suffix") or ""}'
        f, _ = fit(s, int(180 * k), 960, 1, "heavy", 60); text_c(d, (W // 2, cy - 30 * k), s, f, fade(GOLD, a))
        if txt: f2, _ = fit(txt.upper(), int(44 * k), 900, 1, "demi", 22); text_c(d, (W // 2, cy + 88 * k), txt.upper(), f2, fade(WHITE, a))
    elif kind == "list":
        w = 880 * k; h = 118 * k; x0 = W // 2 - w / 2
        d.rounded_rectangle([x0, cy - h / 2, x0 + w, cy + h / 2], radius=int(26 * k), fill=fade(CARD, a), outline=fade(col, a), width=4)
        d.ellipse([x0 + 22 * k, cy - 38 * k, x0 + 98 * k, cy + 38 * k], fill=fade(col, a * 0.25))
        beat_icon(d, b.get("icon") or "check", x0 + 60 * k, cy, col, a, 0.7 * k)
        f, _ = fit(txt, int(56 * k), w - 160 * k, 1, "bold", 24); d.text((x0 + 128 * k, cy), txt, font=f, fill=fade(WHITE, a), anchor="lm")
    elif kind == "quote":
        f, sz2 = fit(txt, int(64 * k), 900, 3, "demi", 30); lines = wrap(txt, f, 900)[:3]
        hh = len(lines) * (sz2 + 10); y0 = cy - hh / 2 + sz2 / 2
        text_c(d, (W // 2 - 470 * k, cy - hh / 2 - 10), "“", F(int(150 * k), "heavy"), fade(col, a))
        for j, line in enumerate(lines): text_c(d, (W // 2, y0 + j * (sz2 + 10)), line, f, fade(WHITE, a))
        d.line([(W // 2 - 120 * k * a, cy + hh / 2 + 18), (W // 2 + 120 * k * a, cy + hh / 2 + 18)], fill=fade(col, a), width=4)
    elif kind == "vs":
        bw = 400 * k; h = 170 * k; gapx = 70 * k
        for side, (s, c) in enumerate(((txt, CYAN), (b.get("sub") or "", PINK))):
            x0 = W // 2 - gapx / 2 - bw if side == 0 else W // 2 + gapx / 2
            p2 = prog(t, b["at"] + side * 0.35, 0.45) * a
            if p2 <= 0: continue
            d.rounded_rectangle([x0, cy - h / 2, x0 + bw, cy + h / 2], radius=int(28 * k), fill=fade(CARD, p2), outline=fade(c, p2), width=5)
            f, _ = fit(s, int(58 * k), bw - 40, 2, "heavy", 26)
            for j, line in enumerate(wrap(s, f, bw - 40)[:2]):
                n = len(wrap(s, f, bw - 40)[:2]); text_c(d, (x0 + bw / 2, cy + (j - (n - 1) / 2) * f.size * 1.1), line, f, fade(WHITE, p2))
        d.ellipse([W // 2 - 44 * k, cy - 44 * k, W // 2 + 44 * k, cy + 44 * k], fill=fade(GOLD, a)); text_c(d, (W // 2, cy), "VS", F(int(34 * k), "heavy"), BG1)
    elif kind == "icon":
        r = 92 * k; cyc = cy - 40 * k; pulse = 1 + 0.04 * math.sin((t - b["at"]) * 4)
        d.ellipse([W // 2 - r * pulse, cyc - r * pulse, W // 2 + r * pulse, cyc + r * pulse], fill=fade(col, a))
        beat_icon(d, b.get("icon"), W // 2, cyc, BG1, 1 if a > 0.5 else a, 1.25 * k)
        f, _ = fit(txt, int(54 * k), 900, 1, "heavy", 24); text_c(d, (W // 2, cy + 92 * k), txt, f, fade(WHITE, a))
    else:  # word: the key word, big, with a line drawn under it as it is said
        f, sz2 = fit(txt, int(110 * k), 960, 2, "heavy", 40); lines = wrap(txt, f, 960)[:2]
        sub = b.get("sub") or ""
        hh = len(lines) * (sz2 + 8); y0 = cy - (hh + (50 if sub else 0)) / 2 + sz2 / 2
        for j, line in enumerate(lines): text_c(d, (W // 2, y0 + j * (sz2 + 8)), line, f, fade(col if j == 0 and i % 2 == 0 else WHITE, a))
        wl = min(f.getlength(lines[0] if lines else ""), 960) / 2 * ease((t - b["at"]) / 0.6)
        d.line([(W // 2 - wl, y0 + hh - sz2 / 2 + 6), (W // 2 + wl, y0 + hh - sz2 / 2 + 6)], fill=fade(col, a), width=6)
        if sub:
            f2, _ = fit(sub, int(42 * k), 900, 1, "med", 22); text_c(d, (W // 2, y0 + hh - sz2 / 2 + 48), sub, f2, fade(MUTED, a))


def sc_live(d, t, sc):
    s = sc["start"]
    # a few dots drifting behind, a different pattern in every scene
    seed = int(s * 7) % 97
    for k in range(14):
        g = (seed * 0.37 + k * 2.39); x = (W / 2 + math.cos(g) * (300 + (k * 53) % 260) + math.sin(t * 0.3 + k) * 30)
        y = 960 + math.sin(g * 1.3) * 640 + math.cos(t * 0.25 + k) * 26
        r = 3 + (k % 3) * 2; d.ellipse([x - r, y - r, x + r, y + r], fill=fade(PALETTE[(k + seed) % len(PALETTE)], 0.35 * prog(t, s + k * 0.05, 0.8)))
    kicker(d, t, s + 0.1, sc.get("kicker"), 230, PINK)
    title(d, t, s + 0.2, sc.get("title"), 330 if sc.get("kicker") else 290, WHITE, 78)
    for b, cy, sz, a, i, come in live_layout(sc, t):
        draw_beat(d, t, b, cy, sz, a, i, come)


# ---------- slides: a presentation, one slide per point ----------
# Each slide has a layout (hero, bullets, options, bar, donut, stats, compare, analysis, icons, steps,
# quote) and items that build in one by one, each at the second its words are said.
def _bulb(d, x, y, c, s):
    d.ellipse([x - 26 * s, y - 34 * s, x + 26 * s, y + 16 * s], outline=c, width=int(5 * s)); d.rectangle([x - 12 * s, y + 18 * s, x + 12 * s, y + 30 * s], fill=c)
def _gear(d, x, y, c, s):
    for k in range(8):
        g = k * math.pi / 4; d.line([(x + 20 * s * math.cos(g), y + 20 * s * math.sin(g)), (x + 32 * s * math.cos(g), y + 32 * s * math.sin(g))], fill=c, width=int(8 * s))
    d.ellipse([x - 22 * s, y - 22 * s, x + 22 * s, y + 22 * s], outline=c, width=int(6 * s))
def _chart(d, x, y, c, s):
    for i, hh in enumerate([20, 36, 52]): d.rectangle([x + (-30 + i * 22) * s, y + (28 - hh) * s, x + (-16 + i * 22) * s, y + 28 * s], fill=c)
def _box(d, x, y, c, s):
    w = int(5 * s); d.polygon([(x, y - 30 * s), (x + 30 * s, y - 14 * s), (x + 30 * s, y + 20 * s), (x, y + 34 * s), (x - 30 * s, y + 20 * s), (x - 30 * s, y - 14 * s)], outline=c, width=w)
    d.line([(x - 30 * s, y - 14 * s), (x, y + 2 * s), (x + 30 * s, y - 14 * s)], fill=c, width=w); d.line([(x, y + 2 * s), (x, y + 34 * s)], fill=c, width=w)
def _star(d, x, y, c, s):
    pts = []
    for k in range(10):
        r = (32 if k % 2 == 0 else 14) * s; g = -math.pi / 2 + k * math.pi / 5; pts.append((x + r * math.cos(g), y + r * math.sin(g)))
    d.polygon(pts, fill=c)
def _person(d, x, y, c, s):
    d.ellipse([x - 16 * s, y - 34 * s, x + 16 * s, y - 2 * s], fill=c); d.pieslice([x - 32 * s, y + 2 * s, x + 32 * s, y + 66 * s], 180, 360, fill=c)
for _k, _f in {"bulb": _bulb, "gear": _gear, "chart": _chart, "box": _box, "star": _star, "person": _person}.items(): BEAT_ICONS[_k] = _ic(_f)


def _slide_bg(k):
    """A slide background: the gradient with two soft glows of colour, placed differently per slide."""
    from PIL import ImageFilter
    img = BASE.copy(); glow = Image.new("RGB", (W // 4, FULL_H // 4), (0, 0, 0)); g = ImageDraw.Draw(glow)
    spots = [((0.1, 0.12), (0.9, 0.85)), ((0.92, 0.1), (0.05, 0.8)), ((0.5, 0.05), (0.85, 0.9)), ((0.05, 0.45), (0.95, 0.55))][k % 4]
    cols = [(CYAN, VIOLET), (PINK, SKY), (VIOLET, GOLD), (SKY, PINK)][k % 4]
    for (fx, fy), col in zip(spots, cols):
        cx, cy, r = fx * W / 4, fy * FULL_H / 4, 70
        g.ellipse([cx - r, cy - r, cx + r, cy + r], fill=tuple(int(v * 0.32) for v in col))
    glow = glow.filter(ImageFilter.GaussianBlur(40)).resize((W, FULL_H), Image.BILINEAR)
    from PIL import ImageChops
    return ImageChops.add(img, glow)


SLIDE_BG = []
X0, X1 = 80, 1000


def badge(d, x, y, r, col, icon, a, pop=1.0):
    """A round icon badge: a soft ring, a filled circle, the icon on it."""
    if a <= 0: return
    rr = r * pop
    d.ellipse([x - rr - 10, y - rr - 10, x + rr + 10, y + rr + 10], fill=fade(mix(BG1, col, 0.3), a))
    d.ellipse([x - rr, y - rr, x + rr, y + rr], fill=fade(col, a))
    if pop > 0.6: beat_icon(d, icon or "star", x, y, BG1, 1 if a > 0.6 else a, r / 46 * pop)


def text_l(d, xy, s, size, maxw, fill, w="bold", lines=1, min_size=24, gap=8):
    """Left-aligned text, the biggest that fits in `lines` lines; returns its height."""
    if not s: return 0
    f, sz = fit(s, size, maxw, lines, w, min_size); ls = wrap(s, f, maxw)[:lines]
    for i, line in enumerate(ls): d.text((xy[0], xy[1] + i * (sz + gap)), line, font=f, fill=fill, anchor="lm")
    return len(ls) * (sz + gap)


def item_times(sc, n):
    items = sc.get("items") or []
    dflt = spread(n, sc["start"], sc["end"])
    return [at_of(items[i], dflt[i]) if i < len(items) and items[i].get("at") is not None else dflt[i] for i in range(n)]


def count_up(v, t, t0, dur=0.9):
    shown = float(v) * ease((t - t0) / dur)
    return f"{shown:,.0f}" if abs(float(v)) >= 100 or float(v).is_integer() else f"{shown:.1f}"


AVOID = {}


def slide_chrome(d, t, sc):
    """The kicker chip, the slide's number, its title (left, wiped in) and a line under it, kept
    clear of the speaker's picture when it sits in the top band."""
    s = sc["start"]
    x0, x1 = X0, X1
    if AVOID and AVOID["y"] < 560 and AVOID["y"] + AVOID["h"] > 200:
        if AVOID["x"] + AVOID["w"] / 2 > W / 2: x1 = min(X1, AVOID["x"] - 30)
        else: x0 = max(X0, AVOID["x"] + AVOID["w"] + 30)
    k = (sc.get("kicker") or "").upper()
    if k:
        a = prog(t, s, 0.4); f = F(28, "demi", k); w = f.getlength(k) + 44
        d.rounded_rectangle([x0, 212, x0 + w, 262], radius=25, fill=fade(mix(BG1, PINK, 0.25), a), outline=fade(PINK, a), width=2)
        d.text((x0 + 22, 237), k, font=f, fill=fade(WHITE, a), anchor="lm")
    if sc.get("_n"):
        f = F(28, "demi"); d.text((x1, 237), f'{sc["_i"]:02d} / {sc["_n"]:02d}', font=f, fill=fade(MUTED, prog(t, s, 0.4)), anchor="rm")
    if sc.get("layout") in ("hero", "quote"): return 560
    a = prog(t, s + 0.1, 0.55); h = 0
    if sc.get("title"):
        h = text_l(d, (x0 - (1 - a) * 50, 330), sc["title"], 76, x1 - x0, fade(WHITE, a), "heavy", 3 if x1 - x0 < 700 else 2, 40, 10)
        d.rounded_rectangle([x0, 330 + h - 10, x0 + 140 * prog(t, s + 0.35, 0.6), 330 + h - 2], radius=4, fill=CYAN)
    if sc.get("sub"):
        text_l(d, (x0, 330 + max(190, h + 20)), sc["sub"], 40, x1 - x0, fade(MUTED, prog(t, s + 0.4, 0.6)), "med", 1); h = max(190, h + 20) + 60
    return max(560, 330 + h + 50)  # where the slide's content can start


def ly_hero(d, t, sc, y0, y1):
    s, e = sc["start"], sc["end"]; cx, cy = W // 2, 820
    p = prog(t, s + 0.2, 0.9); pulse = 1 + 0.03 * math.sin((t - s) * 2.5)
    for k in range(4):
        ring(d, cx, cy, (210 + k * 95) * p * pulse, fade(mix(CYAN, PINK, k / 3), p * (0.7 - k * 0.15)), 3, -90 + (t - s) * 20 * (1 if k % 2 else -1), 0.75)
    for k in range(10):
        g = k * math.pi / 5 + (t - s) * 0.3; rr = 360 * prog(t, s + 0.6 + k * 0.08, 0.7)
        if rr > 5:
            x, y = cx + rr * math.cos(g), cy + rr * math.sin(g); r = 9 if k % 2 else 6
            d.ellipse([x - r, y - r, x + r, y + r], fill=PALETTE[k % len(PALETTE)])
    badge(d, cx, cy, 150, GOLD, sc.get("icon") or "bulb", p, back(prog(t, s + 0.2, 0.8)))
    a = prog(t, s + 0.5, 0.6)
    f, sz = fit(sc.get("title") or "", 96, 940, 3); ls = wrap(sc.get("title") or "", f, 940)[:3]
    for i, line in enumerate(ls): text_c(d, (cx, 1140 + i * (sz + 12) + (1 - a) * 40), line, f, fade(WHITE, a))
    if sc.get("sub"):
        f2, _ = fit(sc["sub"], 46, 900, 2, "med", 26)
        for i, line in enumerate(wrap(sc["sub"], f2, 900)[:2]): text_c(d, (cx, 1160 + len(ls) * (sz + 12) + 30 + i * 56), line, f2, fade(MUTED, prog(t, s + 1.0, 0.6)))


def _rows(sc, t, y0, y1, maxn=5):
    items = (sc.get("items") or [])[:maxn]; n = max(1, len(items))
    h = min(200, (y1 - y0) / n); top = y0 + ((y1 - y0) - h * n) / 2
    return items, item_times(sc, len(items)), h, top


def ly_bullets(d, t, sc, y0, y1, steps=False):
    items, times, h, top = _rows(sc, t, y0, y1)
    cur = max([i for i, at in enumerate(times) if t >= at] or [-1])
    if steps and items:  # the line that joins the steps draws as they come
        ya = top + h / 2; yb = top + h / 2 + (len(items) - 1) * h
        reach = ya + (yb - ya) * clamp((max(0, cur) + prog(t, times[min(len(times) - 1, cur + 1)], 0.6) * (cur + 1 < len(items))) / max(1, len(items) - 1))
        d.line([(X0 + 52, ya), (X0 + 52, yb)], fill=fade(CARD, 1), width=6); d.line([(X0 + 52, ya), (X0 + 52, reach if cur >= 0 else ya)], fill=CYAN, width=6)
    for i, it in enumerate(items):
        a = prog(t, times[i], 0.45)
        if a <= 0: continue
        col = PALETTE[i % len(PALETTE)]; cy = top + i * h + h / 2; dx = (1 - a) * 80
        focus = 1.0 if i == cur else 0.0
        if focus: d.rounded_rectangle([X0 - 20 + dx, cy - h / 2 + 12, X1 + 20, cy + h / 2 - 12], radius=26, fill=fade(mix(BG1, col, 0.16), a), outline=fade(col, a), width=3)
        if steps:
            r = 40 * back(a); d.ellipse([X0 + 52 - r, cy - r, X0 + 52 + r, cy + r], fill=fade(col, a)); text_c(d, (X0 + 52, cy), str(i + 1), F(40, "heavy"), BG1)
        else:
            badge(d, X0 + 52 + dx, cy, 40, col, it.get("icon") or "check", a, back(a))
        tx = X0 + 130 + dx; fill = fade(WHITE, a if focus or cur < 0 else a * 0.8)
        if it.get("sub"):
            text_l(d, (tx, cy - 24), it.get("text") or "", 56, X1 - tx, fill, "bold", 1)
            text_l(d, (tx, cy + 30), it["sub"], 36, X1 - tx, fade(MUTED, a), "med", 1)
        else:
            text_l(d, (tx, cy - (0 if len(it.get("text") or "") < 26 else 30)), it.get("text") or "", 58, X1 - tx, fill, "bold", 2)


def ly_options(d, t, sc, y0, y1):
    items, times, h, top = _rows(sc, t, y0, y1, 4)
    pick = next((i for i, it in enumerate(items) if it.get("on")), None)
    t_pick = sc.get("at") if sc.get("at") is not None else (max(times) + 0.8 if times else sc["start"])
    sel = prog(t, t_pick, 0.5) if pick is not None else 0
    for i, it in enumerate(items):
        a = prog(t, times[i], 0.45)
        if a <= 0: continue
        cy = top + i * h + h / 2; chosen = i == pick
        dim = 1 - 0.55 * sel if not chosen else 1
        col = GREEN if chosen and sel > 0 else CYAN
        d.rounded_rectangle([X0, cy - h / 2 + 16, X1, cy + h / 2 - 16], radius=30, fill=fade(mix(BG1, col if chosen else CARD, 0.35 if chosen else 1) if sel and chosen else CARD, a * dim),
                            outline=fade(col if chosen and sel else MUTED, a * dim), width=4 if chosen and sel else 2)
        rx = X0 + 64; d.ellipse([rx - 30, cy - 30, rx + 30, cy + 30], outline=fade(col if chosen and sel else MUTED, a * dim), width=6)
        if chosen and sel > 0:
            r = 17 * back(sel); d.ellipse([rx - r, cy - r, rx + r, cy + r], fill=GREEN)
        text_l(d, (X0 + 124, cy), it.get("text") or "", 54, X1 - X0 - 160, fade(WHITE, a * dim), "bold", 1)


def ly_bar(d, t, sc, y0, y1):
    items, times, h, top = _rows(sc, t, y0, y1)
    vals = [abs(float(it.get("value") or 0)) for it in items]; mx = max(vals + [1e-6])
    pre, suf = sc.get("prefix") or "", sc.get("suffix") or ""
    for i, it in enumerate(items):
        a = prog(t, times[i], 0.4)
        if a <= 0: continue
        col = PALETTE[i % len(PALETTE)]; cy = top + i * h + h / 2
        text_l(d, (X0, cy - 38), it.get("text") or "", 42, 760, fade(WHITE, a), "demi", 1)
        g = ease((t - times[i]) / 1.0); bw = (X1 - X0 - 180) * vals[i] / mx * g
        d.rounded_rectangle([X0, cy + 2, X1 - 180, cy + 52], radius=25, fill=fade(CARD, a))
        if bw > 4: d.rounded_rectangle([X0, cy + 2, X0 + max(50, bw), cy + 52], radius=25, fill=col)
        d.text((X0 + max(50, bw) + 20, cy + 27), f"{pre}{count_up(it.get('value') or 0, t, times[i], 1.0)}{suf}", font=F(48, "heavy"), fill=fade(col, a), anchor="lm")


def ly_donut(d, t, sc, y0, y1):
    items = (sc.get("items") or [])[:5]; times = item_times(sc, len(items)); cx, cy, r = W // 2, 860, 300
    pre, suf = sc.get("prefix") or "", sc.get("suffix") or "%"
    d.arc([cx - r, cy - r, cx + r, cy + r], 0, 360, fill=fade(CARD, prog(t, sc["start"], 0.4)), width=70)
    if len(items) <= 1:  # one share: the ring fills to it, the number in the middle
        v = float((items[0].get("value") if items else sc.get("value")) or 0); t0 = times[0] if items else (sc.get("at") or sc["start"] + 0.6)
        frac = clamp(v / 100 if suf.strip() == "%" or v <= 100 else 1) * ease((t - t0) / 1.2)
        if frac > 0: d.arc([cx - r, cy - r, cx + r, cy + r], -90, -90 + 360 * frac, fill=CYAN, width=70)
        text_c(d, (cx, cy - 10), f"{pre}{count_up(v, t, t0, 1.2)}{suf}", F(150, "heavy"), fade(WHITE, prog(t, t0, 0.4)))
        lab = (items[0].get("text") if items else "") or sc.get("sub") or ""
        if lab: f, _ = fit(lab, 46, 820, 2, "demi", 26); [text_c(d, (cx, cy + r + 110 + i * 56), ln, f, fade(MUTED, prog(t, t0 + 0.4, 0.5))) for i, ln in enumerate(wrap(lab, f, 820)[:2])]
        return
    vals = [abs(float(it.get("value") or 0)) for it in items]; tot = sum(vals) or 1; ang = -90
    for i, it in enumerate(items):
        col = PALETTE[i % len(PALETTE)]; g = ease((t - times[i]) / 0.8); sweep = 360 * vals[i] / tot
        if g > 0: d.arc([cx - r, cy - r, cx + r, cy + r], ang, ang + sweep * g, fill=col, width=70)
        ang += sweep
        a = prog(t, times[i], 0.4)
        if a > 0:
            ly = cy + r + 90 + i * 66; d.rounded_rectangle([X0 + 60, ly - 16, X0 + 92, ly + 16], radius=8, fill=col)
            text_l(d, (X0 + 116, ly), f'{it.get("text") or ""}  {pre}{count_up(vals[i], t, times[i])}{suf}', 42, 760, fade(WHITE, a), "demi", 1)


def ly_stats(d, t, sc, y0, y1):
    items = (sc.get("items") or [])[:4]; times = item_times(sc, len(items)); n = len(items)
    cols = 1 if n == 1 else 2; rows = (n + cols - 1) // cols; tw = (X1 - X0 - 40 * (cols - 1)) / cols; th = min(380, (y1 - y0 - 40 * (rows - 1)) / max(1, rows))
    top = y0 + (y1 - y0 - rows * th - 40 * (rows - 1)) / 2
    for i, it in enumerate(items):
        a = prog(t, times[i], 0.45)
        if a <= 0: continue
        col = PALETTE[i % len(PALETTE)]; x = X0 + (i % cols) * (tw + 40); y = top + (i // cols) * (th + 40) + (1 - a) * 40
        d.rounded_rectangle([x, y, x + tw, y + th], radius=30, fill=fade(CARD, a), outline=fade(col, a), width=3)
        badge(d, x + 70, y + 70, 36, col, it.get("icon") or "chart", a, back(a))
        num = f'{it.get("prefix") or sc.get("prefix") or ""}{count_up(it.get("value") or 0, t, times[i])}{it.get("suffix") or sc.get("suffix") or ""}'
        f, _ = fit(num, 130 if cols == 1 else 104, tw - 60, 1, "heavy", 40)
        d.text((x + 34, y + th * 0.55), num, font=f, fill=fade(col, a), anchor="lm")
        text_l(d, (x + 36, y + th - 56), it.get("text") or "", 40, tw - 70, fade(WHITE, a), "demi", 1)


def ly_compare(d, t, sc, y0, y1, analysis=False):
    items = (sc.get("items") or [])[:8]; times = item_times(sc, len(items))
    heads = [(sc.get("left") or ("Pros" if analysis else "This")), (sc.get("right") or ("Cons" if analysis else "That"))]
    colw = (X1 - X0 - 40) / 2; colors = [GREEN, RED] if analysis else [CYAN, PINK]
    per = [sum(1 for it in items if bool(it.get("ok", True)) == (side == 0)) for side in (0, 1)]
    y1 = min(y1, y0 + 170 + max(per + [1]) * 150 + 30)
    for side in (0, 1):
        x = X0 + side * (colw + 40); a = prog(t, sc["start"] + 0.3 + side * 0.2, 0.5)
        d.rounded_rectangle([x, y0, x + colw, y1], radius=30, fill=fade(CARD, a * 0.9), outline=fade(colors[side], a), width=3)
        d.rounded_rectangle([x, y0, x + colw, y0 + 120], radius=30, fill=fade(mix(BG1, colors[side], 0.4), a))
        f, _ = fit(heads[side], 52, colw - 60, 1, "heavy", 26); text_c(d, (x + colw / 2, y0 + 60), heads[side], f, fade(WHITE, a))
    if not analysis:
        a = back(prog(t, sc["start"] + 0.6, 0.5)); r = 46 * a
        if r > 1: d.ellipse([W / 2 - r, y0 + 60 - r, W / 2 + r, y0 + 60 + r], fill=GOLD); text_c(d, (W / 2, y0 + 60), "VS", F(int(34 * a) + 1, "heavy"), BG1)
    rows = [0, 0]
    for i, it in enumerate(items):
        side = 0 if it.get("ok", True) else 1; a = prog(t, times[i], 0.45)
        y = y0 + 170 + rows[side] * 150; rows[side] += 1
        if a <= 0: continue
        x = X0 + side * (colw + 40) + 30 + (1 - a) * (40 if side else -40)
        (check if side == 0 else cross)(d, x + 24, y + 4, colors[side], a, 0.9) if analysis else d.ellipse([x + 12, y - 8, x + 34, y + 14], fill=fade(colors[side], a))
        f, sz = fit(it.get("text") or "", 44, colw - 110, 2, "bold", 24)
        for j, ln in enumerate(wrap(it.get("text") or "", f, colw - 110)[:2]): d.text((x + 64, y + j * (sz + 6)), ln, font=f, fill=fade(WHITE, a), anchor="lm")


def ly_icons(d, t, sc, y0, y1):
    items = (sc.get("items") or [])[:6]; times = item_times(sc, len(items)); n = len(items)
    cols = 2 if n <= 4 else 3; rows = (n + cols - 1) // cols; cw = (X1 - X0) / cols; ch = min(420, (y1 - y0) / max(1, rows))
    top = y0 + (y1 - y0 - rows * ch) / 2
    for i, it in enumerate(items):
        a = prog(t, times[i], 0.45)
        if a <= 0: continue
        col = PALETTE[i % len(PALETTE)]; cx = X0 + (i % cols) * cw + cw / 2; cy = top + (i // cols) * ch + ch * 0.38
        badge(d, cx, cy, 86 if cols == 2 else 66, col, it.get("icon") or "star", a, back(a))
        f, sz = fit(it.get("text") or "", 46 if cols == 2 else 38, cw - 30, 2, "bold", 22)
        for j, ln in enumerate(wrap(it.get("text") or "", f, cw - 30)[:2]): text_c(d, (cx, cy + (130 if cols == 2 else 104) + j * (sz + 6)), ln, f, fade(WHITE, a))


def ly_quote(d, t, sc, y0, y1):
    s = sc["start"]; cur = next((x for x in STRAPS if x["t0"] - 0.05 <= t < x["t1"]), None) or (sc.get("speaker") or {})
    a = prog(t, s + 0.1, 0.5); cx = W // 2
    if cur.get("name"):
        face(d, cx, 620, 120, cur.get("photo"), cur["name"], CYAN, a)
        text_c(d, (cx, 790), cur["name"], F(44, "demi"), fade(WHITE, a))
        if cur.get("org"): text_c(d, (cx, 842), cur["org"], F(34, "med"), fade(CYAN, a))
    q = (sc.get("items") or [{}])[0].get("text") or sc.get("sub") or ""
    t0 = item_times(sc, 1)[0] if sc.get("items") else s + 0.6
    words = q.split(); shown = int(len(words) * clamp((t - t0) / max(1.2, len(words) * 0.28)))  # word by word, as it is said
    f, sz = fit(q, 70, 900, 4, "demi", 34); ls = wrap(q, f, 900)[:4]
    text_c(d, (cx, 965), "“", F(200, "heavy"), fade(PINK, prog(t, t0, 0.4)))
    k = 0
    for i, ln in enumerate(ls):
        lw = ln.split(); vis = " ".join(lw[:max(0, shown - k)]); k += len(lw)
        if vis:
            x = cx - f.getlength(ln) / 2; d.text((x, 1060 + i * (sz + 14)), vis, font=f, fill=WHITE, anchor="lm")


LAYOUTS = {"hero": ly_hero, "bullets": ly_bullets, "steps": lambda d, t, sc, a, b: ly_bullets(d, t, sc, a, b, True), "options": ly_options, "bar": ly_bar,
           "donut": ly_donut, "stats": ly_stats, "compare": ly_compare, "analysis": lambda d, t, sc, a, b: ly_compare(d, t, sc, a, b, True), "icons": ly_icons, "quote": ly_quote}


def sc_slide(d, t, sc):
    y0 = slide_chrome(d, t, sc)
    lay = sc.get("layout") or "bullets"
    LAYOUTS.get(lay, ly_bullets)(d, t, sc, y0, 1500)


def scene_at(t, scenes):
    for sc in scenes:
        if sc["start"] <= t < sc["end"]: return sc
    return None


TEMPLATES = {"slide": sc_slide, "live": sc_live, "session": sc_session, "hero": sc_hero, "cards": sc_cards, "merge": sc_merge, "orbit": sc_orbit, "checklist": sc_checklist,
             "counter": sc_counter, "speed": sc_speed, "features": sc_features}


# ---------- frames ----------
def scene_frame(t, scenes, strap=True):
    img = BASE.copy(); d = ImageDraw.Draw(img)
    for i, sc in enumerate(scenes):
        if sc["start"] <= t < sc["end"]:
            bg = BASE
            if sc.get("type") == "slide":
                if not SLIDE_BG: SLIDE_BG.extend(_slide_bg(k) for k in range(4))
                bg = SLIDE_BG[sc.get("_i", 0) % 4]; img = bg.copy(); d = ImageDraw.Draw(img)
            TEMPLATES.get(sc.get("type"), sc_hero)(d, t, sc)
            if strap: name_strap(d, t, sc)
            fo = clamp((t - (sc["end"] - 0.35)) / 0.35) if i < len(scenes) - 1 else 0
            fi = 1 - clamp((t - sc["start"]) / 0.25) if i > 0 else 0
            a = max(fo, fi)
            if a > 0: img = Image.blend(img, bg, a)
            break
    return img


def caption_at(t, caps):
    for s, e, txt in caps:
        if s <= t < e: return txt
    return ""


def draw_caption(d, txt, y, size=50):
    if not txt: return
    f, _ = fit(txt, size, 980, 1, "bold", 26); w = min(f.getlength(txt), 980) / 2 + 36
    d.rounded_rectangle([W // 2 - w, y - 45, W // 2 + w, y + 45], radius=22, fill=(0, 0, 0))
    text_c(d, (W // 2, y), txt, f, WHITE)


def corner_logo(img, t, job):
    """The event logo small in the empty top-left band (not over the intro, which shows it big);
    the end logo takes its place for the last 3 seconds."""
    dur = job["duration"]; sc = scene_at(t, job["scenes"])
    if sc and sc.get("type") == "session": return
    end_at = dur - 3.0
    if LOGOS.get("end") and t >= end_at - 0.4:
        a = clamp((t - (end_at - 0.4)) / 0.4)
        paste_logo(img, LOGOS.get("event"), 56, 92, 300, 96, 1 - a, "l")
        paste_logo(img, LOGOS["end"], 56, 92, 300, 96, a, "l")
    elif LOGOS.get("event"):
        paste_logo(img, LOGOS["event"], 56, 92, 300, 96, 1.0, "l")


def full_frame(t, job):
    img = scene_frame(t, job["scenes"]); corner_logo(img, t, job); d = ImageDraw.Draw(img)
    draw_caption(d, caption_at(t, job.get("captions") or []), 1725)
    d.rectangle([0, FULL_H - 10, W * t / job["duration"], FULL_H], fill=CYAN)
    return img


def inset_frame(t, job, y0=170, y1=1650, top=300, bottom=1640):
    """Full frame with a header band on top for the speaker's corner picture: the scene area is
    scaled into the space below it, so the picture never covers a title."""
    img = scene_frame(t, job["scenes"])
    hh = bottom - top; ww = round(W * hh / (y1 - y0))
    out = BASE.copy(); corner_logo(out, t, job)
    out.paste(img.crop((0, y0, W, y1)).resize((ww, hh), Image.LANCZOS), ((W - ww) // 2, top))
    d = ImageDraw.Draw(out)
    draw_caption(d, caption_at(t, job.get("captions") or []), 1725)
    d.rectangle([0, FULL_H - 10, W * t / job["duration"], FULL_H], fill=CYAN)
    return out


def half_frame(t, job, y0=170, y1=1650):
    """The scene area scaled into the top of 1080x960 (the padding is the matching gradient, so it
    is seamless); below it the name strap, then the caption, each on its own line."""
    img = scene_frame(t, job["scenes"], strap=False)
    hh = 960; ah = 790; ww = round(W * ah / (y1 - y0))
    part = img.crop((0, y0, W, y1)).resize((ww, ah), Image.LANCZOS)
    out = BASE.crop((0, y0, W, y1)).resize((W, hh), Image.BILINEAR)
    out.paste(part, ((W - ww) // 2, 0)); d = ImageDraw.Draw(out)
    d.line([(0, 0), (W, 0)], fill=CYAN, width=4)
    name_strap(d, t, scene_at(t, job["scenes"]), 812, 0.8)
    draw_caption(d, caption_at(t, job.get("captions") or []), hh - 52, 40)
    d.rectangle([0, hh - 8, W * t / job["duration"], hh], fill=CYAN)
    return out


def bookend_frame(t, job):
    """The opener or closer, in the graphic style: full screen, with the Style's words and logos."""
    img = BASE.copy(); d = ImageDraw.Draw(img); dur = float(job["duration"])
    out = clamp((dur - t) / 0.35) if job["kind"] == "opener" else 1.0  # the opener fades out
    glow = prog(t, 0, 1.2)
    for k, col in enumerate([CYAN, PINK, GOLD]):  # rings that open up behind the words
        r = int(260 + k * 120 + glow * 60)
        ring(d, W // 2, 960, r, fade(col, 0.25 * glow * out), 3, -90, glow)
    y = 620
    logo = job.get("logo")
    if logo and os.path.exists(logo):
        lg = logo_img(logo, 520, 170)
        if lg:
            paste_logo(img, logo, W // 2, y, 520, 170, prog(t, 0.05, 0.6) * out); y += lg.height // 2 + 90
    if job.get("kicker"):
        kicker(d, t, 0.25, job["kicker"], y, GOLD); y += 110
    words = job.get("title") or ""
    if words:
        f, sz = fit(words, 92 if job["kind"] == "opener" else 84, 940, 3, "heavy", 44); lines = wrap(words, f, 940)[:3]
        p = prog(t, 0.4, 0.7) * out
        for i, line in enumerate(lines):
            text_c(d, (W // 2, y + i * (sz + 14) + (1 - p) * 40), line, f, fade(WHITE, p))
        y += len(lines) * (sz + 14) + 50
    if job.get("sub"):
        f, _ = fit(job["sub"], 44, 900, 2, "demi", 26)
        text_c(d, (W // 2, y), job["sub"], f, fade(CYAN, prog(t, 0.7, 0.6) * out))
    bar = prog(t, 0.2, max(0.5, dur - 0.4))  # a progress line along the bottom
    d.rectangle([0, FULL_H - 10, int(W * bar), FULL_H], fill=fade(CYAN, out))
    return img


def bookend_main(job):
    LOGOS.clear()
    fps = int(job.get("fps", 30)); dur = float(job["duration"]); w = int(job.get("width", W)); h = int(job.get("height", FULL_H))
    cmd = ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{FULL_H}", "-r", str(fps), "-i", "-",
           "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", f"{dur:.3f}", "-vf", f"scale={w}:{h}", "-map", "0:v", "-map", "1:a",
           "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", str(job.get("crf", 18)), "-preset", job.get("preset", "medium"), "-c:a", "aac", job["out"]]
    p = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    for i in range(int(dur * fps)):
        p.stdin.write(bookend_frame(i / fps, job).tobytes())
    p.stdin.close()
    if p.wait() != 0: sys.exit("ffmpeg failed")


def main():
    job = json.load(sys.stdin)
    if job.get("mode") == "bookend": return bookend_main(job)
    fps = int(job.get("fps", 30)); dur = float(job["duration"]); mode = job.get("mode", "full"); half = mode == "half"
    job["scenes"] = sorted(job.get("scenes") or [], key=lambda s: s["start"])
    LOGOS.update({k: v for k, v in (job.get("logos") or {}).items() if v and os.path.exists(v)})
    STRAPS[:] = sorted(job.get("straps") or [], key=lambda x: x["t0"])
    AVOID.clear(); AVOID.update(job.get("avoid") or {})
    slides = [sc for sc in job["scenes"] if sc.get("type") == "slide"]
    for k, sc in enumerate(slides): sc["_i"], sc["_n"] = k + 1, len(slides)
    size = (W, 960) if half else (W, FULL_H)
    cmd = ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{size[0]}x{size[1]}", "-r", str(fps), "-i", "-",
           "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", str(job.get("crf", 18)), "-preset", job.get("preset", "medium"), job["out"]]
    p = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    n = int(dur * fps)
    for i in range(n):
        t = i / fps
        frame = half_frame(t, job) if half else inset_frame(t, job) if mode == "inset" else full_frame(t, job)
        p.stdin.write(frame.tobytes())
        if i % fps == 0: print(f"progress {i / n:.3f}", file=sys.stderr, flush=True)
    p.stdin.close()
    if p.wait() != 0: sys.exit("ffmpeg failed")
    print("progress 1", file=sys.stderr, flush=True)


if __name__ == "__main__":
    main()
