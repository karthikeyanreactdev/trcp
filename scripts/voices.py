"""Splits a video's sound by voice ("speaker diarization"): who speaks when, as voice 0, 1, 2…

It listens, so it works where the picture can't tell (a microphone in front of the mouth, a
speaker turned away from the camera, faces too small to see lips move).

Only the clips of a Short are listened to (all in one go, so a voice gets the same number in
every clip), not the whole video: seconds instead of minutes.

Input (stdin, JSON):  {"video": path, "seg": segmentation model.onnx, "emb": voice model.onnx,
                       "clips": [{"start": s, "len": s}], "speakers": number of people if known
                       (0 = find out), "threshold": 0.5}
Output (stdout, JSON): {"clips": [[[start, end, voice], ...] per clip, times from the clip start],
                        "voices": n}
Progress lines go to stderr as "progress 0.42".
"""
import json
import subprocess
import sys

import numpy as np
import sherpa_onnx

RATE = 16000
GAP = 1.0  # silence put between clips, so a turn never runs from one clip into the next


def sound(video, start, length):
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-ss", f"{max(0.0, start):.3f}", "-t", f"{length:.3f}", "-i", video,
         "-vn", "-ac", "1", "-ar", str(RATE), "-f", "f32le", "-"],
        capture_output=True,
    ).stdout
    return np.frombuffer(raw, dtype=np.float32)


def main():
    req = json.load(sys.stdin)
    # each clip's sound (16 kHz mono, as the models expect), one after another with a gap
    clips = req.get("clips") or []
    parts, at = [], []
    pos = 0.0
    for c in clips:
        a = sound(req["video"], float(c["start"]), float(c["len"]))
        at.append((pos, a.size / RATE))
        parts += [a, np.zeros(int(GAP * RATE), dtype=np.float32)]
        pos += a.size / RATE + GAP
    audio = np.concatenate(parts) if parts else np.zeros(0, dtype=np.float32)
    if audio.size < RATE:
        print(json.dumps({"error": "The video has no sound to listen to."}))
        return
    n = int(req.get("speakers") or 0)
    config = sherpa_onnx.OfflineSpeakerDiarizationConfig(
        segmentation=sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
            pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(model=req["seg"]),
            num_threads=4,
        ),
        embedding=sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=req["emb"], num_threads=4),
        # with the number of people unknown, voices closer than the threshold count as one person
        clustering=sherpa_onnx.FastClusteringConfig(num_clusters=n if n > 0 else -1, threshold=float(req.get("threshold", 0.5))),
        min_duration_on=0.3,
        min_duration_off=0.5,
    )
    if not config.validate():
        print(json.dumps({"error": "The voice models are missing or broken. Download them again on the Models page."}))
        return
    sd = sherpa_onnx.OfflineSpeakerDiarization(config)

    def progress(done, total):
        print(f"progress {done / max(1, total):.3f}", file=sys.stderr, flush=True)
        return 0

    result = sd.process(audio, callback=progress).sort_by_start_time()
    turns = [(s.start, s.end, int(s.speaker)) for s in result]
    out = []
    for off, length in at:
        mine = [[round(max(0.0, a - off), 2), round(min(length, b - off), 2), v] for a, b, v in turns if b > off and a < off + length]
        out.append([t for t in mine if t[1] - t[0] > 0.05])
    print(json.dumps({"clips": out, "voices": len({t[2] for t in turns})}))


if __name__ == "__main__":
    main()
