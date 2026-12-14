"""Sound effects for Shorts, made with numpy (no files to download, nothing licensed).

Input (stdin JSON): {"dir": folder}. Writes there, once (48 kHz stereo 16-bit WAV):
  whoosh.wav  0.9 s  filtered noise sweeping up then down, loudest at 0.6 s (put that on the cut)
  swish.wav   0.35 s a short bright air sound (a word in big type appearing)
  boom.wav    1.6 s  a low hit falling from 70 to 38 Hz (the opening, the end card)
Output (stdout JSON): {"whoosh": {"file", "peak"}, ...}: peak = seconds from the file start to its loudest moment.
"""
import json
import os
import sys
import wave

import numpy as np

SR = 48000


def save(path, x):
    x = x / (np.max(np.abs(x)) + 1e-9) * 0.7
    st = np.stack([x, x], axis=1)
    data = (st * 32767).astype("<i2").tobytes()
    tmp = path + ".tmp"
    with wave.open(tmp, "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(data)
    os.replace(tmp, path)


def sweep_noise(n, f0, f1, q, rng):
    """White noise through a band-pass whose centre moves from f0 to f1 (one-pole pair per sample)."""
    noise = rng.standard_normal(n)
    fc = np.geomspace(f0, f1, n)
    out = np.zeros(n)
    lp1 = lp2 = 0.0
    for i in range(n):
        a = 1 - np.exp(-2 * np.pi * fc[i] / SR)
        b = 1 - np.exp(-2 * np.pi * fc[i] / q / SR)
        lp1 += a * (noise[i] - lp1)  # under fc
        lp2 += b * (noise[i] - lp2)  # under fc / q
        out[i] = lp1 - lp2  # the band between
    return out


def whoosh(rng):
    n = int(0.9 * SR)
    peak = 0.6
    up = sweep_noise(int(peak * SR), 300, 4000, 4, rng)
    down = sweep_noise(n - len(up), 4000, 600, 4, rng)
    x = np.concatenate([up, down])
    t = np.arange(n) / SR
    env = np.where(t < peak, (t / peak) ** 2.5, np.exp(-(t - peak) / 0.09))
    return x * env, peak


def swish(rng):
    n = int(0.35 * SR)
    x = sweep_noise(n, 2500, 7000, 3, rng)
    t = np.arange(n) / SR
    env = np.minimum(1, t / 0.04) * np.exp(-t / 0.08)
    return x * env, 0.04


def boom(rng):
    n = int(1.6 * SR)
    t = np.arange(n) / SR
    f = 38 + 32 * np.exp(-t / 0.18)
    ph = 2 * np.pi * np.cumsum(f) / SR
    body = np.sin(ph) * np.exp(-t / 0.55)
    click = rng.standard_normal(n) * np.exp(-t / 0.008) * 0.25
    x = np.tanh(1.6 * (body + click))
    return x * np.minimum(1, t / 0.004), 0.01


def main():
    job = json.load(sys.stdin)
    d = job["dir"]
    os.makedirs(d, exist_ok=True)
    rng = np.random.default_rng(11)
    out = {}
    for name, fn in (("whoosh", whoosh), ("swish", swish), ("boom", boom)):
        path = os.path.join(d, name + ".wav")
        x, peak = fn(rng)
        if not os.path.exists(path):
            save(path, x)
        out[name] = {"file": path, "peak": peak}
    print(json.dumps(out))


if __name__ == "__main__":
    main()
