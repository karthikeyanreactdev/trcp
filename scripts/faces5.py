"""v4 copy of faces.py (full-size frames). Finds where the speaking person is in each clip, for 9:16 Shorts that follow the speaker.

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

# v4: the full 1080p picture (v2/v3 shrink it to 1280). In a wide hall shot faces are only 30-40
# px; shrunk, their mouths are a few pixels and the voice-to-seat match picks the wrong person.
WORK_W = 1920
FRONT_Y = 0.72  # below this, a face is audience when the panel sits in a row above it
FRONT_LOW = 0.88  # below this, always audience (cut off by the frame edge)
SMALL_PX = 60  # faces smaller than this at full size: also looked for on a 2x frame
SCREEN_RATIO = 1.4  # a row of faces this much bigger, above the panel: photos on the backdrop screen
CLOSE_W = 0.07  # one face this wide (of the frame): a close-up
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
        out.append({"cx": float((x + fw / 2) / w), "cy": float((y + fh / 2) / h), "w": float(fw / w), "score": float(score), "mouth": box, "eyes": eyes,
                    "raw": f[:15].copy(), "fw_px": float(fw), "fw_img": w})
    return out


def rows_of(faces):
    """Faces grouped into rows by height in the picture (top first)."""
    rows = []
    for f in sorted(faces, key=lambda f: f["cy"]):
        if rows and abs(f["cy"] - rows[-1][-1]["cy"]) < 0.07:
            rows[-1].append(f)
        else:
            rows.append([f])
    return rows


def off_screen(faces):
    """Leaves out the photos on a backdrop screen: a row of faces above the panel's row whose faces
    are clearly bigger than the panel's (a standing person keeps their seat: same face size). On a
    moving camera these photos move too, so the 'does it change' test can't tell them."""
    inside = [f for f in faces if f["cy"] <= FRONT_LOW]
    rows = rows_of(inside)
    if len(rows) < 2:
        return faces
    low = float(np.median([f["w"] for f in rows[-1]]))
    drop = set()
    for r in rows[:-1]:
        if float(np.median([f["w"] for f in r])) >= SCREEN_RATIO * low:
            drop.update(id(f) for f in r)
    return [f for f in faces if id(f) not in drop]


def layout_of(faces):
    """close: one clear face (a close-up); group: several people; none: nobody."""
    inside = sorted((f for f in faces if f["cy"] <= FRONT_LOW), key=lambda f: -f["w"])
    if not inside:
        return "none"
    if inside[0]["w"] >= CLOSE_W and (len(inside) == 1 or inside[0]["w"] >= 1.8 * inside[1]["w"]):
        return "close"
    return "group" if len(inside) >= 2 else "one"


def layout_cuts(kinds, times, hold=3.0):
    """Where the picture changes between a close-up and a group shot with no hard cut (a PTZ camera
    zooming): the times where both sides hold their layout for at least `hold` seconds."""
    runs = []
    for i, k in enumerate(kinds):
        if k == "none":
            continue
        if runs and runs[-1][0] == k:
            runs[-1][2] = i
        else:
            runs.append([k, i, i])
    # short runs (a head turned, a face missed) join their neighbours
    runs = [r for r in runs if times[r[2]] - times[r[1]] >= 1.0] or runs
    merged = []
    for r in runs:
        if merged and merged[-1][0] == r[0]:
            merged[-1][2] = r[2]
        else:
            merged.append(list(r))
    cuts = []
    for a, b in zip(merged, merged[1:]):
        if {a[0], b[0]} == {"close", "group"} and times[a[2]] - times[a[1]] >= hold - 0.5 and times[b[2]] - times[b[1]] >= hold - 0.5:
            cuts.append(round((times[a[2]] + times[b[1]]) / 2, 2))
    return cuts


def mouth_motion(a, b, box):
    x1, y1, x2, y2 = box
    if x2 - x1 < 2 or y2 - y1 < 2:
        return 0.0
    return float(np.mean(cv2.absdiff(a[y1:y2, x1:x2], b[y1:y2, x1:x2])))


FACE_MATCH = 0.30  # SFace cosine: the same person (measured: right seat 0.93, others <= 0.31)


