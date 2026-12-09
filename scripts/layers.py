"""Draws the layers of a Shorts v2 card (text, pictures, shapes) into a transparent PNG.
The background (blurred video, colour or picture) is added by ffmpeg underneath.

The browser editor (client/src/CardCanvas.jsx) draws the same layers with the same rules,
so what you see while editing is what ends up in the video. Keep the two in step:

  - x, y, w, h are fractions of the card's width / height; text size is a fraction of width.
  - Text: *stars* mark highlighted words; "\\n" breaks a line; words wrap greedily at w.
    line k top = y*H + k*s*lh; baseline = top + 0.8*s (s = size*W px).
    box behind a line: [lx-0.3s, top-0.1s, lx+lw+0.3s, top+1.1s].
    highlight under a hot part: [wx-0.05s, top+0.45s, wx+pw+0.05s (+space if the next word
    starts hot), top+0.98s]; the hot part is drawn in hlText colour.
  - letter spacing: each character is followed by letter*s extra px.

Input (stdin JSON): {"W", "H", "out", "dir": project folder for relative image paths, "layers": [...]}
"""
import json
import os
import sys

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

SUP = "/System/Library/Fonts/Supplemental/"
FONTS = {
    "serif": SUP + "Georgia Bold.ttf",
    "sans": SUP + "Arial Bold.ttf",
    "body": SUP + "Arial.ttf",
    "black": SUP + "Arial Black.ttf",
    "condensed": SUP + "DIN Condensed Bold.ttf",
}
_font_cache = {}


def font(name, px):
    key = (name, px)
    if key not in _font_cache:
        _font_cache[key] = ImageFont.truetype(FONTS.get(name, FONTS["sans"]), max(4, px))
    return _font_cache[key]


def rgba(c, a=1.0):
    c = str(c or "#000000").lstrip("#")
    if len(c) != 6:
        c = "000000"
    return (int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16), int(255 * a))


# ---------- text ----------

def parse(text, upper):
    """[[word: [(part, hot), ...]], ...] per paragraph."""
    if upper:
        text = text.upper()
    paras = []
    hot = False
    for para in text.split("\n"):
        words = []
        for raw in para.split(" "):
            if raw == "":
                continue
            parts, cur = [], ""
            for ch in raw:
                if ch == "*":
                    if cur:
                        parts.append((cur, hot))
                    cur = ""
                    hot = not hot
                else:
                    cur += ch
            if cur:
                parts.append((cur, hot))
            if parts:
                words.append(parts)
        paras.append(words)
    return paras


def draw_text(img, L, W, H):
    s = float(L.get("size", 0.06)) * W
    f = font(L.get("font", "sans"), int(round(s)))
    lh = float(L.get("lh", 1.12))
    letter = float(L.get("letter", 0)) * s
    maxw = float(L.get("w", 0.8)) * W
    x0 = float(L.get("x", 0.1)) * W
    y0 = float(L.get("y", 0.1)) * H
    align = L.get("align", "left")
    color = rgba(L.get("color", "#ffffff"))
    box = L.get("box")
    hl = L.get("hl")
    hl_text = rgba(L.get("hlText") or L.get("color", "#ffffff"))
    probe = ImageDraw.Draw(img)

    def meas(t):
        if not t:
            return 0.0
        return probe.textlength(t, font=f) + letter * len(t)

    space = meas(" ")
    wordw = lambda parts: sum(meas(p) for p, _ in parts)

    lines = []  # list of word lists
    for para in parse(str(L.get("text", "")), bool(L.get("upper"))):
        cur, cw = [], 0.0
        for wd in para:
            ww = wordw(wd)
            if cur and cw + space + ww > maxw:
                lines.append(cur)
                cur, cw = [wd], ww
            else:
                cw = cw + (space if cur else 0) + ww
                cur.append(wd)
        lines.append(cur)

    under = Image.new("RGBA", img.size, (0, 0, 0, 0))  # boxes and highlights
    ud = ImageDraw.Draw(under)
    ink = Image.new("RGBA", img.size, (0, 0, 0, 0))
    idr = ImageDraw.Draw(ink)
    for k, line in enumerate(lines):
        top = y0 + k * s * lh
        lw = sum(wordw(wd) for wd in line) + space * max(0, len(line) - 1)
        lx = x0 + (maxw - lw if align == "right" else (maxw - lw) / 2 if align == "center" else 0)
        if box and line:
            ud.rectangle([lx - 0.3 * s, top - 0.1 * s, lx + lw + 0.3 * s, top + 1.1 * s], fill=rgba(box))
        cx = lx
        for j, wd in enumerate(line):
            for pi, (part, hot) in enumerate(wd):
                pw = meas(part)
                if hot and hl:
                    joined = pi == len(wd) - 1 and j + 1 < len(line) and line[j + 1][0][1]
                    ud.rectangle([cx - 0.05 * s, top + 0.45 * s, cx + pw + 0.05 * s + (space if joined else 0), top + 0.98 * s], fill=rgba(hl))
                col = hl_text if hot else color
                if letter:
                    px = cx
                    for ch in part:
                        idr.text((px, top + 0.8 * s), ch, font=f, fill=col, anchor="ls")
                        px += probe.textlength(ch, font=f) + letter
                else:
                    idr.text((cx, top + 0.8 * s), part, font=f, fill=col, anchor="ls")
                cx += pw
            cx += space
    img.alpha_composite(under)
    if L.get("shadow"):
        a = ink.getchannel("A").point(lambda v: int(v * 0.55))
        sh = Image.new("RGBA", img.size, (0, 0, 0, 0))
        sh.putalpha(a)
        sh = sh.filter(ImageFilter.GaussianBlur(max(1, s * 0.06)))
        img.alpha_composite(sh, (0, int(round(s * 0.04))))
    img.alpha_composite(ink)


