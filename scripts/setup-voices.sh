#!/usr/bin/env bash
# Installs the local realistic Tamil voices (Indic Parler-TTS) into ./tts-env.
# Needs: uv (https://docs.astral.sh/uv/) and git-lfs (brew install git-lfs).
# The model itself (3.75 GB) is downloaded from the app (step 4) after you sign in to
# Hugging Face and accept the model's terms at https://huggingface.co/ai4bharat/indic-parler-tts
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v uv >/dev/null; then
  echo "uv is needed: brew install uv   (or see https://docs.astral.sh/uv/)"; exit 1
fi
if ! command -v git-lfs >/dev/null; then
  echo "git-lfs is needed (a Parler dependency is fetched with git): brew install git-lfs"; exit 1
fi

echo "Creating Python 3.11 environment in ./tts-env ..."
uv venv --python 3.11 tts-env
echo "Installing Parler-TTS, PyTorch and the Hugging Face CLI (about 1 GB) ..."
uv pip install --python tts-env/bin/python \
  "git+https://github.com/huggingface/parler-tts.git" torch soundfile "huggingface_hub[cli]" "protobuf>=5.26"

tts-env/bin/python -c "import torch, parler_tts; print('OK  torch', torch.__version__, '| Apple GPU (MPS):', torch.backends.mps.is_available())"
echo
echo "Done. Next, in the app: step 4 > Voice > pick a 'Realistic' voice and follow the 3 setup steps:"
echo "  1. Sign in to Hugging Face   2. Accept the model's terms   3. Download the model"