def clip_track(cap, det, start, length, step, fps, rec=None, rec_want=None):
    times = [min(length, k * step) for k in range(int(math.ceil(length / step)) + 1)]
    gap = max(1, int(round(fps * 0.07)))  # mouth looked at over 4 frames ~0.07 s apart
    cap.set(cv2.CAP_PROP_POS_MSEC, start * 1000)
    want = {int(round(t * fps)): i for i, t in enumerate(times)}
    last = (max(want) if want else 0) + 3 * gap
    # 1. Faces at every sample. How much each mouth moves is measured on the full-size picture
    #    over 4 frames (a talking mouth keeps changing, a listening one barely does), minus how
    #    much the eyes move (a head turning or someone walking moves both).
    seen = [[] for _ in times]
    open_ = []  # (sample, faces, [mouth stacks], [eye stacks]) still collecting frames
    up = None  # faces looked for on a 2x frame too (small faces in a wide shot): decided on the first samples
    tries = []
    for n in range(last + 1):
        if not cap.grab():
            break
        need = n in want or any(n - o[0] in (gap, 2 * gap, 3 * gap) for o in open_)
        if not need:
            continue
        ok, frame = cap.retrieve()
        if not ok:
            break
        h, w = frame.shape[:2]
        k = w / WORK_W
        gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        if n in want:
            small = cv2.resize(frame, (WORK_W, int(h * WORK_W / w)))
            faces = detect(det, small)
            img = small
            tiny = not faces or max(f["fw_px"] for f in faces) * k < SMALL_PX
            # (the face match also needs the bigger faces: a 38 px face matches its photo far less surely)
            if tiny and (up is not False or rec is not None):
                big = cv2.resize(small, None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC)
                faces2 = detect(det, big)
                if up is None:
                    tries.append(len(faces2) > len(faces))
                    if len(tries) >= 3:
                        up = sum(tries) >= 2
                if len(faces2) > len(faces) or (rec is not None and len(faces2) >= len(faces)):
                    faces, img = faces2, big
            faces = off_screen(faces)
            kk = w / img.shape[1]
            for f in faces:
                f["mb"] = tuple(int(v * kk) for v in f["mouth"])
                f["eb"] = tuple(int(v * kk) for v in f["eyes"])
                f["ms"], f["es"] = [], []
                if rec is not None and f["fw_px"] >= 24:
                    try:
                        f["crop"] = rec.alignCrop(img, f["raw"])
                    except cv2.error:
                        pass
            seen[want[n]] = faces
            open_.append((n, faces))
        for o in open_:
            if n - o[0] in (0, gap, 2 * gap, 3 * gap):
                for f in o[1]:
                    x1, y1, x2, y2 = f["mb"]
                    f["ms"].append(gray[y1:y2, x1:x2].astype(np.float32))
                    x1, y1, x2, y2 = f["eb"]
                    f["es"].append(gray[y1:y2, x1:x2].astype(np.float32))
        open_ = [o for o in open_ if n - o[0] < 3 * gap]

    def wobble(stack):
        if len(stack) < 2 or stack[0].size == 0 or any(s.shape != stack[0].shape for s in stack):
            return 0.0
        return float(np.mean(np.std(np.stack(stack), axis=0)))

    for faces in seen:
        for f in faces:
            m, e = wobble(f.pop("ms")), wobble(f.pop("es"))
            f["talk"] = max(0.0, m - e)
            f["live"] = (m + e) / 2  # a photo on a screen or poster barely changes at all

    # 2. Group faces into people by position (a person stays at about the same x).
    tracks = []  # {"xs": {sample: cx}, "talk": [..], "w": [..]}
    for i, faces in enumerate(seen):
        for f in faces:
            near = [tr for tr in tracks if abs(tr["last"] - f["cx"]) < max(0.06, f["w"] * 1.2) and i not in tr["xs"]]
            tr = min(near, key=lambda tr: abs(tr["last"] - f["cx"])) if near else None
            if tr is None:
                tr = {"xs": {}, "talk": {}, "sc": {}, "live": {}, "w": {}, "cy": {}, "crops": [], "last": f["cx"]}
                tracks.append(tr)
            if "crop" in f:
                tr["crops"].append((f["w"] * f["score"], f["crop"]))
                tr["crops"] = sorted(tr["crops"], key=lambda c: -c[0])[:3]
            tr["xs"][i] = f["cx"]
            tr["talk"][i] = f["talk"]
            tr["sc"][i] = f["score"]
            tr["live"][i] = f["live"]
            tr["w"][i] = f["w"]
            tr["cy"][i] = f["cy"]
            tr["last"] = f["cx"]

    n = len(times)
    kinds = [layout_of(faces) for faces in seen]
    cuts = layout_cuts(kinds, times)
    if not tracks:
        return {"t": [0.0], "x": [0.5], "wide": True, **({"layoutCuts": cuts} if cuts else {})}
    mid_cy = {id(tr): float(np.median(list(tr["cy"].values()))) for tr in tracks}
    seen_much = [tr for tr in tracks if len(tr["xs"]) >= 0.3 * n]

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
        cy = float(np.median([tr["cy"][k] for k in idx]))
        above = any(mid_cy[id(o)] < FRONT_Y and mid_cy[id(o)] < cy - 0.1 for o in seen_much if o is not tr)
        front = 0.15 if cy > FRONT_LOW or (cy > FRONT_Y and above) else 1.0
        return front * alive * presence * presence * conf ** 4 * (1.0 + 0.04 * talk) / (1.0 + 25.0 * spread)

    # 3. One person per clip: the speaker of a clip is nearly always one person, and a crop that
    #    jumps between panellists looks worse than any steady choice.
    #    a) someone clearly talking (their mouth moves far more than anyone else's): them.
    #    b) otherwise the face that moves far more than the others (talking with a microphone in
    #       front of the mouth still moves the head and face).
    #    c) otherwise, only when one person is in the shot: that person.
    #    d) otherwise (a panel of people sitting alike, nobody clearly talking): the whole frame,
    #       rather than guessing and showing the wrong person.
    def talk_of(tr):
        v = list(tr["talk"].values())
        return float(np.percentile(v, 75)) if len(v) >= 3 else 0.0

    people = [tr for tr in tracks if score(tr, 0, n) > MIN_SCORE]
    if not people:
        return {"t": [0.0], "x": [0.5], "wide": True}
    by_talk = sorted(people, key=talk_of, reverse=True)
    by_score = sorted(people, key=lambda tr: score(tr, 0, n), reverse=True)

    # how animated a face is overall: someone talking (even with a microphone hiding the mouth)
    # nods, turns and moves their face far more than people sitting and listening
    def anim_of(tr):
        v = list(tr["live"].values())
        return float(np.median(v)) if v else 0.0

    by_anim = sorted(people, key=anim_of, reverse=True)
    best, why, sure = None, "", 0.0
    present = [tr for tr in people if len(tr["xs"]) >= 0.3 * n]
    # with several people in the shot, a real talker's mouth moves 10+ times more than anyone
    # else's; a listener touching their chin or face only reaches a few times
    need = 6.0 if len(present) >= 2 else 2.0
    if talk_of(by_talk[0]) >= 0.3 and (len(by_talk) == 1 or talk_of(by_talk[0]) >= need * talk_of(by_talk[1])):
        best, why = by_talk[0], "talk"
        sure = talk_of(by_talk[0]) / max(0.05, talk_of(by_talk[1]) if len(by_talk) > 1 else 0.05)
    elif len(people) > 1 and anim_of(by_anim[0]) >= 1.8 * anim_of(by_anim[1]):
        best, why = by_anim[0], "anim"
        sure = anim_of(by_anim[0]) / max(0.05, anim_of(by_anim[1]))
    if best is None and len(by_talk) > 1 and by_talk[0] is by_anim[0] and talk_of(by_talk[0]) >= 0.3:
        # both signals point at the same person, each a bit ahead of everyone else: the mouth
        # moves most AND the face moves most (a mic over the mouth weakens each on its own)
        rt = talk_of(by_talk[0]) / max(0.05, talk_of(by_talk[1]))
        ra = anim_of(by_anim[0]) / max(0.05, anim_of(by_anim[1]))
        if rt >= 1.3 and ra >= 1.3:
            best, why, sure = by_talk[0], "both", min(rt, ra)
    if rec is not None and rec_want is not None:
        # the named speaker's photo: the person here whose face matches it (SFace), when clearly
        sims = []
        for tr in present:
            if not tr["crops"]:
                continue
            feats = [rec.feature(c) for _, c in tr["crops"]]
            sims.append((max(float(rec.match(fe, rec_want, cv2.FaceRecognizerSF_FR_COSINE)) for fe in feats), tr))
        sims.sort(key=lambda x: -x[0])
        if sims and sims[0][0] >= FACE_MATCH and (len(sims) == 1 or sims[0][0] - sims[1][0] >= 0.08):
            best, why, sure = sims[0][1], "face", 20.0
        face_sims = [round(x[0], 3) for x in sims]
    if best is None and len(present) <= 1:
        # nobody visibly talking: only safe when there is just one person in the shot. With
        # several, the speaker may be the one the camera can't see well (turned sideways, behind
        # a head in the audience), and the clearest face is then a listener sitting next to them.
        best, why = by_score[0], "solo"

    def follow(tr):
        xs = [tr["xs"].get(k) for k in range(n)]
        known = [x for x in xs if x is not None]
        if not known:
            return None
        prev, filled = known[0], []
        for x in xs:  # gaps (no face) filled from neighbours
            prev = x if x is not None else prev
            filled.append(prev)
        held, out = filled[0], []
        for x in filled:  # hold still unless the face moves noticeably: no wobble
            if abs(x - held) > 0.06:
                held = x
            out.append(round(held, 4))
        # where the face sits up/down and how big it is (whole clip, so the crop doesn't bob)
        return {"t": [round(t, 3) for t in times], "x": out, "wide": False,
                "y": round(float(np.median(list(tr["cy"].values()))), 4), "fw": round(float(np.median(list(tr["w"].values()))), 4)}

    wide = {"t": [0.0], "x": [0.5], "wide": True}
    if present:
        # where the row of people is (up/down), so a split screen can show them, not the slides
        wide["y"] = round(float(np.median([np.median(list(tr["cy"].values())) for tr in present])), 4)
    pick = (follow(best) if best is not None else None) or wide
    # everyone in the shot, so a later pass can follow someone else (the named speaker's seat)
    pick["people"] = [{"x": round(float(np.median(list(tr["xs"].values()))), 4), "follow": follow(tr)} for tr in present]
    pick["why"], pick["sure"] = why, round(float(sure), 2)
    if cuts:
        pick["layoutCuts"] = cuts
    if rec is not None and rec_want is not None:
        pick["faceSims"] = face_sims
    pick["picked"] = round(float(np.median(list(best["xs"].values()))), 4) if best is not None else None
    # v3: everyone's mouth movement at each moment, for the voice-to-seat pass across all clips
    pick["samples"] = {"times": [round(t, 3) for t in times], "people": [
        {"x": round(float(np.median(list(tr["xs"].values()))), 4), "fw": float(np.median(list(tr["w"].values()))), "talk": {str(i): float(v) for i, v in tr["talk"].items()}}
        for tr in present]}
    return pick


