"""Makes a mild background music bed of any length, so a Short never needs licensed music.

Moods:
  upbeat     - 118 BPM, light four-on-the-floor, shaker, bright plucked chords, bass
  news       - 122 BPM, pulsing synth eighths, ticking hats, minor chords (newsroom bed)
  corporate  - 108 BPM, piano-like arpeggios, soft pad, light claps
  calm       - 84 BPM, warm pad and soft plucks, no drums (documentary)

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
    # bpm, chords (midi roots + quality), instrument settings
    "upbeat": {"bpm": 118, "prog": [(60, "maj"), (67, "maj"), (69, "min"), (65, "maj")], "drums": "four", "lead": "pluck", "bass": "eighths"},
    "news": {"bpm": 122, "prog": [(57, "min"), (53, "maj"), (60, "maj"), (55, "maj")], "drums": "tick", "lead": "pulse", "bass": "pulse"},
    "corporate": {"bpm": 108, "prog": [(62, "maj"), (69, "maj"), (71, "min"), (67, "maj")], "drums": "claps", "lead": "arp", "bass": "roots"},
    "calm": {"bpm": 84, "prog": [(57, "min"), (65, "maj"), (60, "maj"), (67, "maj")], "drums": "none", "lead": "soft", "bass": "roots"},
}


def chord(root, q):
    return [root, root + (4 if q == "maj" else 3), root + 7]


def make(mood, seconds, seed=7):
    cfg = MOODS.get(mood, MOODS["upbeat"])
    rng = np.random.default_rng(seed)
    beat = 60.0 / cfg["bpm"]
    bar = beat * 4
    total = seconds + 2.0
    buf = np.zeros((2, int(total * SR)))
    pad = np.zeros((2, buf.shape[1]))
    k = kick(rng)
    bars = int(np.ceil(total / bar))
    for b in range(bars):
        t0 = b * bar
        root, q = cfg["prog"][b % len(cfg["prog"])]
        notes = chord(root, q)
        intro = b == 0  # first bar: no drums, eases in
        # ---- pad: the whole bar, soft
        for m in notes:
            x = tone(midi(m - 12), bar + 0.3, "saw", 0.45) * env(int((bar + 0.3) * SR), a=0.4, d=0.3, s=0.7, r=0.4)
            add(pad, x * 0.05, t0, pan=(m % 3 - 1) * 0.3)
        # ---- bass
        bass_root = midi(root - 24)
        if cfg["bass"] == "eighths":
            for i in range(8):
                x = tone(bass_root, beat / 2, "tri") * env(int(beat / 2 * SR), a=0.004, d=0.15, s=0.3, r=0.04)
                add(buf, x * 0.16, t0 + i * beat / 2)
        elif cfg["bass"] == "pulse":
            for i in range(8):
                x = tone(bass_root, beat / 2, "saw", 0.35) * env(int(beat / 2 * SR), a=0.003, d=0.12, s=0.2, r=0.03)
                add(buf, x * 0.12, t0 + i * beat / 2)
        else:
            for i in (0, 2):
                x = tone(bass_root, beat * 2, "sine") * env(int(beat * 2 * SR), a=0.01, d=0.5, s=0.5, r=0.2)
                add(buf, x * 0.2, t0 + i * beat)
        # ---- lead / texture
        if cfg["lead"] == "pluck":
            pattern = [0, 1.5, 2, 3, 3.5]
            for j, p in enumerate(pattern):
                m = notes[j % 3] + 12
                x = tone(midi(m), 0.4, "saw", 0.6) * env(int(0.4 * SR), a=0.002, d=0.25, s=0.0, r=0.05)
                add(buf, x * 0.07, t0 + p * beat, pan=0.25 if j % 2 else -0.25)
        elif cfg["lead"] == "pulse":
            for i in range(8):
                m = notes[i % 3] + 12
                x = tone(midi(m), beat / 2, "saw", 0.5) * env(int(beat / 2 * SR), a=0.003, d=0.1, s=0.25, r=0.03)
                add(buf, x * 0.05, t0 + i * beat / 2, pan=0.3 if i % 2 else -0.3)
        elif cfg["lead"] == "arp":
            seq = [0, 1, 2, 1, 0, 1, 2, 1]
            for i, si in enumerate(seq):
                m = notes[si] + 12
                x = (tone(midi(m), 0.5, "sine") + 0.3 * tone(midi(m) * 2, 0.5, "sine")) * env(int(0.5 * SR), a=0.003, d=0.35, s=0.0, r=0.1)
                add(buf, x * 0.07, t0 + i * beat / 2, pan=-0.2 + 0.4 * (i % 2))
        else:  # soft
            for i, si in enumerate([0, 2, 1, 2]):
                m = notes[si] + 12
                x = tone(midi(m), 1.0, "sine") * env(int(1.0 * SR), a=0.02, d=0.8, s=0.0, r=0.2)
                add(buf, x * 0.06, t0 + i * beat, pan=-0.3 + 0.2 * i)
        # ---- drums
        if intro or cfg["drums"] == "none":
            continue
        for i in range(4):
            tb = t0 + i * beat
            if cfg["drums"] in ("four", "tick"):
                add(buf, k * (0.32 if cfg["drums"] == "four" else 0.22), tb)
            if cfg["drums"] == "claps" and i in (0, 2):
                add(buf, k * 0.22, tb)
            if cfg["drums"] == "claps" and i in (1, 3):
                add(buf, clap(rng), tb, pan=0.1)
            # hats / shaker on off-beats and sixteenths
            for s16 in range(4):
                if cfg["drums"] == "four":
                    lvl = 0.05 if s16 == 2 else 0.018
                elif cfg["drums"] == "tick":
                    lvl = 0.035 if s16 % 2 == 0 else 0.015
                else:
                    lvl = 0.02 if s16 == 2 else 0.0
                if lvl:
                    add(buf, hat(rng, 70 if s16 == 2 else 110) * lvl * 6, tb + s16 * beat / 4, pan=0.35)
    # soften the pad and the whole mix, then a gentle stereo widening via the pad
    pad[0] = lowpass(pad[0], 1800)
    pad[1] = lowpass(pad[1], 1800)
    mix = buf + pad
    mix[0] = lowpass(mix[0], 9000)
    mix[1] = lowpass(mix[1], 9000)
    mix = mix[:, : int(seconds * SR)]
    # fades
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
