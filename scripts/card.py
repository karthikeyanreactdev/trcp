"""Draws an "editorial" title card for Shorts v2 (a still PNG, 9:16).

Look: cream paper, a small brand line with a red dot, tag chips (black + accent), a big
serif headline where *starred words* get a yellow marker and the accent colour, an optional
line of text, and an optional picture at the bottom on a yellow circle: a cut-out PNG (with
transparency) gets a white outline; an ordinary photo is shown in a circle with a white ring.

Input (stdin, JSON): {"W", "H", "out", "kicker", "tags": [..], "title", "text", "image",
                      "accent": "#C8102E", "paper": "#F3EEE3", "marker": "#F5C518", "logo", "logoPos"}
"""
import json
import random
import re
import sys

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

SUP = "/System/Library/Fonts/Supplemental/"
SERIF = SUP + "Georgia Bold.ttf"
CHIP = SUP + "DIN Alternate Bold.ttf"
SANS = SUP + "Arial Bold.ttf"
BODY = SUP + "Arial.ttf"


def hex_rgb(h, fallback):
    m = re.fullmatch(r"#?([0-9a-fA-F]{6})", str(h or ""))
    h = m.group(1) if m else fallback
    return tuple(int(h[i : i + 2], 16) for i in (0, 2, 4))


