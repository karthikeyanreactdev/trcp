"""Signals v1 · Graphic video: where the face is, so the speaker's crop (split screen, corner inset)
keeps the head in the picture.

Input (stdin, JSON):  {"video": path, "model": yunet.onnx, "windows": [[t0, t1], ...], "step": 0.5}
Output (stdout, JSON): one entry per window: {"x": 0-1, "y": 0-1, "h": 0-1} (the face's centre and
height as shares of the frame), or null when no face was found in that window.
In each sampled frame the biggest clear face counts (the one on camera); a window's answer is the
median of its samples, so a passing hand or a blink doesn't move the crop.
"""
import json
import sys

import cv2
import numpy as np


def main():
    job = json.load(sys.stdin)
    cap = cv2.VideoCapture(job["video"])
    W = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)); H = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    scale = min(1.0, 960 / max(W, H))
    w, h = int(W * scale), int(H * scale)
    det = cv2.FaceDetectorYN.create(job["model"], "", (w, h), 0.6, 0.3, 50)
    step = float(job.get("step", 0.5))
    out = []
    for t0, t1 in job["windows"]:
        xs, ys, hs = [], [], []
        t = t0 + min(step / 2, (t1 - t0) / 2)
        while t < t1:
            cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000)
            ok, frame = cap.read()
            t += step
            if not ok: continue
            if scale < 1: frame = cv2.resize(frame, (w, h))
            _, faces = det.detect(frame)
            if faces is None or not len(faces): continue
            f = max(faces, key=lambda r: r[2] * r[3] * r[14])
            xs.append((f[0] + f[2] / 2) / w); ys.append((f[1] + f[3] / 2) / h); hs.append(f[3] / h)
        out.append({"x": float(np.median(xs)), "y": float(np.median(ys)), "h": float(np.median(hs))} if xs else None)
    print(json.dumps(out))


if __name__ == "__main__":
    main()
