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

## Done on `improve/from-short-video` (2026-12-14)

| Commit | What | Checked by |
|---|---|---|
| Hygiene | API on 127.0.0.1 only, 403 for other Host/Origin; request numbers/enums clamped (`server/safe.js`, `tidyRenderConfig`); asset paths cleaned (no `..`); upload limits; ffmpeg/whisper spawns tracked so Stop kills them; silence cache keyed with mtime; one JSON-reply parser; whisper DTW preset from the model file; 16:9 Graphic opener/closer drawn wide; `blankScene` key; a second Shorts job of another kind gets a 409 instead of running twice; `ffmpeg-full` (libass) found automatically (`server/env.js`) | unit tests, e2e render |
| Loudness (gap 1) | every speaker brought to −16 LUFS, music 10 LU under, two-pass linear loudnorm to −14 LUFS / −1 dBTP for movie recaps, Shorts v5 and Graphic video (`server/loudness.js`); look: Loudness, "Same level for every speaker" | e2e: −16.1 → −14.0 LUFS, peak −2.7 → −1.0, same render time |
| Quote check (gap 2) | the AI quotes each moment's first words; a time that doesn't hold them moves to where they are said, a quote found nowhere is flagged | unit tests, real claude-cli draft |
| Subtitle timing (gap 8) | subtitles from a file checked against the speech once (Silero VAD via whisper.cpp, else loudness envelope) and shifted when all three thirds agree (`server/sync.js`, `POST /check-sync`) | 31-min SFF panel: +7.3 / −42.6 / +77.6 s found exactly in 7 s; another talk's subtitles rejected |
| Saved analysis (gap 5) | faces, voices, shot cuts saved per video + question + script (`server/analysis-cache.js`) | second render of the same project: 151 s → 33 s |
| Calm camera (gap 4, part) | 9:16 crop holds within 5%, eases 0.8 s, cuts to far seats (`server/calm.js`, look.calmCamera); Graphic face follow eases small moves | unit tests, frame strips |
| Beat start (gap 7, part) | music bed starts where its beats fall on the most cuts (`scripts/beats.py`, numpy only; look.beatSync) | exact tempo on the four synthesised beds; 2 of 3 cuts on a beat in the e2e Short |

Tests: `npm test` (30 unit tests), `tests/e2e-shorts5.mjs`, `e2e-sync.mjs`, `e2e-draft.mjs` (need a test video; see each file's header).
Needs on the Mac: `brew install ffmpeg-full whisper-cpp tesseract` (plain Homebrew ffmpeg has no libass, so Shorts captions fail).

**Still to port:** real Whisper word times per bite (gap 3), seat finding / face-ID pinning / PTZ split (rest of gap 4),
one-encode clip cache (6), segment lengths stretched to land every cut on a beat (rest of 7), 16:9 director (9), flair (10),
movie-recap validator and cards (11), jobs from disk (12). Duplicate shorts4/5 code left alone (owner's call).
