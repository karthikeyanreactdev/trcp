"""Indic Parler-TTS worker for Tamil Recap Studio.

Loads ai4bharat/indic-parler-tts once, then reads one JSON request per line on stdin:
  {"id": 1, "text": "...", "description": "...", "out": "/path/file.wav"}
and answers one JSON line on stdout:
  {"id": 1, "ok": true, "seconds": 4.2}   or   {"id": 1, "ok": false, "error": "..."}

Long text is split into sentences (Parler gets unstable past ~25 s of speech); the pieces
are joined with short pauses. Runs on Apple Silicon GPU (MPS) when available, else CPU.
"""
import json
import os
import re
import sys
import time

os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402
import torch  # noqa: E402
from parler_tts import ParlerTTSForConditionalGeneration  # noqa: E402
from transformers import AutoTokenizer  # noqa: E402

MODEL = os.environ.get("PARLER_MODEL", "ai4bharat/indic-parler-tts")


def say(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def log(msg):
    sys.stderr.write(f"[parler] {msg}\n")
    sys.stderr.flush()


def pick_device():
    want = os.environ.get("PARLER_DEVICE")
    if want:
        return want
    if torch.backends.mps.is_available():
        return "mps"
    return "cpu"


def split_text(text, max_chars=180):
    # Sentence ends in Tamil/English text, then pack sentences into pieces under max_chars.
    parts = [p.strip() for p in re.split(r"(?<=[.!?।])\s+|\n+", text) if p.strip()]
    pieces, cur = [], ""
    for p in parts:
        # A very long sentence is cut further at commas.
        sub = [p] if len(p) <= max_chars else [s.strip() for s in re.split(r"(?<=[,;:])\s+", p) if s.strip()]
        for s in sub:
            if cur and len(cur) + 1 + len(s) > max_chars:
                pieces.append(cur)
                cur = s
            else:
                cur = f"{cur} {s}".strip()
    if cur:
        pieces.append(cur)
    return pieces or [text]


def exit_with_parent():
    # If the app's server goes away (restart, crash, kill -9), stop at once instead of
    # carrying on voicing for a render nobody is waiting for and holding the GPU.
    import threading

    parent = os.getppid()

    def watch():
        while True:
            time.sleep(2)
            if os.getppid() != parent:
                os._exit(0)

    threading.Thread(target=watch, daemon=True).start()


def main():
    exit_with_parent()
    device = pick_device()
    t0 = time.time()
    try:
        model = ParlerTTSForConditionalGeneration.from_pretrained(MODEL).to(device)
        tokenizer = AutoTokenizer.from_pretrained(MODEL)
        desc_tokenizer = AutoTokenizer.from_pretrained(model.config.text_encoder._name_or_path)
    except Exception as e:  # noqa: BLE001
        say({"ready": False, "error": f"{type(e).__name__}: {e}"})
        return
    model.eval()
    rate = model.config.sampling_rate
    rate_hz = getattr(model.config.audio_encoder, "frame_rate", None) or 86  # audio tokens per second
    log(f"loaded {MODEL} on {device} in {time.time() - t0:.0f}s")
    say({"ready": True, "device": device, "sampling_rate": rate})

    desc_cache = {}
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError:
            continue
        rid = req.get("id")
        try:
            desc = req["description"]
            if desc not in desc_cache:
                desc_cache[desc] = desc_tokenizer(desc, return_tensors="pt").to(device)
            d = desc_cache[desc]
            pause = np.zeros(int(rate * 0.22), dtype=np.float32)
            audio = []
            for piece in split_text(req["text"]):
                p = tokenizer(piece, return_tensors="pt").to(device)
                # Same seed for every piece, so the voice stays the same person from sentence to
                # sentence (Parler samples the voice; without a seed it drifts between chunks).
                torch.manual_seed(7)
                with torch.inference_mode():
                    gen = model.generate(
                        input_ids=d.input_ids,
                        attention_mask=d.attention_mask,
                        prompt_input_ids=p.input_ids,
                        prompt_attention_mask=p.attention_mask,
                        # Parler sometimes misses the end of a sentence and keeps babbling up to its
                        # 30 s limit, which also makes the scene take many minutes. Tamil recap speech
                        # runs about 14 characters a second; allow well over that, then stop.
                        max_new_tokens=int(rate_hz * (2 + len(piece) / 9)) + 10,
                    )
                audio.append(gen.cpu().numpy().squeeze().astype(np.float32))
                audio.append(pause)
            wav = np.concatenate(audio[:-1]) if len(audio) > 1 else audio[0]
            os.makedirs(os.path.dirname(req["out"]), exist_ok=True)
            sf.write(req["out"], wav, rate)
            say({"id": rid, "ok": True, "seconds": round(len(wav) / rate, 2)})
        except Exception as e:  # noqa: BLE001
            say({"id": rid, "ok": False, "error": f"{type(e).__name__}: {e}"})


if __name__ == "__main__":
    main()
