// Realistic local Tamil voices with Indic Parler-TTS (ai4bharat/indic-parler-tts).
// Runs fully on this Mac through scripts/parler_worker.py in the tts-env Python environment.
// The model is gated on Hugging Face: accept its terms and sign in once (hf auth login).
import { spawn, execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const PARLER_MODEL = "ai4bharat/indic-parler-tts";
export const PARLER_PAGE = "https://huggingface.co/ai4bharat/indic-parler-tts";
const PY = path.join(ROOT, "tts-env", "bin", "python");
const HF_BIN = path.join(ROOT, "tts-env", "bin", "hf");
const WORKER = path.join(ROOT, "scripts", "parler_worker.py");
const HF_HOME = process.env.HF_HOME || path.join(os.homedir(), ".cache", "huggingface");
const MODEL_DIR = path.join(process.env.HF_HUB_CACHE || path.join(HF_HOME, "hub"), "models--ai4bharat--indic-parler-tts");
const MODEL_BYTES = 3.8e9; // about 3.75 GB of weights plus small files

// Tamil speakers from the model card (Jaya is the recommended one). There is no named Tamil
// male speaker, so the male voice is described instead of named.
const QUALITY = "The recording is of very high quality, with very clear audio and the voice sounding close up, with no background noise.";
export const PARLER_VOICES = {
  "parler:jaya": {
    label: "Jaya (female, realistic · Parler)",
    description: `Jaya speaks in a warm, expressive storytelling voice at a moderate pace with natural intonation. ${QUALITY}`,
  },
  "parler:kavitha": {
    label: "Kavitha (female, realistic · Parler)",
    description: `Kavitha speaks in a clear, engaging narration voice at a moderate pace with a moderate pitch. ${QUALITY}`,
  },
  "parler:male": {
    label: "Male narrator (realistic · Parler)",
    description: `A male speaker delivers an engaging, slightly expressive Tamil narration at a moderate pace with a slightly low pitch. ${QUALITY}`,
  },
};
export const isParlerVoice = (v) => typeof v === "string" && v.startsWith("parler:");

function py(args, timeout = 60000) {
  return new Promise((resolve) => {
    execFile(PY, args, { timeout, env: { ...process.env, HF_HUB_DISABLE_TELEMETRY: "1" } }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: String(stdout || ""), err: String(stderr || err?.message || "") })
    );
  });
}

function dirBytes(dir) {
  let total = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) total += fs.statSync(p).size;
    }
  };
  try {
    walk(dir);
  } catch {
    /* not there yet */
  }
  return total;
}

function modelDownloaded() {
  try {
    const snaps = path.join(MODEL_DIR, "snapshots");
    return fs.readdirSync(snaps).some((s) => fs.existsSync(path.join(snaps, s, "model.safetensors")));
  } catch {
    return false;
  }
}

let envCache = null;
let accessCache = { at: 0, value: null };