def name_key(name):
    # "Shailesh Baidwan, Group President" and "Shailesh, Maya" are the same person
    first = (name or "").split(",")[0].strip().lower()
    return first.split()[0] if first else ""


def seats_by_voice(results, clips, NEAR, MIN_TURN):
    """v3: which seat each voice belongs to, from ALL the clips together. In a wide panel shot the
    faces are tiny and one clip's mouth movement is unreliable: a moderator who nods and gestures
    can look busier than the person talking. So, seat by seat: how much more does that mouth move
    while voice V is heard than while other voices are heard? Someone who always moves scores the
    same either way; the speaker's mouth moves more exactly when their voice is on. Each voice gets
    the seat where that difference is clearly biggest; one voice per seat."""
    SMALL = 0.035  # faces narrower than this (share of the width): a wide shot of the stage
    obs = []  # (seat x, voice heard, relative mouth movement)
    xs_all = []
    for r, c in zip(results, clips):
        smp = r.get("samples") or {}
        ppl = [p for p in smp.get("people", []) if p["fw"] < SMALL]
        turns = [t for t in (c.get("turns") or []) if t[1] - t[0] >= MIN_TURN]
        if len(ppl) < 2 or not turns:
            continue
        for i, t in enumerate(smp.get("times", [])):
            v = next((tv for a, b, tv in turns if a <= t < b), None)
            vals = [(p["x"], p["talk"].get(str(i))) for p in ppl]
            vals = [(x, m) for x, m in vals if m is not None]
            if v is None or len(vals) < 2:
                continue
            mean = sum(m for _, m in vals) / len(vals)
            for x, m in vals:
                obs.append((x, v, m / max(0.05, mean)))
                xs_all.append(x)
    if not obs:
        return {}
    # seats: the x positions, grouped
    cents = []
    for x in sorted(xs_all):
        if cents and abs(cents[-1][-1] - x) < NEAR:
            cents[-1].append(x)
        else:
            cents.append([x])
    seats = [float(np.median(c)) for c in cents if len(c) >= 6]
    seat_of = lambda x: min(range(len(seats)), key=lambda j: abs(seats[j] - x)) if seats else None
    voices = sorted({v for _, v, _ in obs})
    score = {}
    for j in range(len(seats)):
        for v in voices:
            on = [m for x, vv, m in obs if seat_of(x) == j and abs(seats[j] - x) < NEAR and vv == v]
            off = [m for x, vv, m in obs if seat_of(x) == j and abs(seats[j] - x) < NEAR and vv != v]
            if len(on) >= 4 and len(off) >= 4:
                score[(j, v)] = float(np.median(on)) - float(np.median(off))
    out, used_seat, used_v = {}, set(), set()
    for (j, v), d in sorted(score.items(), key=lambda kv: -kv[1]):
        if d < 0.25 or j in used_seat or v in used_v:
            continue
        # clearly ahead of this voice's next-best seat
        rest = [dd for (jj, vv), dd in score.items() if vv == v and jj != j]
        if rest and d < max(rest) + 0.2:
            continue
        out[f"v{v}"] = seats[j]
        used_seat.add(j)
        used_v.add(v)
    return out


