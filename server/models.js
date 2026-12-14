// Every model the app can use: where it comes from, its size, whether it's on this Mac,
// and a download with progress (Ollama pull, direct file download, or Hugging Face).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { listOllamaModels } from "./ollama.js";
import { parlerStatus, startParlerDownload } from "./parler.js";
import { which } from "./cli.js";

const OLLAMA = process.env.OLLAMA_URL || "http://localhost:11434";
const WHISPER_DIR = process.env.WHISPER_MODEL_DIR || path.join(os.homedir(), ".cache", "whisper-cpp");
export const VOICE_DIR = path.join(os.homedir(), ".cache", "recap-voices");
export const FACE_DIR = path.join(os.homedir(), ".cache", "recap-faces");
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
// the Python package that runs the voice models, in the app's own Python setup
const hasSherpa = () => fs.readdirSync(path.join(ROOT, "tts-env", "lib"), { withFileTypes: true }).some((d) => fs.existsSync(path.join(ROOT, "tts-env", "lib", d.name, "site-packages", "sherpa_onnx")));

const MODELS = [
  {
    id: "gemma3:12b",
    kind: "ollama",
    name: "Gemma 3 12B",
    purpose: "Local script writer (Local Gemma, no login)",
    size: 8.1e9,
    link: "https://ollama.com/library/gemma3:12b",
    where: "Ollama",
  },
  {
    id: "whisper-large-v3-turbo",
    kind: "file",
    name: "Whisper large-v3 turbo (q5_0)",
    purpose: "Makes subtitles from the movie audio",
    size: 574041195,
    file: "ggml-large-v3-turbo-q5_0.bin",
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin",
    link: "https://huggingface.co/ggerganov/whisper.cpp",
    where: "~/.cache/whisper-cpp",
  },
  {
    id: "whisper-vad",
    kind: "file",
    name: "Silero VAD v5.1.2",
    purpose: "Skips silence and music so Whisper subtitles line up",
    size: 885098,
    file: "ggml-silero-v5.1.2.bin",
    url: "https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin",
    link: "https://huggingface.co/ggml-org/whisper-vad",
    where: "~/.cache/whisper-cpp",
  },
  {
    id: "voice-segmentation",
    kind: "file",
    name: "Pyannote segmentation 3.0 (sherpa-onnx)",
    purpose: "Hears where speech is and when the voice changes, for Follow speaker in Shorts",
    size: 6958444,
    dir: VOICE_DIR,
    file: "sherpa-onnx-pyannote-segmentation-3-0/model.onnx",
    archive: "sherpa-onnx-pyannote-segmentation-3-0.tar.bz2",
    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2",
    link: "https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-segmentation-models",
    where: "~/.cache/recap-voices",
    needs: "sherpa",
  },
  {
    id: "voice-id",
    kind: "file",
    name: "WeSpeaker ResNet34 voice ID",
    purpose: "Tells voices apart, so each speaker is framed and named the same all through a Short",
    size: 26530589,
    dir: VOICE_DIR,
    file: "wespeaker_en_voxceleb_resnet34_LM.onnx",
    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/wespeaker_en_voxceleb_resnet34_LM.onnx",
    link: "https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-recongition-models",
    where: "~/.cache/recap-voices",
    needs: "sherpa",
  },
  {
    id: "face-detect",
    kind: "file",
    name: "YuNet face detector",
    purpose: "Finds faces, so the 9:16 frame follows the speaker",
    size: 232589,
    dir: FACE_DIR,
    file: "face_detection_yunet_2023mar.onnx",
    url: "https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx",
    link: "https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet",
    where: "~/.cache/recap-faces",
  },
  {
    id: "face-id",
    kind: "file",
    name: "SFace face recognition",
    purpose: "Matches the event's speaker photos to the faces on stage, so the right person is framed",
    size: 38696353,
    dir: FACE_DIR,
    file: "face_recognition_sface_2021dec.onnx",
    url: "https://github.com/opencv/opencv_zoo/raw/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx",
    link: "https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface",
    where: "~/.cache/recap-faces",
  },
  {
    id: "indic-parler-tts",
    kind: "parler",
    name: "Indic Parler-TTS",
    purpose: "Realistic Tamil voices (Jaya, Kavitha, Harish, Prakash, male narrators)",
    size: 3.75e9,
    link: "https://huggingface.co/ai4bharat/indic-parler-tts",
    where: "~/.cache/huggingface",
  },
];

// Downloads in progress (or finished with an error), by model id.
const jobs = new Map();

function fileSize(p) {
  try {
    return fs.statSync(p).size;
  } catch {
    return 0;
  }
}