// Setup state, step by step: Python env -> Hugging Face sign-in -> model access -> download.
export async function parlerStatus({ fresh = false } = {}) {
  if (!fs.existsSync(PY)) return { env: false, step: "env", detail: "Python environment not installed (npm run voices:setup)." };
  if (envCache === null || fresh) envCache = (await py(["-c", "import parler_tts, torch, soundfile"])).ok;
  if (!envCache) return { env: false, step: "env", detail: "Parler-TTS isn't installed in tts-env (npm run voices:setup)." };

  const downloaded = modelDownloaded();
  if (downloaded) return { env: true, signedIn: true, access: true, downloaded: true, step: "ready", worker: workerState() };

  if (fresh || Date.now() - accessCache.at > 30000 || !accessCache.value) {
    // Never prints the token: only whether this Mac is signed in and allowed to download.
    const r = await py([
      "-c",
      `import json
from huggingface_hub import whoami, auth_check
from huggingface_hub.utils import GatedRepoError, RepositoryNotFoundError
out = {"signedIn": False, "access": False}
try:
    w = whoami(); out["signedIn"] = True
    out["account"] = w.get("name")
    tok = (w.get("auth") or {}).get("accessToken") or {}
    out["tokenType"] = tok.get("role")
    if tok.get("role") == "fineGrained":
        perms = (tok.get("fineGrained") or {}).get("global") or []
        # A fine-grained token needs a read permission (e.g. "read access to public gated repos")
        # to download gated models; discussion/post permissions alone aren't enough.
        out["tokenCanRead"] = any("read" in p for p in perms)
except Exception as e:
    out["why"] = type(e).__name__
if out["signedIn"]:
    try:
        auth_check("${PARLER_MODEL}"); out["access"] = True
    except GatedRepoError:
        out["why"] = "gated"
    except Exception as e:
        out["why"] = type(e).__name__
print(json.dumps(out))`,
    ]);
    let v = { signedIn: false, access: false };
    try {
      v = JSON.parse(r.out.trim().split("\n").pop());
    } catch {
      /* keep defaults */
    }
    accessCache = { at: Date.now(), value: v };
  }
  const { signedIn, access, account, tokenType, tokenCanRead } = accessCache.value;
  const step = !signedIn ? "signin" : !access ? "terms" : "download";
  // A fine-grained token without read permission can't download gated models even after the
  // terms are accepted: the fix is a plain Read token.
  const tokenWarn = signedIn && !access && tokenType === "fineGrained" && tokenCanRead === false;
  return { env: true, signedIn, access, account, tokenType, tokenWarn, downloaded: false, step, download: downloadState() };
}

// ---------- model download (about 3.75 GB, once) ----------
let dl = null;
function downloadState() {
  if (!dl) return null;
  const bytes = dirBytes(MODEL_DIR);
  return { running: dl.running, error: dl.error, progress: Math.min(0.99, bytes / MODEL_BYTES), bytes };
}

