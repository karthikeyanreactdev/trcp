"""The beat of a music file: its period and where the first beat falls (numpy only).

Input (stdin JSON): {"file": path, "seconds": 120}
Output (stdout JSON): {"period": s, "phase": s, "bpm": n, "strength": 0..1}

The sound's onsets (rises in loudness per frequency band, 23 ms frames) are folded over every
tempo from 70 to 180 BPM: the tempo whose period lines the onsets up best wins, then it is
refined (0.02 BPM) by how much onset energy its beats catch over the whole stretch, and the
phase where its beats land on the most energy is taken. Made for music beds (a steady tempo);
`strength` says how clear the beat was (about 0.1 or less: no clear beat).
"""
import json
import subprocess
import sys

import numpy as np

SR = 22050
HOP = 512


def load(path, seconds):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-t", str(seconds), "-i", path, "-vn", "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32)


def onsets(x, top_hz=None):
    """Onset strength per frame; top_hz: only the bands below it (the kick and bass)."""
    n = 2048
    frames = 1 + max(0, (len(x) - n) // HOP)
    win = np.hanning(n).astype(np.float32)
    idx = np.arange(n)[None, :] + HOP * np.arange(frames)[:, None]
    spec = np.abs(np.fft.rfft(x[idx] * win, axis=1))
    if top_hz:
        spec = spec[:, : max(2, int(top_hz / (SR / n)))]
    spec = np.log1p(100 * spec)
    flux = np.maximum(0, np.diff(spec, axis=0)).sum(axis=1)
    flux = np.concatenate([[0], flux])
    flux -= np.convolve(flux, np.ones(16) / 16, mode="same")  # rises above the local level only
    return np.maximum(0, flux)


def main():
    job = json.load(sys.stdin)
    x = load(job["file"], job.get("seconds", 120))
    if len(x) < SR * 4:
        print(json.dumps({"error": "too short"}))
        return
    o = onsets(x)
    fps = SR / HOP
    # a frame's time is its centre; its onset is the rise since the frame before
    frames = (np.arange(len(o)) * HOP + 2048 / 2 - HOP / 2) / SR

    # 1. coarse: how well the onsets line up with themselves one, two and four beats later
    best = None
    for bpm in np.arange(70, 180.5, 0.5):
        lag = fps * 60 / bpm
        score = 0
        for k in (1, 2, 4):
            L = lag * k
            i = np.arange(len(o) - int(L) - 1)
            j = (i + L).astype(int)
            fr = L % 1
            score += (o[i] * (o[j] * (1 - fr) + o[j + 1] * fr)).sum() / k
        # music beds sit around 110 BPM: a gentle preference there (as librosa's tempo prior)
        score *= np.exp(-0.5 * (np.log2(bpm / 110) / 0.5) ** 2)
        if best is None or score > best[0]:
            best = (score, bpm)

    def comb(period, sig=o):
        # the onset energy on the beats, for every phase of this period (per beat)
        phases = np.arange(0, period, 0.005)
        e = np.array([np.interp(np.arange(ph, frames[-1], period), frames, sig).sum() for ph in phases])
        return phases, e / max(1.0, frames[-1] / period)

    # 2. fine: a 0.5 BPM error would drift a quarter second in a minute
    fine = None
    for b in np.arange(best[1] - 2.5, best[1] + 2.5001, 0.02):
        phases, e = comb(60 / b)
        if fine is None or e.max() > fine[0]:
            fine = (e.max(), b, phases, e)
    _, bpm, phases, energy = fine
    period = 60 / bpm
    ph = float(phases[int(energy.argmax())])
    strength = float((energy.max() - np.median(energy)) / (energy.max() + 1e-9))
    # where the beat falls: hats and shakers often sit between the beats and outshine them in
    # the full sound; the kick and bass (below 150 Hz) mark the beat itself when there are any
    lo_ph, lo_e = comb(period, onsets(x, 150))
    if (lo_e.max() - np.median(lo_e)) / (lo_e.max() + 1e-9) > 0.6:
        ph = float(lo_ph[int(lo_e.argmax())])
    # an onset peaks a little after the hit itself (its attack): measured 30 ms on synthesised beds
    ph = (ph + 0.03) % period
    print(json.dumps({"period": round(period, 5), "phase": round(ph, 4), "bpm": round(float(bpm), 2), "strength": round(strength, 3)}))


if __name__ == "__main__":
    main()
