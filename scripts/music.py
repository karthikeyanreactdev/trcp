"""Makes a mild background music bed of any length, so a Short never needs licensed music.

Moods:
  upbeat     - 118 BPM, four-on-the-floor, bright plucked chords, bouncing bass
  news       - 122 BPM, minor chord stabs, a ticking clock, pulsing bass (newsroom bed)
  corporate  - 104 BPM, piano arpeggios, soft pad, light claps
  calm       - 76 BPM, warm pad and bells, no drums (documentary)
  cinematic  - 68 BPM, dark swelling strings and pad, deep booms
  tech       - 126 BPM, 16th-note sequence, pumping pad, crisp hats
  lofi       - 78 BPM, swung mellow keys, laid-back drums, tape crackle
  inspire    - 96 BPM, rising piano chords and bells, soft beat

Input (stdin JSON): {"mood", "seconds", "out", "seed"}. Writes a 48 kHz stereo WAV with
fades at both ends. Levels are kept low; the render mixes it under the speech.
"""
import json
import sys
import wave

import numpy as np

SR = 48000


def env(n, a=0.005, d=0.1, s=0.0, r=0.05, sus=None):
    """ADSR envelope of n samples (s = sustain level, sus = sustain length in s)."""
    a_n, d_n, r_n = int(a * SR), int(d * SR), int(r * SR)
    sus_n = max(0, n - a_n - d_n - r_n) if sus is None else int(sus * SR)
    e = np.concatenate([
        np.linspace(0, 1, max(1, a_n), endpoint=False),
        np.linspace(1, s, max(1, d_n), endpoint=False),
        np.full(sus_n, s),
        np.linspace(s, 0, max(1, r_n)),
    ])
    out = np.zeros(n)
    out[: min(n, len(e))] = e[:n]
    return out


def midi(m):
    return 440.0 * 2 ** ((m - 69) / 12)


def tone(freq, dur, kind="saw", bright=1.0):
    n = int(dur * SR)
    t = np.arange(n) / SR
    if kind == "sine":
        return np.sin(2 * np.pi * freq * t)
    if kind == "tri":
        return 2 * np.abs(2 * ((freq * t) % 1) - 1) - 1
    # a soft saw: a few harmonics only, so it stays mellow
    out = np.zeros(n)
    for h in range(1, 7):
        out += np.sin(2 * np.pi * freq * h * t) / h * (bright ** (h - 1))
    return out * 0.6


def add(buf, x, at, pan=0.0):
    i = int(at * SR)
    if i >= buf.shape[1]:
        return
    x = x[: buf.shape[1] - i]
    buf[0, i : i + len(x)] += x * (1 - max(0, pan))
    buf[1, i : i + len(x)] += x * (1 + min(0, pan))


def kick(rng):
    n = int(0.35 * SR)
    t = np.arange(n) / SR
    f = 50 + 90 * np.exp(-t * 30)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 9)


def hat(rng, dec=60):
    n = int(0.08 * SR)
    t = np.arange(n) / SR
    x = rng.standard_normal(n)
    x = np.diff(np.concatenate([[0], x]))  # brighter
    return x * np.exp(-t * dec) * 0.5


def clap(rng):
    n = int(0.2 * SR)
    t = np.arange(n) / SR
    x = rng.standard_normal(n)
    e = np.exp(-t * 25) + 0.6 * np.exp(-((t - 0.012) * 300) ** 2) + 0.5 * np.exp(-((t - 0.024) * 300) ** 2)
    return x * e * 0.35


def lowpass(x, cut):
    # one-pole low-pass, applied twice
    a = np.exp(-2 * np.pi * cut / SR)
    for _ in range(2):
        y = np.empty_like(x)
        acc = 0.0
        # vectorised via lfilter-like recursion using scipy if present
        try:
            from scipy.signal import lfilter

            y = lfilter([1 - a], [1, -a], x)
        except Exception:
            for i, v in enumerate(x):
                acc = (1 - a) * v + a * acc
                y[i] = acc
        x = y
    return x