def by_seat(results, clips, lone=False):
    """In a panel (several people sitting in the shot) everyone keeps their seat. The clips where
    the speaker is plain to see tell which seat belongs to whom. Who that is comes from the voice
    heard (when the sound was split by voice) or else the clip's speaker name. That then decides
    the clips where the picture alone can't (the speaker turned away, a mic over the mouth, a
    listener touching their face): the frame follows the seat of whoever is heard, switching when
    the voice changes, and a guess that lands on someone else's seat becomes the whole frame."""
    NEAR = 0.035
    MIN_TURN = 1.2  # shorter turns ("yes", "thank you") don't move the frame

    def main_voice(c):
        turns = [t for t in (c.get("turns") or []) if t[1] - t[0] >= MIN_TURN]
        if not turns:
            return None
        time = {}
        for a, b, v in turns:
            time[v] = time.get(v, 0) + (b - a)
        v, t = max(time.items(), key=lambda kv: kv[1])
        return f"v{v}" if t >= 0.5 * float(c.get("len") or t) else None

    # who each clip is: its main voice (the sound) or else the name on the clip
    who = [main_voice(c) or (f"n:{name_key(c.get('speaker'))}" if name_key(c.get("speaker")) else "") for c in clips]
    votes = {}
    for r, k in zip(results, who):
        # any clear pick counts (talk: 6x anyone else, face movement: 1.8x); a seat claimed by two
        # people goes to the one with more and surer picks
        # lone (v3): a shot where only the talking person's face was found also teaches their seat,
        # when the talking was clear (in wide panel shots the others are often too small to find)
        many = len(r.get("people", [])) >= 2 or (lone and r.get("why") == "talk" and r.get("sure", 0) >= 10)
        if k and (many or r.get("why") == "face") and r.get("why") in ("talk", "anim", "both", "face") and r.get("picked") is not None:
            votes.setdefault(k, []).append((r["picked"], r["sure"]))
    # a voice and a name are the same person when they share clips: their seats join up
    for c, k in zip(clips, who):
        n = name_key(c.get("speaker"))
        if k.startswith("v") and n and f"n:{n}" in votes and k not in votes:
            votes[k] = votes[f"n:{n}"]
    voice_seat = seats_by_voice(results, clips, NEAR, MIN_TURN) if lone else {}
    if voice_seat:
        # v3: a pick that lands on a seat known to be another voice's was a listener, not this
        # speaker: it doesn't count as a vote (the speaker's other, clearer clips then decide)
        votes = {k: [(x, w) for x, w in v if not any(kk != k and abs(x - xx) < NEAR for kk, xx in voice_seat.items())] for k, v in votes.items()}
        votes = {k: v for k, v in votes.items() if v}
    seat = {k: float(np.median([x for x, _ in v])) for k, v in votes.items() if max(x for x, _ in v) - min(x for x, _ in v) < 2 * NEAR}
    # two people on one seat: one of them was a listener mistaken for the speaker. The one seen
    # there in more clips (then: more surely) keeps it.
    weight = {k: (len(votes[k]), sum(w for _, w in votes[k])) for k in seat}
    lose = {k for k in seat if any(kk != k and abs(seat[kk] - seat[k]) < NEAR and weight[kk] > weight[k] and kk[:1] == k[:1] for kk in seat)}
    seat = {k: x for k, x in seat.items() if k not in lose}
    if lone:
        # v3: seats learned from the voices across all clips win over single-clip guesses
        seat.update(voice_seat)

    out = []
    for r, c, k in zip(results, clips, who):
        r.pop("samples", None)
        people = r.pop("people", [])
        picked = r.pop("picked", None)
        if len(people) < 2 or not seat or r.get("why") == "face":
            out.append(r)
            continue

        def at_seat(key):
            x = seat.get(key)
            hit = [p for p in people if x is not None and abs(p["x"] - x) < NEAR and p["follow"]]
            return hit[0]["follow"] if hit else None

        turns = [t for t in (c.get("turns") or []) if t[1] - t[0] >= MIN_TURN]
        if turns:
            # follow whoever is heard, moment by moment
            base = next((p["follow"] for p in people if p["follow"]), None)
            times = base["t"] if base else r["t"]
            xs, ys, fws, src = [], [], [], None
            for i, t in enumerate(times):
                v = next((f"v{tv}" for a, b, tv in turns if a - 0.3 <= t < b), None)
                f = at_seat(v) if v else None
                src = f or src
                xs.append(src["x"][min(i, len(src["x"]) - 1)] if src else None)
            if any(x is not None for x in xs):
                first = next(x for x in xs if x is not None)
                xs = [first if x is None else x for x in xs]
                cur = at_seat(k) or next((f for f in (at_seat(f"v{tv}") for _, _, tv in turns) if f), None) or src
                r = {"t": times, "x": xs, "wide": False, "y": cur["y"], "fw": cur["fw"], "why": "voice"}
                out.append(r)
                continue
        mine = at_seat(k)
        if mine:
            r = {**mine, "why": "seat"}
        elif picked is not None and any(abs(picked - x) < NEAR for kk, x in seat.items() if kk != k) and (k or r.get("sure", 0) < 3):
            r = {"t": [0.0], "x": [0.5], "wide": True, "why": "other's seat", **({"y": r["y"]} if r.get("y") is not None else {})}
        out.append(r)
    return out


