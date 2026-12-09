# Tamil Recap Studio

Turn a full movie into a **Tamil / Tanglish narrated recap video** of the length you choose (for example 7–10 minutes), plus optional **YouTube Shorts parts**. Everything runs on your own computer: a local AI (or an AI CLI you are signed in to) writes the script, Whisper makes subtitles when you have none, Microsoft Edge voices read it, and ffmpeg cuts the video.

```
movie file ─┬─ subtitles (.srt you have, or made with Whisper from the audio)
            ├─ story from Wikipedia (optional)
            │
            ├─► AI writes the Tamil/Tanglish script: hook, scenes with movie timestamps, outro
            ├─► you edit it: rewrite any scene with AI, add / delete / reorder scenes, polish the flow
            ├─► Tamil voice reads it (Edge neural voices, free)
            └─► ffmpeg cuts the matching clips, lowers the movie sound under the voice
                  → recap.mp4, part_1..N.mp4 (Shorts), Tamil .srt captions, youtube.txt
```

## Features

- **4-step studio UI**: Movie & story → Write script → Edit scenes → Voice & video, with a library of finished videos.
- **Light and dark mode**: switch in the sidebar (System, Light or Dark), remembered between visits.
- **Script writers**: local Gemma via Ollama (offline, no login), Grok CLI, Claude Code CLI, Codex CLI (ChatGPT), copy/paste into any chat site, or the Claude API.
- **Language style**: Tanglish (Tamil with everyday English words, like most Tamil recap channels) or pure Tamil.
- **Scene editor**: rewrite one scene with AI (quick options or your own instruction, before/after compare), write a new scene with AI between any two scenes, move, delete, undo, and **Polish story flow** for the whole script.
- **No subtitles?** Whisper makes them from the movie's audio on your machine.
- **Voice**: 8 Tamil voices (India, Sri Lanka, Malaysia, Singapore), speed control, preview before rendering.
- **Video**: 16:9 or 9:16 (blurred background or crop), 720p/1080p, split into Shorts parts (≤60 s, ≤90 s, ≤3 min), length matching.
- **Library & storage**: reopen any finished video to change and re-render it, delete videos, clear uploaded copies and subtitles.

## 1. Install the tools

Tested on macOS (Apple Silicon, M-series). Linux works for everything except the Finder picker and the in-app sign-in buttons.

| Tool | Needed for | Install |
|---|---|---|
| Node.js 20+ | the app | https://nodejs.org or `brew install node` |
| ffmpeg + ffprobe | cutting and rendering video | `brew install ffmpeg` |
| Ollama | local AI script writer (recommended, free, offline) | https://ollama.com/download |
| whisper.cpp | subtitles from audio (only if you have no .srt) | `brew install whisper-cpp` |
| Grok CLI *(optional)* | Grok as script writer | https://x.ai/cli, then `grok login` |
| Codex CLI *(optional)* | ChatGPT/Codex as script writer | `brew install codex` (or `npm i -g @openai/codex`), then `codex login` |
| Claude Code *(optional)* | Claude as script writer | https://claude.com/claude-code, then `claude auth login` |

## 2. Download the models

**Easiest:** start the app and click **Models** in the sidebar. It lists every model, shows which are already on your Mac, links to each source, and downloads the missing ones with a progress bar (Gemma needs the Ollama app open; Parler needs the Hugging Face steps below first). The commands below do the same from a terminal.

### Script writer (local, ~8 GB)

```bash
ollama pull gemma3:12b
```

Model page: https://ollama.com/library/gemma3. `gemma3:12b` writes good colloquial Tamil and fits in 16 GB of RAM. On a smaller machine use `gemma3:4b` (lower quality); with more RAM `gemma3:27b` is better. Any model you have pulled shows up in the app.

### Whisper subtitles (~575 MB, optional)

```bash
mkdir -p ~/.cache/whisper-cpp
curl -L -o ~/.cache/whisper-cpp/ggml-large-v3-turbo-q5_0.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin
curl -L -o ~/.cache/whisper-cpp/ggml-silero-v5.1.2.bin \
  https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin
```