MOODS = {
    # bpm, chords (midi roots + quality), and the parts that give each mood its own sound
    "upbeat": {"bpm": 118, "prog": [(60, "maj"), (67, "maj"), (69, "min"), (65, "maj")], "pad": ("saw", 1800, 0.04), "lead": "pluck", "bass": "eighths", "drums": "four"},
    "news": {"bpm": 122, "prog": [(57, "min"), (53, "maj"), (60, "maj"), (55, "maj")], "pad": ("saw", 900, 0.05), "lead": "stabs", "bass": "pulse", "drums": "news"},
    "corporate": {"bpm": 104, "prog": [(62, "maj"), (69, "maj"), (71, "min"), (67, "maj")], "pad": ("tri", 2400, 0.035), "lead": "piano", "bass": "roots", "drums": "claps"},
    "calm": {"bpm": 76, "prog": [(57, "min"), (65, "maj"), (60, "maj"), (67, "maj")], "pad": ("tri", 1200, 0.07), "lead": "bells", "bass": "long", "drums": "none"},
    "cinematic": {"bpm": 68, "prog": [(50, "min"), (46, "maj"), (53, "maj"), (48, "maj")], "pad": ("saw", 700, 0.09), "lead": "strings", "bass": "long", "drums": "boom"},
    "tech": {"bpm": 126, "prog": [(57, "min"), (57, "min"), (53, "maj"), (55, "maj")], "pad": ("square", 1500, 0.035), "lead": "seq16", "bass": "offbeat", "drums": "tech"},
    "lofi": {"bpm": 78, "prog": [(62, "min7"), (55, "maj7"), (60, "maj7"), (57, "min7")], "pad": ("tri", 1000, 0.04), "lead": "keys", "bass": "roots", "drums": "lofi", "swing": 0.16, "crackle": True},
    "inspire": {"bpm": 96, "prog": [(60, "maj"), (67, "maj"), (69, "min"), (65, "maj")], "pad": ("saw", 2200, 0.04), "lead": "rising", "bass": "eighths", "drums": "soft"},
}


def chord(root, q):
    third = 4 if q.startswith("maj") else 3
    out = [root, root + third, root + 7]
    if q == "maj7":
        out.append(root + 11)
    elif q == "min7":
        out.append(root + 10)
    return out


def square(freq, dur):
    n = int(dur * SR)
    t = np.arange(n) / SR
    out = np.zeros(n)
    for h in range(1, 10, 2):
        out += np.sin(2 * np.pi * freq * h * t) / h
    return out * 0.7


def piano(freq, dur):
    """a struck string: bright at first, the upper harmonics dying sooner"""
    n = int(dur * SR)
    t = np.arange(n) / SR
    out = np.zeros(n)
    for h, a in ((1, 1.0), (2, 0.5), (3, 0.25), (4, 0.12), (5, 0.06)):
        out += a * np.sin(2 * np.pi * freq * h * t * (1 + 0.0004 * h)) * np.exp(-t * (2.2 + h * 1.6))
    return out * 0.8


def bell(freq, dur):
    n = int(dur * SR)
    t = np.arange(n) / SR
    return (np.sin(2 * np.pi * freq * t) + 0.4 * np.sin(2 * np.pi * freq * 2.76 * t) * np.exp(-t * 3) + 0.2 * np.sin(2 * np.pi * freq * 5.4 * t) * np.exp(-t * 6)) * np.exp(-t * 1.6)


def snare(rng, tone_hz=190):
    n = int(0.22 * SR)
    t = np.arange(n) / SR
    noise = lowpass(rng.standard_normal(n), 5000) * np.exp(-t * 18)
    body = np.sin(2 * np.pi * tone_hz * t) * np.exp(-t * 30)
    return (noise * 0.5 + body * 0.4) * 0.6


def tick():
    n = int(0.03 * SR)
    t = np.arange(n) / SR
    return np.sin(2 * np.pi * 2400 * t) * np.exp(-t * 160)


def boom():
    n = int(1.6 * SR)
    t = np.arange(n) / SR
    f = 38 + 50 * np.exp(-t * 6)
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 2.2)


