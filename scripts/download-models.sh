#!/usr/bin/env bash
# Downloads the Whisper models used for "Make subtitles with Whisper".
set -euo pipefail
DIR="${WHISPER_MODEL_DIR:-$HOME/.cache/whisper-cpp}"
mkdir -p "$DIR"
get() {
  if [ -s "$DIR/$1" ]; then echo "✓ $1 already downloaded"; return; fi
  echo "↓ $1"
  curl -L --fail --progress-bar -o "$DIR/$1.part" "$2" && mv "$DIR/$1.part" "$DIR/$1"
}
get ggml-large-v3-turbo-q5_0.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin
get ggml-silero-v5.1.2.bin https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin
echo
echo "Whisper models are in $DIR"
command -v whisper-cli >/dev/null || echo "Next: brew install whisper-cpp"
command -v ollama >/dev/null && echo "For the local script writer run: ollama pull gemma3:12b" || echo "Install Ollama from https://ollama.com/download, then: ollama pull gemma3:12b"