export function startParlerDownload() {
  if (dl?.running) return downloadState();
  dl = { running: true, error: null };
  // The model, plus the tokenizer of its description encoder (a separate small repo), so the
  // voice works offline afterwards.
  const code = `from huggingface_hub import snapshot_download
from transformers import AutoConfig, AutoTokenizer
snapshot_download("${PARLER_MODEL}")
cfg = AutoConfig.from_pretrained("${PARLER_MODEL}")
AutoTokenizer.from_pretrained(cfg.text_encoder._name_or_path)
AutoTokenizer.from_pretrained("${PARLER_MODEL}")`;
  const p = spawn(PY, ["-c", code], {
    env: { ...process.env, HF_HUB_DISABLE_TELEMETRY: "1" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let err = "";
  p.stderr.on("data", (d) => (err = (err + d).slice(-2000)));
  p.on("close", (code) => {
    dl.running = false;
    if (code !== 0) dl.error = (err.trim().split("\n").pop() || `exit ${code}`).slice(0, 400);
    accessCache.at = 0;
  });
  return downloadState();
}

// Saves a pasted Hugging Face token with huggingface_hub's own login(), so it lands in the
// standard place (~/.cache/huggingface/token) and every Hugging Face tool on this Mac uses it.
// The token goes to Python on stdin (never on a command line or in a log) and isn't kept by the app.
export function saveHfToken(token) {
  const t = String(token || "").trim();
  if (!/^hf_[A-Za-z0-9]{20,}$/.test(t)) throw new Error('That doesn\'t look like a Hugging Face token (it starts with "hf_").');
  if (!fs.existsSync(PY)) throw new Error("Install the voice environment first (npm run voices:setup).");
  return new Promise((resolve, reject) => {
    const p = spawn(
      PY,
      [
        "-c",
        `import sys
from huggingface_hub import login, whoami
tok = sys.stdin.read().strip()
try:
    whoami(token=tok)
except Exception as e:
    print("INVALID " + type(e).__name__); sys.exit(2)
login(token=tok, add_to_git_credential=False)
print("OK")`,
      ],
      { env: { ...process.env, HF_HUB_DISABLE_TELEMETRY: "1" }, stdio: ["pipe", "pipe", "pipe"] }
    );
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("close", (code) => {
      accessCache.at = 0;
      if (code === 0 && /OK/.test(out)) return resolve();
      if (/INVALID/.test(out)) return reject(new Error("Hugging Face didn't accept that token. Create a new Read token and paste it again."));
      reject(new Error("Couldn't save the token."));
    });
    p.stdin.end(t);
  });
}

// Opens a Terminal window with the Hugging Face sign-in (paste a token there; the app never sees it).
export function startHfLogin() {
  if (!fs.existsSync(HF_BIN)) throw new Error("Install the voice environment first (npm run voices:setup).");
  if (process.platform !== "darwin") throw new Error(`Run "${HF_BIN} auth login" in a terminal.`);
  const file = path.join(os.tmpdir(), "tamil-recap-hf-login.command");
  fs.writeFileSync(
    file,
    `#!/bin/zsh
clear
echo "Hugging Face sign-in for Tamil Recap Studio (realistic Parler voices)"
echo
echo "1. Open https://huggingface.co/settings/tokens and create a token (type: Read)."
echo "2. Paste it below when asked (it won't show while you paste), then press Enter."
echo "   Answer 'n' if asked to add it as a git credential."
echo
"${HF_BIN}" auth login
echo
echo "Done. Close this window and go back to the app."
`,
    { mode: 0o755 }
  );
  spawn("open", [file], { detached: true, stdio: "ignore" }).unref();
  accessCache.at = 0;
}

// ---------- the worker process (model stays loaded between requests) ----------
let worker = null;
let idleTimer = null;
const IDLE_MS = 10 * 60 * 1000; // free the ~4 GB of memory after 10 idle minutes

function workerState() {
  if (!worker) return "stopped";
  return worker.ready ? "loaded" : "loading";
}

function startWorker() {
  const p = spawn(PY, [WORKER], {
    env: { ...process.env, HF_HUB_DISABLE_TELEMETRY: "1", HF_HUB_OFFLINE: "1" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const w = { p, ready: false, pending: new Map(), nextId: 1, stderr: "" };
  w.readyPromise = new Promise((resolve, reject) => {
    w.onReady = resolve;
    w.onFail = reject;
  });
  readline.createInterface({ input: p.stdout }).on("line", (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if ("ready" in msg) {
      if (msg.ready) {
        w.ready = true;
        w.onReady(msg);
      } else w.onFail(new Error(`Parler voice couldn't start: ${msg.error}`));
      return;
    }
    const job = w.pending.get(msg.id);
    if (!job) return;
    w.pending.delete(msg.id);
    msg.ok ? job.resolve(msg) : job.reject(new Error(`Parler voice failed: ${msg.error}`));
  });
  p.stderr.on("data", (d) => (w.stderr = (w.stderr + d).slice(-3000)));
  p.on("close", (code) => {
    const err = new Error(`Parler voice stopped (exit ${code}). ${w.stderr.trim().split("\n").slice(-3).join(" ")}`);
    w.onFail(err);
    for (const job of w.pending.values()) job.reject(err);
    if (worker === w) worker = null;
  });
  return w;
}

function touchIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (worker && worker.pending.size === 0) {
      worker.p.stdin.end();
      worker = null;
    }
  }, IDLE_MS);
}

// Cached by voice + text, so re-voicing at another speed doesn't regenerate the audio.
export async function parlerSpeak(text, voice, cacheDir, log = () => {}) {
  const v = PARLER_VOICES[voice];
  if (!v) throw new Error(`Unknown Parler voice ${voice}`);
  const hash = crypto.createHash("sha1").update(`${voice}\n${v.description}\n${text}`).digest("hex");
  const out = path.join(cacheDir, `${hash}.wav`);
  if (fs.existsSync(out)) return out;
  if (!modelDownloaded()) throw new Error("The Parler voice model isn't downloaded yet. Set it up in step 4 (Voice & video).");
  if (!worker) {
    log("Loading the realistic voice model (first time takes about a minute)...");
    worker = startWorker();
  }
  const w = worker;
  await w.readyPromise;
  touchIdle();
  const id = w.nextId++;
  const result = new Promise((resolve, reject) => w.pending.set(id, { resolve, reject }));
  w.p.stdin.write(JSON.stringify({ id, text, description: v.description, out }) + "\n");
  await result;
  touchIdle();
  return out;
}
