# ClipForge (trcp) vs short-video: analysis and improvement plan

Branch analysed: `feature/shorts-v5-graphic-video` (53a6600, 2026-12-14). Compared with `short-video` branch `professional` (15bfcc2).

## What ClipForge is

Node (Express 5) + React (Vite) app, Python helper scripts in `scripts/` run through `spawn`. ~39k lines.

| Area | ClipForge |
|---|---|
| Studios | Movie recap (Tamil/Tanglish narration, 4 steps), Chapters, Shorts v2/v3/v4/v5, Graphic video (tab in Shorts v5) |
| LLM | Ollama (Gemma), Claude/Gemini/Grok/Codex CLI, Anthropic API (JSON schema), copy-paste chat mode |
| Transcript | user SRT or whisper.cpp large-v3-turbo + Silero VAD |
| TTS | Edge (8 Tamil + 5 English voices), Gemini TTS, Indic Parler-TTS (local) |
| Shorts v5 | AI picks segments → snapped to cues → edges by ear (`cutByEar`, whisper DTW `edgeByWords`, RMS `voiceEdges`), filler skip; speakers by sherpa-onnx diarisation + YuNet mouth motion + Tesseract OCR + event roster; 9:16 modes speaker/full/crop/split; 25 ASS style packages; music library or numpy-synth bed, sidechain duck |
| Graphic video | AI turns the transcript into 3–14 animated slides (11 layouts), drawn frame by frame in Pillow, composited with the speaker (inset, split, "Your own" shapes, cut-out via the Concat app's RVM model) |
| Events | agenda export → session match, speaker names, headshots, Speakers card |
| Jobs | in-memory map, client polls every 1.2 s, lost on restart |
| Tests | none |

## Strengths to keep (we do not have these)

- Many LLM engines incl. fully offline Ollama, and Tamil narration with three TTS options.
- Graphic video: animated slides built from what is said (charts, count-ups, quotes word by word).
- Event agenda import with headshots and session matching.
- Voice diarisation (sherpa-onnx) used to correct speaker names.
- Edge refinement by re-listening around pauses; filler-word skipping.
- Models menu that downloads and checks every model; sign-in helpers.
- Many layouts and 25 style packages; procedural music when no track exists.

## Gaps, and what we bring from short-video

Ordered by value for the SFF short videos.

| # | Gap in ClipForge | From short-video | Effort |
|---|---|---|---|
| 1 | **No loudness normalisation.** VO ×1.5, music ×0.35, `amix normalize=0`: levels vary, clipping possible | per-segment voice level (−16 LUFS), sidechain duck, two-pass `loudnorm` to −14 LUFS, true-peak −1 dBFS (`package.py`) | S |
| 2 | **AI timestamps never checked against text.** The draft returns times only; a wrong range passes if it overlaps any cue | outline bites carry a `quote`; validator checks quote ↔ cues; cut on Whisper word times (`shorts.shape`) | M |
| 3 | **No real word times.** Words spread by length; whisper DTW preset hard-coded to large-v3-turbo | faster-whisper word timestamps per bite, cached (`flair` `words.json`) | M |
| 4 | **Crop jumps.** 9:16 x is piecewise-linear, y fixed per clip; Graphic face follow steps at speaker change | calm virtual camera (hold within ±5%, ease 0.8 s, jump on cut), seats in wide shots, screen-photo rows rejected, 2× upscale for small faces, SFace face-ID pinning, PTZ split (`reframe.py`, `speakers.py`) | L |
| 5 | **Faces and voices recomputed every render** (and per aspect) | analysis saved once (`reframe.json`, `faces.json`) keyed by video + version | S–M |
| 6 | **Double lossy encode** (pieces then final pass) | per-clip cache keyed by content hash, one final encode | M |
| 7 | **Cuts ignore the music** | beat grid (librosa), cuts on beats, track looped on its beats (`bed_plan`) | M |
| 8 | **SRT offset not checked** | Silero VAD speech mask vs cue mask cross-correlation (`subs.py`): found a 77.6 s offset on Scene | S |
| 9 | **16:9 only reframes; no director** | 16:9 director: wide → punch-in on speaker → listener cutaway (`director.py`) | M |
| 10 | Flair | punch lines in big type on word times, cold open, opening sting detection, grade + push-in, end card with faces, SFX (`flair.py`, `package.py`) | M each |
| 11 | Movie recap: clips not checked, no loudnorm, no character cards | EDL validator (`validate.py`), sentence-level footage, name cards on verified close-ups | M |
| 12 | Jobs lost on restart; polling | state from disk, SSE logs, queue, watch folder | M |

## Hygiene (before adding features)

- Server listens on all interfaces with no auth; bind `127.0.0.1`.
- Request values go unchecked into `-filter_complex` (render.js:226-235): validate numbers/enums.
- `eventLogo`/`endLogo`/card image paths joined unsanitised; multer has no size limit.
- Stop does not kill core ffmpeg/whisper (`run` in ffmpeg.js, transcribe.js not `track()`ed).
- Silence cache key has no mtime (shorts5.js:870).
- 16:9 Graphic opener/closer drawn 9:16 and pillar-boxed (graphic5.py:1162); `blankScene` duplicate `items` key (GraphicVideo5.jsx:101).
- Copies: shorts4/5, graphics4/5 and faces4/5 are near or exact duplicates; four JSON-reply parsers; the LLM dispatch is copied five times. Consolidate only with the owner's agreement.
- No tests: add a small test runner (node:test for server, pytest for scripts) for what we port.

## How to port

Keep ClipForge's stack. Our modules come over as Python scripts in `scripts/` (the pattern it already uses for faces, voices, music), called from Node with JSON in / JSON out, caches under `workspace/`. One feature per commit, each behind a look setting with the current behaviour as fallback.

Suggested order: 1 (loudness) → 8 (SRT offset) → 3 + 2 (word times, quote check) → 5 (cache analysis) → 4 (reframe) → 7 (beat cuts) → 9, 10.