Or run `npm run models`, which does the same. The first file is the speech-recognition model (large-v3-turbo, quantised); the second is the Silero voice-activity model that skips music and silence. A full movie takes roughly 10–20 minutes on an M4.

### Tamil voice

Two kinds of voices:

- **Microsoft Edge voices** (default): nothing to download, instant, need an internet connection while rendering (via `msedge-tts`).
- **Realistic voices, on your Mac** *(optional)*: [Indic Parler-TTS](https://huggingface.co/ai4bharat/indic-parler-tts) by AI4Bharat. Tamil speakers **Jaya** and **Kavitha** (female) plus a described **male narrator**. Free and offline once set up, but slower: about 1-3x real time on Apple Silicon (an 8-minute recap takes roughly 10-25 minutes to voice).

Set up the realistic voices:

1. Install the Python environment (~1 GB, needs [uv](https://docs.astral.sh/uv/) and `git-lfs`):
   ```bash
   brew install uv git-lfs
   npm run voices:setup
   ```
2. In the app, open **Models** (sidebar) or pick a *Realistic* voice in step 4. It walks you through:
   - **Sign in to Hugging Face**: create a free *Read* token at https://huggingface.co/settings/tokens and paste it into the app (Models menu or the step 4 card). The app saves it with Hugging Face's own login (`~/.cache/huggingface/token`), the same as `tts-env/bin/hf auth login`. Signing in on the website alone isn't enough. Use token type **Read**: a fine-grained token without read access can't download gated models (the app warns you).
   - **Accept the model's terms** on https://huggingface.co/ai4bharat/indic-parler-tts ("Agree and access repository"), signed in to huggingface.co as the same account as the token (the app shows which one). The model is gated.
   - **Download the model** (3.75 GB, once) into your Hugging Face cache (`~/.cache/huggingface/hub`).

Generated voice lines are cached in `workspace/parler-cache`, so changing the speed or re-rendering doesn't generate them again (speed is applied with ffmpeg `atempo`, which keeps the pitch).

## 3. Run

```bash
git clone https://github.com/karthikeyanreactdev/trcp.git
cd trcp
npm install
npm run dev
```

Open **http://localhost:5173**. The API runs on port 5174 behind it.

Single production server: `npm run build && npm start`, then open http://localhost:5174.

## 4. Use it

1. **Movie & story**: choose the movie file. Add an `.srt` if you have one, or click **Make subtitles with Whisper**. Fill in the title and year, and tick **Also get the full story online** so the AI knows the real plot and ending (strongly recommended when the subtitles came from Whisper).
2. **Write script**: pick the length (1–15 min), Tanglish or pure Tamil, the tone, and who writes it. Click **Write Tamil script**. Local Gemma takes about 5–10 minutes for a full movie; Grok is faster and writes better Tanglish.
3. **Edit scenes**: read every scene. Use ✨ on a scene to rewrite it, **Add scene here** to insert one, the arrows to reorder, 🗑 to delete, **Undo** to go back, and **Polish story flow** to smooth the links between all scenes. Clip times are `HH:MM:SS-HH:MM:SS`, comma separated.
4. **Voice & video**: pick the voice and speed (**Listen to the opening** to check), format and Shorts split, then **Render video**. Download the videos, the Tamil captions (`.srt`, upload them in YouTube Studio → Subtitles) and the YouTube title/description.

Finished videos appear in the sidebar **Library**. Open one to change the script, voice or speed and render again.

## Script writers and sign-in

| Writer | Login | Notes |
|---|---|---|
| Local Gemma (Ollama) | none | Offline. With "online story" on, the app fetches the plot from Wikipedia itself. |
| Grok CLI | `grok login` (or the **Sign in** button in step 2) | Can search the web for the plot. The app runs it in one-shot mode with its file/terminal tools disabled; if it runs out of turns while searching, the app retries once without web search. |
| Codex CLI | `codex login` with your ChatGPT account (or the **Sign in** button) | Runs `codex exec` in a read-only sandbox with a JSON schema, so it can't change files. `--search` is added when online story is on. |
| Claude Code CLI | `claude auth login` (or **Sign in** in step 2) | Uses your Claude subscription, no API key. |
| Gemini CLI | `GEMINI_API_KEY` | Google ended free personal sign-in for Gemini CLI. |
| Copy / paste | none | The app copies a prompt; paste it into claude.ai, gemini.google.com or grok.com, then paste the reply back. |
| Claude API | `ANTHROPIC_API_KEY` or `ant auth login` | Uses `claude-opus-5-5` with web search for the plot. |

The **Sign in** button opens a Terminal window running the tool's own login, which opens your browser. The app only checks whether you are signed in; it never sees passwords or tokens.

## Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `API_PORT` | `5174` | API server port |
| `WORKSPACE_DIR` | `./workspace` | Uploaded movie copies, subtitles and rendered videos |
| `WHISPER_MODEL_DIR` | `~/.cache/whisper-cpp` | Where the Whisper models are |
| `WHISPER_MODEL` | `ggml-large-v3-turbo-q5_0.bin` | Whisper model file name |
| `OLLAMA_URL` | `http://localhost:11434` | Ollama server |
| `CLAUDE_MODEL` | `claude-opus-5-5` | Model for the Claude API writer |
| `KEEP_WORK` | unset | Keep intermediate audio/segments for debugging |

## Troubleshooting

- **"Ollama isn't running"**: open the Ollama app (or `ollama serve`), then reload the page.
- **Gemini "Needs API key"**: pick Gemini in step 2, click **Get a free key** (Google AI Studio), paste it and click **Save key**. It is stored in `workspace/keys.json` on your Mac only (git ignores it). Setting `GEMINI_API_KEY` in your shell also works.
- **Grok "Not signed in" / Claude "Not logged in" / Codex "Not logged in"**: sign in from step 2 or run the login command above.
- **Script writing seems slow**: the bar shows the percentage and elapsed time. With *online story* on, the app reads Wikipedia first; the AI only searches the web itself when Wikipedia has nothing, which can take 3–7 minutes.
- **Script is short or long**: the editor shows the spoken length against your target. If it is long, the voice is sped up to fit (when that option is on); if it is short, add scenes or ask the AI to make scenes longer.
- **Wrong names or nonsense words**: these come from automatic subtitles. Turn on the online story, use ✨ → "Remove copied dialogue and wrong words", or **Polish story flow**.
- **Captions are not burned into the video**: Homebrew's ffmpeg has no text filter, so captions are separate `.srt` files.

## Project structure

```
client/                 React UI (Vite)
  src/App.jsx           steps, library, settings, voice and render
  src/ScriptEditor.jsx  scene editor with AI rewrite / add / reorder / polish
  src/Icon.jsx          inline icons
server/                 Express API
  index.js              routes, background jobs, uploads, library and storage
  script.js             prompts, full-script generation, JSON import
  scene.js              rewrite one scene, write a new scene, polish the whole script
  ollama.js             local model (Ollama) with JSON-schema output
  cli.js                Grok / Claude / Codex / Gemini CLI runners
  models.js             Models menu: status, links and downloads with progress
  parler.js             realistic local voices (Indic Parler-TTS worker, setup, download)
  auth.js               sign-in status and sign-in launcher for the CLIs
  wiki.js               plot from Wikipedia
  transcribe.js         Whisper subtitles
  tts.js                Tamil voices (Edge, or Parler + ffmpeg speed)
  render.js             clip planning, ffmpeg rendering, Shorts split, captions
scripts/download-models.sh   Whisper model download
scripts/setup-voices.sh      Python env for the realistic voices (npm run voices:setup)
scripts/parler_worker.py     keeps the Parler model loaded and speaks one line per request
workspace/              created at runtime (git-ignored)
```

## Notes

- **YouTube Shorts are at most 3 minutes.** A 7–10 minute recap is a normal YouTube video; use the split option to post it as a Shorts series.
- Movie footage is copyrighted. Content ID may block, demonetise or claim recaps, especially with long continuous clips or loud original audio. Short clips, a low movie volume and your own narration help, but nothing is guaranteed.