def make(mood, seconds, seed=7):
    cfg = MOODS.get(mood, MOODS["upbeat"])
    rng = np.random.default_rng(seed)
    beat = 60.0 / cfg["bpm"]
    bar = beat * 4
    total = seconds + 2.0
    buf = np.zeros((2, int(total * SR)))
    pad = np.zeros((2, buf.shape[1]))
    k = kick(rng)
    sn = snare(rng)
    swing = cfg.get("swing", 0.0)
    sw = lambda i8: (beat / 2) * swing if i8 % 2 else 0.0  # late off-beat eighths (lo-fi)
    bars = int(np.ceil(total / bar))
    pkind, pcut, plvl = cfg["pad"]
    for b in range(bars):
        t0 = b * bar
        root, q = cfg["prog"][b % len(cfg["prog"])]
        notes = chord(root, q)
        intro = b == 0  # first bar: no drums, eases in
        # ---- pad: the whole bar
        for m in notes:
            src = square(midi(m - 12), bar + 0.4) if pkind == "square" else tone(midi(m - 12), bar + 0.4, pkind, 0.5)
            atk = 0.9 if cfg["lead"] in ("strings",) else 0.4
            add(pad, src * env(len(src), a=atk, d=0.3, s=0.75, r=0.5) * plvl, t0, pan=(m % 3 - 1) * 0.35)
        # ---- bass
        br = midi(root - 24)
        if cfg["bass"] == "eighths":
            for i in range(8):
                x = tone(br, beat / 2, "tri") * env(int(beat / 2 * SR), a=0.004, d=0.15, s=0.3, r=0.04)
                add(buf, x * 0.16, t0 + i * beat / 2 + sw(i))
        elif cfg["bass"] == "pulse":
            for i in range(8):
                x = tone(br, beat / 2, "saw", 0.35) * env(int(beat / 2 * SR), a=0.003, d=0.12, s=0.2, r=0.03)
                add(buf, x * 0.12, t0 + i * beat / 2)
        elif cfg["bass"] == "offbeat":
            for i in range(4):
                x = square(br, beat / 2) * env(int(beat / 2 * SR), a=0.003, d=0.1, s=0.4, r=0.03)
                add(buf, lowpass(x, 600) * 0.2, t0 + i * beat + beat / 2)
        elif cfg["bass"] == "long":
            x = tone(br, bar, "sine") * env(int(bar * SR), a=0.3, d=0.5, s=0.7, r=0.4)
            add(buf, x * 0.18, t0)
        else:
            for i in (0, 2):
                x = tone(br, beat * 2, "sine") * env(int(beat * 2 * SR), a=0.01, d=0.5, s=0.5, r=0.2)
                add(buf, x * 0.2, t0 + i * beat + sw(i * 2))
        # ---- lead: what each mood is recognised by
        lead = cfg["lead"]
        if lead == "pluck":
            for j, p in enumerate([0, 1.5, 2, 3, 3.5]):
                m = notes[j % 3] + 12
                x = tone(midi(m), 0.4, "saw", 0.6) * env(int(0.4 * SR), a=0.002, d=0.25, s=0.0, r=0.05)
                add(buf, x * 0.08, t0 + p * beat, pan=0.25 if j % 2 else -0.25)
        elif lead == "stabs":
            # short minor-chord stabs on an urgent off-beat pattern
            for p in (0, 0.75, 1.5, 2.5, 3.25):
                for m in notes:
                    x = tone(midi(m + 12), 0.18, "saw", 0.7) * env(int(0.18 * SR), a=0.002, d=0.12, s=0.0, r=0.03)
                    add(buf, x * 0.045, t0 + p * beat, pan=-0.2)
        elif lead == "piano":
            for i, si in enumerate([0, 1, 2, 1, 0, 2, 1, 2]):
                m = notes[si] + 12
                add(buf, piano(midi(m), 1.2) * 0.09, t0 + i * beat / 2, pan=-0.2 + 0.4 * (i % 2))
        elif lead == "bells":
            for i, si in enumerate([2, 0, 1, 0]):
                m = notes[si] + 24
                add(buf, bell(midi(m), 2.0) * 0.05, t0 + i * beat, pan=-0.3 + 0.2 * i)
        elif lead == "strings":
            # a slow melody line over the pad, swelling in
            m = notes[(b // 1) % 3] + 12
            x = tone(midi(m), bar, "saw", 0.4) * env(int(bar * SR), a=1.2, d=0.4, s=0.8, r=0.6)
            add(buf, lowpass(x, 2200) * 0.09, t0, pan=0.2)
        elif lead == "seq16":
            seq = [0, 2, 1, 2, 0, 2, 1, 2, 0, 2, 1, 2, 0, 1, 2, 1]
            for i, si in enumerate(seq):
                m = notes[si] + 12 + (12 if i in (6, 14) else 0)
                x = square(midi(m), beat / 4) * env(int(beat / 4 * SR), a=0.002, d=0.08, s=0.0, r=0.02)
                add(buf, lowpass(x, 3000) * 0.05, t0 + i * beat / 4, pan=0.3 if i % 2 else -0.3)
        elif lead == "keys":
            # mellow electric-piano chords with a slow wobble
            for p in (0, 1.5, 2.5):
                for m in notes:
                    x = tone(midi(m), 1.0, "sine") * env(int(1.0 * SR), a=0.01, d=0.8, s=0.2, r=0.2)
                    tt = np.arange(len(x)) / SR
                    x = x * (1 + 0.25 * np.sin(2 * np.pi * 5 * tt))
                    add(buf, x * 0.035, t0 + p * beat + sw(int(p * 2)), pan=-0.15)
        elif lead == "rising":
            # piano chords every beat, the top note climbing through the bar
            for i in range(4):
                for m in notes:
                    add(buf, piano(midi(m), 1.0) * 0.04, t0 + i * beat)
                add(buf, bell(midi(notes[i % 3] + 24 + (2 if i == 3 else 0)), 1.2) * 0.04, t0 + i * beat + beat / 2, pan=0.3)
        # ---- drums
        dr = cfg["drums"]
        if intro or dr == "none":
            continue
        for i in range(4):
            tb = t0 + i * beat
            if dr == "four":
                add(buf, k * 0.32, tb)
                add(buf, hat(rng, 70) * 0.12, tb + beat / 2, pan=0.35)
            elif dr == "news":
                if i in (0, 2):
                    add(buf, k * 0.28, tb)
                add(buf, tick() * 0.05, tb, pan=0.4)  # the clock
                add(buf, tick() * 0.025, tb + beat / 2, pan=0.4)
            elif dr == "claps":
                if i in (0, 2):
                    add(buf, k * 0.22, tb)
                else:
                    add(buf, clap(rng) * 0.45, tb, pan=0.1)
            elif dr == "boom":
                if i == 0 and b % 2 == 0:
                    add(buf, boom() * 0.45, tb)
            elif dr == "tech":
                add(buf, k * 0.3, tb)
                if i in (1, 3):
                    add(buf, clap(rng) * 0.8, tb)
                for s16 in range(4):
                    add(buf, hat(rng, 140) * (0.07 if s16 % 2 else 0.035), tb + s16 * beat / 4, pan=0.3)
            elif dr == "lofi":
                if i in (0, 2):
                    add(buf, lowpass(k, 900) * 0.3, tb + (beat * 0.04 if i == 2 else 0))
                else:
                    add(buf, lowpass(sn, 3000) * 0.5, tb + beat * 0.03)
                add(buf, lowpass(hat(rng, 50), 4000) * 0.06, tb + beat / 2 + sw(1), pan=0.3)
            elif dr == "soft":
                if i == 0:
                    add(buf, k * 0.22, tb)
                if i == 2:
                    add(buf, lowpass(sn, 4000) * 0.35, tb)
    # tape crackle under lo-fi
    if cfg.get("crackle"):
        n = buf.shape[1]
        dots = rng.random(n) < 0.0006
        buf += np.vstack([dots * rng.standard_normal(n) * 0.05] * 2) + np.vstack([lowpass(rng.standard_normal(n), 2500) * 0.004] * 2)
    pad[0] = lowpass(pad[0], pcut)
    pad[1] = lowpass(pad[1], pcut)
    # a pumping pad for tech (ducks on every beat)
    if cfg["drums"] == "tech":
        t = np.arange(pad.shape[1]) / SR
        pad *= 0.35 + 0.65 * np.clip(((t % beat) / beat) * 2.2, 0, 1)
    mix = buf + pad
    mix[0] = lowpass(mix[0], 9000)
    mix[1] = lowpass(mix[1], 9000)
    mix = mix[:, : int(seconds * SR)]
    n = mix.shape[1]
    fi, fo = min(n, int(1.0 * SR)), min(n, int(2.0 * SR))
    mix[:, :fi] *= np.linspace(0, 1, fi)
    mix[:, n - fo :] *= np.linspace(1, 0, fo)
    # same loudness for every mood (about -22 dBFS RMS), peaks kept under -3 dBFS
    rms = np.sqrt(np.mean(mix ** 2)) or 1
    mix = mix * (10 ** (-22 / 20) / rms)
    peak = np.max(np.abs(mix))
    if peak > 0.7:
        mix = np.tanh(mix / 0.7) * 0.7
    return mix


def main():
    q = json.load(sys.stdin)
    mix = make(q.get("mood", "upbeat"), float(q["seconds"]), int(q.get("seed", 7)))
    data = (np.clip(mix.T, -1, 1) * 32767).astype("<i2").tobytes()
    with wave.open(q["out"], "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(data)


if __name__ == "__main__":
    main()