def main():
    req = json.load(sys.stdin)
    # topK: how many candidate boxes the detector keeps. 50 (the old value) lets a slide full of
    # big photo faces crowd out the small real faces in a wide stage shot; v3 asks for 5000.
    det = cv2.FaceDetectorYN.create(req["model"], "", (320, 320), 0.6, 0.3, int(req.get("topK", 50)))
    cap = cv2.VideoCapture(req["video"])
    if not cap.isOpened():
        print(json.dumps({"error": "Could not open the video."}))
        return
    fps = cap.get(cv2.CAP_PROP_FPS) or 25
    step = float(req.get("step", 0.5))
    rec, want = None, {}
    fid = req.get("faceId") or {}
    if fid.get("model") and fid.get("photos"):
        rec = cv2.FaceRecognizerSF.create(fid["model"], "")
        for key, photo in fid["photos"].items():
            img = cv2.imread(photo)
            if img is None:
                continue
            ph, pw = img.shape[:2]
            if max(ph, pw) > 1600:
                img = cv2.resize(img, None, fx=1600 / max(ph, pw), fy=1600 / max(ph, pw))
            faces = detect(det, img)
            if faces:
                f = max(faces, key=lambda f: f["w"])
                want[name_key(key)] = rec.feature(rec.alignCrop(img, f["raw"]))
    result = []
    for c in req["clips"]:
        w = want.get(name_key(c.get("speaker")))
        result.append(clip_track(cap, det, float(c["start"]), float(c["len"]), step, fps, rec if w is not None else None, w))
    print(json.dumps(by_seat(result, req["clips"], lone=bool(req.get("loneSeat")))))


if __name__ == "__main__":
    main()
