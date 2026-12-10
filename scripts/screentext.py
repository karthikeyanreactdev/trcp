"""Reads the text shown on screen in a video (slides, name captions, lower thirds), so the AI can
name speakers with their full names and roles, e.g. "Shailesh Baidwan, Group President, Maya Group".

Input (stdin, JSON):  {"video": path, "every": seconds between looks, "duration": seconds}
Output (stdout, JSON): {"blocks": [{"t": first seen (s), "n": times seen, "text": "..."}]}

Each block is one piece of text that belongs together on screen: a name and the lines right under
it (a speaker card on a slide), a caption, a title. Text that only shows once in a while (a slide
on screen for a few seconds) is kept as well as text that stays on screen.
"""
import json
import os
import re
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

TESS = next((p for p in ("/opt/homebrew/bin/tesseract", "/usr/local/bin/tesseract", "/usr/bin/tesseract") if os.path.exists(p)), "tesseract")


def frame(video, t, out):
    # twice the size: slide text in a wide stage shot is small
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{t:.2f}", "-i", video, "-frames:v", "1", "-vf", "scale=iw*2:-2", out], check=False)
    return os.path.exists(out)


def read(png):
    r = subprocess.run([TESS, png, "-", "--psm", "11", "tsv"], capture_output=True, text=True)
    lines = {}
    for row in r.stdout.splitlines()[1:]:
        c = row.split("\t")
        if len(c) < 12 or not c[11].strip():
            continue
        try:
            conf = float(c[10])
        except ValueError:
            continue
        if conf < 55:
            continue
        key = (int(c[2]), int(c[3]), int(c[4]))  # block, paragraph, line
        x, y, w, h = int(c[6]), int(c[7]), int(c[8]), int(c[9])
        ln = lines.setdefault(key, {"x": x, "y": y, "r": x + w, "b": y + h, "words": []})
        ln["x"], ln["y"] = min(ln["x"], x), min(ln["y"], y)
        ln["r"], ln["b"] = max(ln["r"], x + w), max(ln["b"], y + h)
        ln["words"].append(c[11].strip())
    # a line joins the group above it when it starts at about the same x and follows right under it
    groups = []
    for ln in sorted(lines.values(), key=lambda l: (l["y"], l["x"])):
        h = ln["b"] - ln["y"]
        g = next((g for g in groups if abs(g["x"] - ln["x"]) < max(30, h * 1.5) and 0 <= ln["y"] - g["b"] < h * 1.6), None)
        if g is None:
            groups.append({"x": ln["x"], "b": ln["b"], "lines": [" ".join(ln["words"])]})
        else:
            g["b"] = ln["b"]
            g["lines"].append(" ".join(ln["words"]))
    out = []
    for g in groups:
        text = ", ".join(l.strip(" ,") for l in g["lines"] if l.strip(" ,"))
        text = re.sub(r"\s+", " ", text).replace(",,", ",")
        letters = sum(ch.isalpha() for ch in text)
        if len(text.split()) < 2 or letters < 6 or letters / max(1, len(text)) < 0.6:
            continue
        out.append(text[:200])
    return out


def main():
    req = json.load(sys.stdin)
    video, dur = req["video"], float(req.get("duration") or 0)
    every = float(req.get("every") or max(15.0, dur / 40))
    times = [t for t in [every * k + 1.0 for k in range(int(dur // every) + 1)] if t < dur - 0.5] or [1.0]
    seen = {}
    with tempfile.TemporaryDirectory() as tmp:

        def one(t):
            png = os.path.join(tmp, f"{t:.1f}.png")
            if not frame(video, t, png):
                return t, []
            try:
                return t, read(png)
            finally:
                os.remove(png)

        with ThreadPoolExecutor(max_workers=max(2, min(6, (os.cpu_count() or 4) // 2))) as ex:
            for t, blocks in ex.map(one, times):
                for text in blocks:
                    key = re.sub(r"[^a-z0-9]", "", text.lower())
                    if key in seen:
                        seen[key]["n"] += 1
                        seen[key]["t"] = min(seen[key]["t"], t)
                    else:
                        seen[key] = {"t": round(t, 1), "n": 1, "text": text}
    blocks = sorted(seen.values(), key=lambda b: b["t"])
    print(json.dumps({"blocks": blocks[:300]}))


if __name__ == "__main__":
    main()
