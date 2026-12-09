"""Animates a logo (the event logo at the start, the end logo at the close) as transparent
full-frame PNGs that ffmpeg lays over the opener/closer background. After the last frame
ffmpeg keeps showing it (overlay eof_action=repeat).

Animations:
  wipe  - revealed left to right behind a thin accent line (wire-service look)
  pop   - scales up past full size and settles, fading in
  slide - slides in from the left, easing out
  rise  - rises a little and fades in
  fade  - fades in while gently zooming out

Input (stdin JSON): {"W","H","logo","cx","cy","maxw","maxh","anim","delay","dur","fps","accent","dir"}
"""
import json
import math
import os
import sys

from PIL import Image, ImageDraw


def ease_out(t):
    return 1 - (1 - t) ** 3


def ease_back(t, s=1.7):
    t -= 1
    return t * t * ((s + 1) * t + s) + 1


def rgba(c):
    c = str(c or "#FF8000").lstrip("#")
    return (int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16), 255)


def main():
    q = json.load(sys.stdin)
    W, H = int(q["W"]), int(q["H"])
    fps = int(q.get("fps", 30))
    delay = float(q.get("delay", 0.3))
    dur = float(q.get("dur", 0.9))
    anim = q.get("anim", "pop")
    os.makedirs(q["dir"], exist_ok=True)

    logo = Image.open(q["logo"]).convert("RGBA")
    k = min(float(q["maxw"]) * W / logo.width, float(q["maxh"]) * H / logo.height)
    logo = logo.resize((max(1, int(logo.width * k)), max(1, int(logo.height * k))), Image.LANCZOS)
    cx, cy = float(q["cx"]) * W, float(q["cy"]) * H
    accent = rgba(q.get("accent"))

    n = int(math.ceil((delay + dur) * fps)) + 2
    for i in range(n):
        t = i / fps
        # the last frame (shown for the rest of the piece) is always the finished logo
        p = 1.0 if i == n - 1 else 0.0 if t < delay else min(1.0, (t - delay) / dur)
        frame = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        if p > 0:
            img = logo
            x, y = cx - img.width / 2, cy - img.height / 2
            alpha = 1.0
            if anim == "pop":
                s = max(0.01, 0.55 + 0.45 * ease_back(p))
                img = logo.resize((max(1, int(logo.width * s)), max(1, int(logo.height * s))), Image.LANCZOS)
                x, y = cx - img.width / 2, cy - img.height / 2
                alpha = min(1.0, p / 0.35)
            elif anim == "slide":
                x -= (1 - ease_out(p)) * W * 0.6
                alpha = min(1.0, p / 0.3)
            elif anim == "rise":
                y += (1 - ease_out(p)) * H * 0.04
                alpha = ease_out(p)
            elif anim == "fade":
                s = 1.08 - 0.08 * ease_out(p)
                img = logo.resize((max(1, int(logo.width * s)), max(1, int(logo.height * s))), Image.LANCZOS)
                x, y = cx - img.width / 2, cy - img.height / 2
                alpha = ease_out(p)
            if anim == "wipe":
                e = ease_out(p)
                reveal = int(logo.width * e)
                if reveal > 0:
                    part = logo.crop((0, 0, reveal, logo.height))
                    frame.alpha_composite(part, (int(x), int(y)))
                # the accent line leads the reveal, then shrinks away
                lw = max(3, int(W * 0.006))
                lx = int(x + reveal)
                if p < 1:
                    d = ImageDraw.Draw(frame)
                    d.rectangle([lx, int(y - logo.height * 0.08), lx + lw, int(y + logo.height * 1.08)], fill=accent)
            else:
                if alpha < 1:
                    a = img.getchannel("A").point(lambda v: int(v * alpha))
                    img = img.copy()
                    img.putalpha(a)
                frame.alpha_composite(img, (int(round(x)), int(round(y))))
        frame.save(os.path.join(q["dir"], f"f_{i:03d}.png"), compress_level=1)
    print(n)


if __name__ == "__main__":
    main()