# ---------- pictures and shapes ----------

def mask_for(shape, w, h, radius):
    m = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(m)
    if shape == "circle":
        d.ellipse([0, 0, w - 1, h - 1], fill=255)
    elif shape == "round":
        d.rounded_rectangle([0, 0, w - 1, h - 1], radius=radius, fill=255)
    else:
        d.rectangle([0, 0, w - 1, h - 1], fill=255)
    return m


def draw_image(img, L, W, H, base):
    src = L.get("src") or ""
    path = src if os.path.isabs(src) else os.path.join(base, src)
    if not src or not os.path.exists(path):
        return
    pic = Image.open(path).convert("RGBA")
    bx, by = int(round(L["x"] * W)), int(round(L["y"] * H))
    bw, bh = max(1, int(round(L["w"] * W))), max(1, int(round(L["h"] * H)))
    if L.get("fit", "contain") == "cover":
        k = max(bw / pic.width, bh / pic.height)
        pic = pic.resize((max(1, int(pic.width * k)), max(1, int(pic.height * k))), Image.LANCZOS)
        l, t = (pic.width - bw) // 2, (pic.height - bh) // 2
        pic = pic.crop((l, t, l + bw, t + bh))
        ox, oy = bx, by
    else:
        k = min(bw / pic.width, bh / pic.height)
        pic = pic.resize((max(1, int(pic.width * k)), max(1, int(pic.height * k))), Image.LANCZOS)
        ox, oy = bx + (bw - pic.width) // 2, by + (bh - pic.height) // 2
    shape = L.get("shape", "rect")
    radius = int(min(pic.width, pic.height) * 0.08)
    if shape != "rect":
        m = mask_for(shape, pic.width, pic.height, radius)
        pic.putalpha(ImageChops.multiply(pic.getchannel("A"), m))
    layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    if L.get("sticker"):  # white outline around a cut-out
        r = max(2, int(W * 0.008))
        ring = pic.getchannel("A").point(lambda v: 255 if v > 40 else 0)
        pad = Image.new("L", (pic.width + 2 * r, pic.height + 2 * r), 0)
        pad.paste(ring, (r, r))
        pad = pad.filter(ImageFilter.MaxFilter(2 * r + 1))
        white = Image.new("RGBA", pad.size, (255, 255, 255, 255))
        white.putalpha(pad)
        layer.alpha_composite(white, (ox - r, oy - r))
    bwid = float(L.get("borderW", 0)) * W
    if L.get("border") and bwid > 0:
        d = ImageDraw.Draw(layer)
        e = [ox - bwid, oy - bwid, ox + pic.width + bwid, oy + pic.height + bwid]
        if shape == "circle":
            d.ellipse(e, fill=rgba(L["border"]))
        elif shape == "round":
            d.rounded_rectangle(e, radius=radius + bwid, fill=rgba(L["border"]))
        else:
            d.rectangle(e, fill=rgba(L["border"]))
    layer.alpha_composite(pic, (ox, oy))
    img.alpha_composite(layer)


def draw_shape(img, L, W, H):
    d = ImageDraw.Draw(img)
    x, y = L["x"] * W, L["y"] * H
    e = [x, y, x + L["w"] * W, y + L["h"] * H]
    fill = rgba(L.get("fill", "#ffffff"))
    kind = L.get("shape", "rect")
    if kind == "circle":
        d.ellipse(e, fill=fill)
    elif kind == "round":
        d.rounded_rectangle(e, radius=min(L["w"] * W, L["h"] * H) * 0.25, fill=fill)
    else:
        d.rectangle(e, fill=fill)


def main():
    q = json.load(sys.stdin)
    W, H = int(q["W"]), int(q["H"])
    out = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    for L in q.get("layers", []):
        if L.get("hidden"):
            continue
        layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        t = L.get("type")
        if t == "text":
            draw_text(layer, L, W, H)
        elif t == "image":
            draw_image(layer, L, W, H, q.get("dir", "."))
        elif t == "shape":
            draw_shape(layer, L, W, H)
        op = float(L.get("opacity", 1))
        if op < 1:
            layer.putalpha(layer.getchannel("A").point(lambda v: int(v * op)))
        out.alpha_composite(layer)
    out.save(q["out"])


if __name__ == "__main__":
    main()
