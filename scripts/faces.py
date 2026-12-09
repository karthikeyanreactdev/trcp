"""Finds where the speaking person is in each clip, for 9:16 Shorts that follow the speaker.

Input (stdin, JSON):  {"video": path, "model": yunet.onnx, "clips": [{"start": s, "len": s}], "step": 0.5}
Output (stdout, JSON): [{"t": [...], "x": [...]}, ...] one entry per clip; t is seconds from the
clip start, x is the horizontal centre of the chosen face (0 = left edge, 1 = right edge).

How the person is chosen:
- One face on screen: that face.
- Several faces: the one whose mouth moves most (a speaking mouth changes between two frames
  a tenth of a second apart; a listening one barely does). It only switches to another face when
  that face clearly moves more for two samples in a row, so the frame doesn't jump around.
- No face: the frame stays where it was (or centred).
"""
import json
import math
import sys

import cv2
import numpy as np

WORK_W = 1280  # big enough to find a presenter's face in a wide stage shot
FRONT_Y = 0.75  # face centre below 75% of the height: audience in front of the camera
MIN_SCORE = 0.08  # best person scoring under this: nobody clear to follow
LIVE_MIN = 1.2  # below this, the "face" doesn't change between frames: a photo, not a person


def detect(det, frame):
    h, w = frame.shape[:2]
    det.setInputSize((w, h))
    _, faces = det.detect(frame)
    out = []
    if faces is None:
        return out
    for f in faces:
        x, y, fw, fh = f[:4]
        score = f[14]
        if score < 0.6 or fw < w * 0.008:
            continue
        # Mouth corners are landmarks 4 and 5 (x, y pairs at columns 10..13).
        mx1, my1, mx2, my2 = f[10], f[11], f[12], f[13]
        mw = max(abs(mx2 - mx1), fw * 0.3)
        cx_m, cy_m = (mx1 + mx2) / 2, (my1 + my2) / 2
        box = (
            int(max(0, cx_m - mw * 0.8)),
            int(max(0, cy_m - fh * 0.12)),
            int(min(w, cx_m + mw * 0.8)),
            int(min(h, cy_m + fh * 0.28)),
        )
        # The eyes band moves with the head but not with talking: used to tell a talking
        # mouth from a head that is simply moving (someone walking past the camera).
        eyes = (
            int(max(0, x + fw * 0.1)),
            int(max(0, min(f[5], f[7]) - fh * 0.12)),
            int(min(w, x + fw * 0.9)),
            int(min(h, max(f[5], f[7]) + fh * 0.08)),
        )
        out.append({"cx": float((x + fw / 2) / w), "cy": float((y + fh / 2) / h), "w": float(fw / w), "score": float(score), "mouth": box, "eyes": eyes})
    return out


def mouth_motion(a, b, box):
    x1, y1, x2, y2 = box
    if x2 - x1 < 2 or y2 - y1 < 2:
        return 0.0
    return float(np.mean(cv2.absdiff(a[y1:y2, x1:x2], b[y1:y2, x1:x2])))