export async function modelList({ fresh = false } = {}) {
  const ollama = await listOllamaModels(); // { running, models: [{ name, size }] }
  let parler = null;
  try {
    parler = await parlerStatus({ fresh });
  } catch {
    parler = null;
  }

  return MODELS.map((m) => {
    const job = jobs.get(m.id);
    const out = { id: m.id, name: m.name, purpose: m.purpose, size: m.size, link: m.link, where: m.where };
    if (m.kind === "ollama") {
      const have = ollama.models.find((x) => x.name === m.id);
      Object.assign(out, {
        present: !!have,
        size: have?.size || m.size,
        blocked: !ollama.running ? (which("ollama") ? "Open the Ollama app first." : "Install Ollama from ollama.com/download first.") : null,
      });
    } else if (m.kind === "file") {
      const p = path.join(m.dir || WHISPER_DIR, m.file);
      Object.assign(out, { present: fileSize(p) > 0, blocked: null });
      if (m.needs === "sherpa") {
        if (!hasSherpa()) out.note = "Also needs the sherpa-onnx Python package: tts-env/bin/python -m pip install sherpa-onnx";
      } else if (!which("whisper-cli")) out.note = "Also needs whisper-cpp: brew install whisper-cpp";
    } else if (m.kind === "parler") {
      const st = parler || { step: "env" };
      out.present = st.step === "ready";
      // The model is gated: Hugging Face sign-in and its terms come before the download.
      out.setup = st.step; // env | signin | terms | download | ready
      out.blocked =
        st.step === "env"
          ? "Install the voice environment first: npm run voices:setup"
          : st.step === "signin"
            ? "Step 1 of 2: AI4Bharat requires a free Hugging Face account for this model. Sign in first."
            : st.step === "terms"
              ? `Step 2 of 2: Accept terms opens the model page in your browser. Make sure huggingface.co shows you signed in as ${st.account || "the account your token belongs to"} (top right; accepting on another account won't count), click "Agree and access repository", and wait for "You have been granted access". This list checks again by itself.`
              : null;
      if (st.step === "terms") Object.assign(out, { account: st.account, tokenWarn: !!st.tokenWarn });
      if (st.download) out.download = { running: st.download.running, progress: st.download.progress, bytes: st.download.bytes, error: st.download.error };
    }
    if (job && m.kind !== "parler") out.download = { ...job };
    if (out.present && out.download && !out.download.running) delete out.download;
    return out;
  });
}

async function pullOllama(m, job) {
  const r = await fetch(`${OLLAMA}/api/pull`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: m.id, stream: true }),
  });
  if (!r.ok || !r.body) throw new Error(`Ollama pull failed (${r.status}).`);
  // NDJSON lines: {status, digest, total, completed}; one layer (the weights) is most of the size.
  const layers = new Map();
  let buf = "";
  for await (const chunk of r.body) {
    buf += Buffer.from(chunk).toString("utf8");
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.error) throw new Error(msg.error);
      if (msg.digest && msg.total) layers.set(msg.digest, { total: msg.total, completed: msg.completed || 0 });
      const total = [...layers.values()].reduce((a, l) => a + l.total, 0);
      const done = [...layers.values()].reduce((a, l) => a + l.completed, 0);
      job.status = msg.status;
      if (total) Object.assign(job, { total, bytes: done, progress: Math.min(0.99, done / total) });
    }
  }
}

async function downloadFile(m, job) {
  const dir = m.dir || WHISPER_DIR;
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, m.archive || m.file);
  const part = `${dest}.part`;
  const r = await fetch(m.url, { redirect: "follow" });
  if (!r.ok || !r.body) throw new Error(`Download failed (${r.status}).`);
  job.total = Number(r.headers.get("content-length")) || m.size;
  job.bytes = 0;
  const src = Readable.fromWeb(r.body);
  src.on("data", (c) => {
    job.bytes += c.length;
    job.progress = Math.min(0.99, job.bytes / job.total);
  });
  await pipeline(src, fs.createWriteStream(part));
  fs.renameSync(part, dest);
  if (m.archive) {
    // a packed folder (.tar.bz2): unpack it next to where it was saved, then drop the archive
    job.status = "unpacking";
    const { execFileSync } = await import("node:child_process");
    execFileSync("tar", ["xjf", dest, "-C", dir]);
    fs.rmSync(dest, { force: true });
  }
}

export function startModelDownload(id) {
  const m = MODELS.find((x) => x.id === id);
  if (!m) throw new Error("Unknown model.");
  if (m.kind === "parler") return startParlerDownload();
  const existing = jobs.get(id);
  if (existing?.running) return existing;
  const job = { running: true, progress: 0, bytes: 0, total: m.size, error: null, status: "starting" };
  jobs.set(id, job);
  (m.kind === "ollama" ? pullOllama(m, job) : downloadFile(m, job))
    .then(() => Object.assign(job, { running: false, progress: 1, status: "done" }))
    .catch((e) => Object.assign(job, { running: false, error: e.message || String(e) }));
  return job;
}