def paper(W, H, color):
    """Flat paper colour with a faint grain, so it doesn't look like a plain fill."""
    base = Image.new("RGB", (W, H), color)
    noise = Image.effect_noise((W // 2, H // 2), 18).resize((W, H)).convert("L")
    grain = Image.merge("RGB", [noise] * 3)
    return Image.blend(base, ImageChops.multiply(base, grain.point(lambda v: 235 + v // 12)), 0.5)


def wrap_words(draw, words, font, width):
    lines, cur = [], []
    for w in words:
        test = " ".join(x["t"] + x.get("tail", "") for x in cur + [w])
        if cur and draw.textlength(test, font=font) > width:
            lines.append(cur)
            cur = [w]
        else:
            cur.append(w)
    if cur:
        lines.append(cur)
    return lines


def headline(draw, img, text, x, y, width, size, ink, accent, marker):
    """Serif headline; *word* or *several words* are highlighted. Returns the bottom y."""
    words = []
    hot = False
    for tok in re.split(r"(\*)", text):
        if tok == "*":
            hot = not hot
            continue
        parts = tok.split()
        # punctuation right after a highlighted word ("*fraud*?") sticks to it, no space
        if parts and words and not tok[:1].isspace() and re.fullmatch(r"[?!.,:;'’)\]]+", parts[0]):
            words[-1]["tail"] = words[-1].get("tail", "") + parts.pop(0)
        for w in parts:
            words.append({"t": w, "hot": hot})
    font = ImageFont.truetype(SERIF, size)
    lines = wrap_words(draw, words, font, width)
    # shrink to fit at most 4 lines
    while len(lines) > 4 and size > 60:
        size -= 6
        font = ImageFont.truetype(SERIF, size)
        lines = wrap_words(draw, words, font, width)
    lh = int(size * 1.12)
    space = draw.textlength(" ", font=font)
    for line in lines:
        cx = x
        for j, w in enumerate(line):
            tw = draw.textlength(w["t"], font=font)
            if w["hot"]:
                # marker under the lower part of the word, running on into the next highlighted word
                joined = j + 1 < len(line) and line[j + 1]["hot"]
                draw.rectangle([cx - 6, y + int(size * 0.42), cx + tw + (space if joined else 0) + 6, y + int(size * 1.02)], fill=marker)
                draw.text((cx, y), w["t"], font=font, fill=accent)
            else:
                draw.text((cx, y), w["t"], font=font, fill=ink)
            if w.get("tail"):
                draw.text((cx + tw, y), w["tail"], font=font, fill=ink)
                tw += draw.textlength(w["tail"], font=font)
            cx += tw + space
        y += lh
    return y


def chip(draw, x, y, text, font, bg, fg):
    pad_x, pad_y = 14, 8
    tw = draw.textlength(text, font=font)
    asc, desc = font.getmetrics()
    h = asc + desc
    draw.rectangle([x, y, x + tw + pad_x * 2, y + h + pad_y * 2], fill=bg)
    draw.text((x + pad_x, y + pad_y), text, font=font, fill=fg)
    return x + tw + pad_x * 2


def picture(img, path, W, H, marker):
    try:
        pic = Image.open(path).convert("RGBA")
    except Exception:
        return
    draw = ImageDraw.Draw(img)
    r = int(W * 0.31)
    cx, cy = int(W * 0.44), int(H * 0.76)
    draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=marker)
    alpha = pic.getchannel("A")
    cutout = alpha.getextrema()[0] < 250  # has transparent areas: a cut-out person or logo
    if cutout:
        target_h = int(H * 0.44)
        pic = pic.resize((int(pic.width * target_h / pic.height), target_h), Image.LANCZOS)
        if pic.width > W * 0.82:
            k = W * 0.82 / pic.width
            pic = pic.resize((int(pic.width * k), int(pic.height * k)), Image.LANCZOS)
        a = pic.getchannel("A")
        ring = a.filter(ImageFilter.MaxFilter(13))
        border = Image.new("RGBA", pic.size, (255, 255, 255, 255))
        border.putalpha(ring)
        px = int(W * 0.56 - pic.width / 2)
        py = H - pic.height
        img.paste(border, (px, py), border)
        img.paste(pic, (px, py), pic)
    else:
        d = int(r * 1.7)
        side = min(pic.width, pic.height)
        pic = pic.crop(((pic.width - side) // 2, (pic.height - side) // 2, (pic.width + side) // 2, (pic.height + side) // 2)).resize((d, d), Image.LANCZOS)
        mask = Image.new("L", (d, d), 0)
        ImageDraw.Draw(mask).ellipse([0, 0, d - 1, d - 1], fill=255)
        ring = Image.new("L", (d + 24, d + 24), 0)
        ImageDraw.Draw(ring).ellipse([0, 0, d + 23, d + 23], fill=255)
        px, py = int(W * 0.56 - d / 2), int(cy - d / 2 + r * 0.25)
        img.paste((255, 255, 255), (px - 12, py - 12), ring)
        img.paste(pic, (px, py), mask)


def logo(img, path, pos, W, H):
    try:
        lg = Image.open(path).convert("RGBA")
    except Exception:
        return
    w = int(W * 0.24)
    lg = lg.resize((w, int(lg.height * w / lg.width)), Image.LANCZOS)
    if lg.height > H * 0.1:
        k = H * 0.1 / lg.height
        lg = lg.resize((int(lg.width * k), int(lg.height * k)), Image.LANCZOS)
    x = W - lg.width - int(W * 0.08) if pos != "center" else (W - lg.width) // 2
    y = int(H * 0.06) if pos != "bottom" else H - lg.height - int(H * 0.05)
    img.paste(lg, (x, y), lg)


def main():
    q = json.load(sys.stdin)
    W, H = int(q["W"]), int(q["H"])
    ink = (22, 20, 18)
    accent = hex_rgb(q.get("accent"), "C8102E")
    marker = hex_rgb(q.get("marker"), "F5C518")
    img = paper(W, H, hex_rgb(q.get("paper"), "F3EEE3"))
    draw = ImageDraw.Draw(img)
    s = W / 1080
    x = int(110 * s)
    y = int(150 * s)

    if q.get("kicker"):
        kf = ImageFont.truetype(SANS, int(30 * s))
        draw.ellipse([x, y + int(9 * s), x + int(16 * s), y + int(25 * s)], fill=accent)
        kx = x + int(30 * s)
        for ch in q["kicker"].upper():  # letter-spaced
            draw.text((kx, y), ch, font=kf, fill=ink)
            kx += draw.textlength(ch, font=kf) + 3 * s
        y += int(58 * s)

    tags = [t for t in (q.get("tags") or []) if str(t).strip()]
    if tags:
        cf = ImageFont.truetype(CHIP, int(32 * s))
        cx = x
        for k, t in enumerate(tags):
            cx = chip(draw, cx, y, str(t).upper(), cf, accent if k % 2 else ink, (255, 255, 255)) + int(10 * s)
        y += int(90 * s)
    y += int(40 * s)

    if q.get("title"):
        y = headline(draw, img, q["title"], x, y, W - 2 * x, int(118 * s), ink, accent, marker)
    if q.get("text"):
        bf = ImageFont.truetype(BODY, int(40 * s))
        y += int(26 * s)
        for line in wrap_words(draw, [{"t": w} for w in q["text"].split()], bf, W - 2 * x):
            draw.text((x, y), " ".join(w["t"] for w in line), font=bf, fill=(70, 66, 60))
            y += int(54 * s)

    if q.get("image"):
        picture(img, q["image"], W, H, marker)
    if q.get("logo"):
        logo(img, q["logo"], q.get("logoPos", "top"), W, H)
    img.convert("RGB").save(q["out"], quality=95)


if __name__ == "__main__":
    main()