def clip_track(cap, det, start, length, step, fps):
    times = [min(length, k * step) for k in range(int(math.ceil(length / step)) + 1)]
    gap = max(1, int(round(fps * 0.1)))  # second frame ~0.1 s later, to see the mouth move
    cap.set(cv2.CAP_PROP_POS_MSEC, start * 1000)
    want = {int(round(t * fps)): i for i, t in enumerate(times)}
    want_after = {k + gap: i for k, i in want.items()}
    last = max(want_after) if want_after else 0
    first_frames, after_frames = {}, {}
    for n in range(last + 1):
        ok, frame = cap.read()
        if not ok:
            break
        if n in want or n in want_after:
            h, w = frame.shape[:2]
            small = cv2.resize(frame, (WORK_W, int(h * WORK_W / w)))
            if n in want:
                first_frames[want[n]] = small
            if n in want_after:
                after_frames[want_after[n]] = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)

    # 1. Faces at every sample, with how much the mouth moves beyond the head itself.
    seen = []  # per sample: list of faces
    for i, _t in enumerate(times):
        frame = first_frames.get(i)
        faces = detect(det, frame) if frame is not None else []
        nxt = after_frames.get(i)
        if faces and nxt is not None:
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            for f in faces:
                m, e = mouth_motion(gray, nxt, f["mouth"]), mouth_motion(gray, nxt, f["eyes"])
                f["talk"] = max(0.0, m - e)
                f["live"] = (m + e) / 2  # a photo on a screen or poster barely changes at all
        for f in faces:
            f.setdefault("talk", 0.0)
            f.setdefault("live", 1.0)
        seen.append(faces)

    # 2. Group faces into people by position (a person stays at about the same x).
    tracks = []  # {"xs": {sample: cx}, "talk": [..], "w": [..]}
    for i, faces in enumerate(seen):
        for f in faces:
            near = [tr for tr in tracks if abs(tr["last"] - f["cx"]) < max(0.06, f["w"] * 1.2) and i not in tr["xs"]]
            tr = min(near, key=lambda tr: abs(tr["last"] - f["cx"])) if near else None
            if tr is None:
                tr = {"xs": {}, "talk": {}, "sc": {}, "live": {}, "w": {}, "cy": {}, "last": f["cx"]}
                tracks.append(tr)
            tr["xs"][i] = f["cx"]
            tr["talk"][i] = f["talk"]
            tr["sc"][i] = f["score"]
            tr["live"][i] = f["live"]
            tr["w"][i] = f["w"]
            tr["cy"][i] = f["cy"]
            tr["last"] = f["cx"]

    n = len(times)
    if not tracks:
        return {"t": [0.0], "x": [0.5], "wide": True}

    # 3. Pick a person per ~3 s window: someone who stays in the shot, holds still and talks.
    #    People walking past are only there briefly and move a lot, so they score low.
    def score(tr, lo, hi):
        idx = [k for k in tr["xs"] if lo <= k < hi]
        if not idx:
            return -1
        presence = len(idx) / max(1, hi - lo)
        xs_ = [tr["xs"][k] for k in idx]
        spread = (max(xs_) - min(xs_)) if len(xs_) > 1 else 0.0
        conf = float(np.mean([tr["sc"][k] for k in idx]))
        # Mouth movement is noisy (compression, small faces): it only tips the balance
        # between people who are equally present and still, e.g. a panel on a sofa.
        talk = float(np.median([tr["talk"][k] for k in idx]))
        alive = 1.0 if float(np.median([tr["live"][k] for k in idx])) >= LIVE_MIN else 0.02
        # Faces low in the picture belong to the audience in front of the camera, cut off by
        # the frame edge; the people on stage or on camera sit higher.
        front = 0.15 if float(np.median([tr["cy"][k] for k in idx])) > FRONT_Y else 1.0
        return front * alive * presence * presence * conf ** 4 * (1.0 + 0.04 * talk) / (1.0 + 25.0 * spread)

    win = max(2, int(round(4.0 / step)))
    xs = [None] * n
    cur = None
    chosen = []
    for lo in range(0, n, win):
        hi = min(n, lo + win)
        ranked = sorted(tracks, key=lambda tr: score(tr, lo, hi), reverse=True)
        best = ranked[0] if score(ranked[0], lo, hi) > MIN_SCORE else None
        if best is None:
            continue
        # Stay with the current person unless the new one is clearly better.
        if cur is not None and cur is not best and score(cur, lo, hi) > 0 and score(best, lo, hi) < score(cur, lo, hi) * 1.5:
            best = cur
        cur = best
        chosen.append(best)
        for k in range(lo, hi):
            xs[k] = best["xs"].get(k)
    # Nobody worth following (only the audience, a photo, or no faces): show the whole frame.
    if not chosen:
        return {"t": [0.0], "x": [0.5], "wide": True}
    # Fill gaps (no face) from neighbours, centre if nothing was ever found.
    known = [x for x in xs if x is not None]
    if not known:
        return {"t": [0.0], "x": [0.5], "wide": True}
    prev = known[0]
    filled = []
    for x in xs:
        prev = x if x is not None else prev
        filled.append(prev)
    # Hold still unless the face moves noticeably: no wobble from detection noise.
    held, out = filled[0], []
    for x in filled:
        if abs(x - held) > 0.06:
            held = x
        out.append(round(held, 4))
    # Where the followed face sits up/down and how big it is (whole clip, so the crop doesn't bob):
    # used to zoom in on the speaker and keep their head in the upper part of the frame.
    cys = [tr["cy"][k] for tr in chosen for k in tr["cy"]]
    ws = [tr["w"][k] for tr in chosen for k in tr["w"]]
    return {"t": [round(t, 3) for t in times], "x": out, "wide": False,
            "y": round(float(np.median(cys)), 4), "fw": round(float(np.median(ws)), 4)}


def main():
    req = json.load(sys.stdin)
    det = cv2.FaceDetectorYN.create(req["model"], "", (320, 320), 0.6, 0.3, 50)
    cap = cv2.VideoCapture(req["video"])
    if not cap.isOpened():
        print(json.dumps({"error": "Could not open the video."}))
        return
    fps = cap.get(cv2.CAP_PROP_FPS) or 25
    step = float(req.get("step", 0.5))
    result = [clip_track(cap, det, float(c["start"]), float(c["len"]), step, fps) for c in req["clips"]]
    print(json.dumps(result))


if __name__ == "__main__":
    main()
