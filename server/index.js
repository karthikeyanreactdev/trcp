import "./env.js"; // first: puts an ffmpeg with libass on PATH when there is one
import express from "express";
import multer from "multer";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { duration, probe } from "./ffmpeg.js";
import { downloadMovie } from "./download.js";
import { aiChapters, createStore } from "./chapters.js";
import { generateScript, researchPlot, normaliseScript, buildChatPrompt, importChatReply, jsonSchema, kindOf } from "./script.js";
import { parseSrt } from "./srt.js";
import { listOllamaModels, runOllama } from "./ollama.js";
import { fetchWikipediaPlot } from "./wiki.js";
import { transcribeMovie, whisperStatus } from "./transcribe.js";
import { renderRecap } from "./render.js";
import { jobStore } from "./job-store.js";
import { checkRecap } from "./check-recap.js";
import { allVoices, synthesize } from "./tts.js";
import { modelList, startModelDownload } from "./models.js";
import { PARLER_PAGE, parlerStatus, saveHfToken, startHfLogin, startParlerDownload } from "./parler.js";
import { rewriteScene, polishScript } from "./scene.js";
import { labelSpeakers } from "./speakers.js";
import { createShortsStore, draftShort, findTopics, fillGraphics, renderShort, previewCard, previewStyle, frameAt, rewriteClipText, findClipSpeakers, polishClips, findMoment } from "./shorts.js";
import { styleList } from "./graphics.js";
import { mountShorts3 } from "./shorts3-routes.js";
import { mountShorts4 } from "./shorts4-routes.js";
import { mountShorts5 } from "./shorts5-routes.js";
import { mountSignals1 } from "./signals1-routes.js";
import { createTemplateStore } from "./card-templates.js";
import { aiStatus, initKeys, saveKey, startLogin } from "./auth.js";
import { createGftnAuth } from "./gftn-auth.js";
import { mountGftnImport } from "./gftn-import.js";
import { mountGftnThumbs } from "./gftn-thumbs.js";
import { mountProgramSettings } from "./program-settings.js";
import { ENGINES, availableEngines, runCli } from "./cli.js";
import { jobCtx, newCtx, stopCtx, STOPPED } from "./jobctx.js";
import { localOnly } from "./safe.js";
import { ffmpegHas } from "./env.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "..");
const WORKSPACE = process.env.WORKSPACE_DIR || path.join(ROOT, "workspace");
initKeys(WORKSPACE);
const UPLOADS = path.join(WORKSPACE, "uploads");
const OUTPUTS = path.join(WORKSPACE, "outputs");
fs.mkdirSync(UPLOADS, { recursive: true });
fs.mkdirSync(OUTPUTS, { recursive: true });

const app = express();
// Only this computer, and only this app's own pages: the API reads and writes local files.
app.use(localOnly);
app.use(express.json({ limit: "20mb" }));
// Sign-in with a GFTN account: every /api call and media file needs a session (AUTH=off skips it).
// This Mac's private settings (a copy with its own workspace, such as the tests, skips them).
if (!process.env.WORKSPACE_DIR && fs.existsSync(path.join(ROOT, ".env.local"))) process.loadEnvFile(path.join(ROOT, ".env.local"));
const gftnAuth = createGftnAuth();
gftnAuth.mount(app);
app.use(gftnAuth.guard);

// ---------- jobs (in memory, kept on disk across restarts) ----------
const jobs = new Map();
const jobDisk = jobStore(path.join(WORKSPACE, "jobs"));
for (const j of jobDisk.load()) jobs.set(j.id, j);
const jobCtl = new Map(); // a running job's context, for Stop
// a stopped job's progress report from a timer (nothing there to catch it) must not take the
// whole server down: the job itself ends at its next step
process.on("uncaughtException", (e) => {
  if (e?.message === STOPPED) return;
  console.error(e);
  process.exit(1);
});
function startJob(kind, fn) {
  const id = crypto.randomUUID();
  const job = { id, kind, status: "running", step: "Starting", progress: 0, log: [], result: null, error: null };
  jobs.set(id, job);
  jobDisk.save(job, true);
  const ctx = newCtx();
  jobCtl.set(id, ctx);
  const update = ({ step, progress, log, quiet, review }) => {
    // a stopped job ends at its next step
    if (ctx.stopped) throw new Error(STOPPED);
    // something for the user to look at and answer while the job waits (null: answered)
    if (review !== undefined) job.review = review || undefined;
    if (step) job.step = step;
    if (progress != null) job.progress = progress;
    if (log) job.log.push(log);
    if (step && !quiet) job.log.push(step);
    if (job.log.length > 200) job.log.splice(0, job.log.length - 200);
    jobDisk.save(job);
  };
  jobCtx
    .run(ctx, () => fn(update))
    .then((result) => Object.assign(job, { status: "done", progress: 1, step: "Done", result }))
    .catch(async (err) => {
      if (ctx.stopped) {
        // what the stopped job had half made is removed
        for (const undo of ctx.cleanups) await Promise.resolve().then(undo).catch(() => {});
        return Object.assign(job, { status: "error", stopped: true, step: "Stopped", error: STOPPED });
      }
      console.error(err);
      Object.assign(job, { status: "error", error: err.message || String(err) });
    })
    .finally(() => (delete job.review, jobCtl.delete(id), jobDisk.save(job, true)));
  return id;
}
// Stop a running job: the programs it started end now, the job at its next step
app.post("/api/jobs/:id/stop", (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: "No such job" });
  const ctx = jobCtl.get(req.params.id);
  if (job.status === "running" && ctx) {
    stopCtx(ctx);
    job.step = "Stopping…";
  }
  res.json({ ok: true });
});

app.get("/api/jobs/:id", (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: "No such job" });
  res.json(job);
});

app.get("/api/voices", (_req, res) => res.json(allVoices()));
// Realistic Parler voices: setup state, Hugging Face sign-in and the one-time model download.
app.get("/api/parler/status", async (req, res) => res.json({ ...(await parlerStatus({ fresh: req.query.fresh === "1" })), page: PARLER_PAGE }));
app.post("/api/parler/login", (_req, res) => {
  try {
    startHfLogin();
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
// Models menu: every model, whether it's on this Mac, and downloads with progress.
app.get("/api/models", async (req, res) => res.json(await modelList({ fresh: req.query.fresh === "1" })));
app.post("/api/models/:id/download", (req, res) => {
  try {
    res.json(startModelDownload(req.params.id));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
app.post("/api/parler/token", async (req, res) => {
  try {
    await saveHfToken(req.body.token);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
app.post("/api/parler/download", (_req, res) => res.json(startParlerDownload()));
// Opens the model's terms page in the Mac's default browser, where the user is signed in to
// Hugging Face. A link opened inside an embedded browser often has no Hugging Face sign-in,
// so "Agree and access repository" can't be clicked there. The URL is fixed, never from the request.
app.post("/api/parler/open-terms", (_req, res) => {
  if (process.platform !== "darwin") return res.status(400).json({ error: "Only on macOS" });
  spawn("open", [PARLER_PAGE], { detached: true, stdio: "ignore" }).unref();
  res.json({ ok: true });
});
// Short voice preview so the speed can be tuned without a full render.
app.post("/api/voice/sample", async (req, res) => {
  try {
    const { text, voice, speed = 0 } = req.body;
    const clean = String(text || "").trim().slice(0, 400);
    if (!clean) return res.status(400).json({ error: "No text to speak." });
    const dir = path.join(WORKSPACE, "samples", crypto.randomUUID());
    const [file] = await synthesize(clean, dir, { voice, ratePercent: Number(speed) || 0, cacheDir: path.join(WORKSPACE, "parler-cache") });
    res.type("audio/mpeg").sendFile(file, () => fs.rm(dir, { recursive: true, force: true }, () => {}));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});
app.get("/api/ai/status", async (_req, res) => res.json(await aiStatus()));
app.post("/api/ai/login", (req, res) => {
  try {
    startLogin(req.body.engine);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
// Paste or remove an API key (Gemini). The key is stored locally and never returned.
app.post("/api/ai/key", (req, res) => {
  try {
    saveKey(req.body.engine, req.body.key);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
app.get("/api/engines", (_req, res) => res.json(availableEngines()));
app.get("/api/ollama/models", async (_req, res) => res.json(await listOllamaModels()));
app.get("/api/whisper", (_req, res) => res.json(whisperStatus()));

// No SRT? Make one from the movie's audio with Whisper.
app.post("/api/transcribe", (req, res) => {
  const { moviePath, language } = req.body;
  if (!moviePath || !fs.existsSync(moviePath)) return res.status(400).json({ error: "Load the movie first." });
  const id = startJob("transcribe", async (update) => {
    const r = await transcribeMovie(moviePath, { language, update });
    const name = `${path.basename(moviePath).replace(/\.[^.]+$/, "")}.${r.language}.srt`;
    fs.mkdirSync(path.join(OUTPUTS, "subtitles"), { recursive: true });
    fs.writeFileSync(path.join(OUTPUTS, "subtitles", name), r.srtText);
    update({ log: `Made ${r.cues} subtitle lines.` });
    return { ...r, name, url: `/files/subtitles/${encodeURIComponent(name)}` };
  });
  res.json({ jobId: id });
});

// ---------- movie input ----------
const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOADS,
    filename: (_req, file, cb) => cb(null, `${Date.now()}_${file.originalname.replace(/[^\w.\-]+/g, "_")}`),
  }),
  // one file per request (a whole film can be tens of GB; text fields stay small)
  limits: { files: 1, fields: 20, fieldSize: 1024 * 1024 },
});

// Already uploaded the same movie (same name and size)? Reuse it instead of copying again.
app.post("/api/movie/find", async (req, res) => {
  const safe = String(req.body.name || "").replace(/[^\w.\-]+/g, "_");
  const size = Number(req.body.size);
  const hit = fs.readdirSync(UPLOADS).find((f) => f.replace(/^\d+_/, "") === safe && fs.statSync(path.join(UPLOADS, f)).size === size);
  if (!hit) return res.json({ found: false });
  try {
    const p = path.join(UPLOADS, hit);
    res.json({ found: true, path: p, name: req.body.name, ...(await probe(p)) });
  } catch {
    res.json({ found: false });
  }
});

app.post("/api/movie/upload", upload.single("movie"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No file" });
    const info = await probe(req.file.path);
    res.json({ path: req.file.path, name: req.file.originalname, ...info });
  } catch (e) {
    res.status(400).json({ error: `Could not read the video: ${e.message}` });
  }
});

// Download the movie from a link (direct file, Google Drive or Dropbox) into the uploads folder.
app.post("/api/movie/url", (req, res) => {
  const url = String(req.body.url || "").trim();
  if (!url) return res.status(400).json({ error: "Paste a link first." });
  res.json({ jobId: startJob("download", (update) => downloadMovie(url, UPLOADS, update)) });
});

// Use a file already on this computer (no copy, good for multi-GB movies).
app.post("/api/movie/local", async (req, res) => {
  try {
    const p = path.resolve(String(req.body.path || "").replace(/^~(?=$|\/)/, process.env.HOME));
    if (!fs.existsSync(p)) return res.status(400).json({ error: "File not found" });
    const info = await probe(p);
    res.json({ path: p, name: path.basename(p), ...info });
  } catch (e) {
    res.status(400).json({ error: `Could not read the video: ${e.message}` });
  }
});

// Open the Mac's own Finder "choose file" window, so the movie is used in place (no copy).
app.post("/api/choose", (req, res) => {
  const kind = req.body.kind === "srt" ? "srt" : "movie";
  if (process.platform !== "darwin") return res.status(400).json({ error: "The file picker works on macOS only. Paste the path instead." });
  const types = kind === "srt" ? '{"srt", "public.plain-text"}' : '{"public.movie", "public.video", "org.matroska.mkv", "mkv", "mp4", "mov", "avi", "webm", "m4v"}';
  const where = kind === "srt" ? "path to downloads folder" : "path to movies folder";
  const prompt = kind === "srt" ? "Choose the subtitles (.srt) file" : "Choose the movie file";
  // Cancel (error -128) is caught inside AppleScript and returned as a normal answer, so it is
  // never confused with a real failure.
  const script = `activate
try
  set f to choose file with prompt "${prompt}" of type ${types} default location (${where})
  return POSIX path of f
on error msg number n
  if n is -128 then return "CANCELLED"
  return "ERROR " & n & ": " & msg
end try`;
  execFile("osascript", ["-e", script], { timeout: 10 * 60 * 1000 }, async (err, stdout, stderr) => {
    const p = String(stdout || "").trim();
    if (p === "CANCELLED" || (err && /-128|User canceled/i.test(stderr || ""))) return res.json({ cancelled: true });
    if (err || !p || p.startsWith("ERROR ")) {
      const why = p.startsWith("ERROR ")
        ? p.slice(6)
        : String(stderr || "").trim() || (err?.killed ? "the picker was closed after 10 minutes" : `osascript exit ${err?.code ?? "?"}${err?.signal ? ` (${err.signal})` : ""}`);
      console.error("File picker failed:", why);
      return res.status(500).json({ error: `The Finder picker didn't return a file (${why}). Use "Choose movie file…" or paste the path instead.` });
    }
    try {
      if (kind === "srt") {
        return res.json({ path: p, name: path.basename(p), text: fs.readFileSync(p, "utf8") });
      }
      const info = await probe(p);
      res.json({ path: p, name: path.basename(p), ...info });
    } catch (e) {
      res.status(400).json({ error: `Could not read ${path.basename(p)}: ${e.message}` });
    }
  });
});

// ---------- script ----------
app.post("/api/script", (req, res) => {
  const b = req.body;
  if (!b.srtText && !b.useOnline) return res.status(400).json({ error: "Add a subtitles file or turn on online story search." });
  if (b.useOnline && !b.title) return res.status(400).json({ error: "Movie title is needed for online search." });
  const targetSeconds = Math.round((Number(b.targetMinutes) || 8) * 60);
  const engine = b.engine || "api";
  const id = startJob("script", async (update) => {
    const log = (m) => update({ log: m });
    if (engine === "ollama") {
      // Local model: can't browse, so the app fetches the plot from Wikipedia itself.
      let plotText = b.plotText || "";
      if (b.useOnline && !plotText) {
        update({ step: "Fetching the story from Wikipedia", progress: 0.05 });
        plotText = (await fetchWikipediaPlot(b, log)).plot;
      }
      if (!b.ollamaModel) throw new Error("Pick a local model.");
      update({ step: `Writing Tamil script with ${b.ollamaModel} (local)`, progress: 0.15 });
      const prompt = buildChatPrompt({ ...b, plotText, targetSeconds, searchInChat: false });
      const out = await runOllama(b.ollamaModel, prompt, { schema: jsonSchema, log });
      update({ step: "Reading the reply", progress: 0.95 });
      const script = importChatReply(out, { movieDuration: b.movieDuration });
      log(`Script ready: ${script.scenes.length} scenes.`);
      return { script, plotText };
    }
    if (engine !== "api") {
      // CLI engines: one prompt; the CLI does its own web search when online search is on.
      // Online story: the app reads Wikipedia first, so the CLI only searches the web itself
      // when Wikipedia has nothing certain (web searching is what makes Grok run out of turns).
      let plotText = b.plotText || "";
      let web = false;
      if (b.useOnline && !plotText) {
        update({ step: "Fetching the story from Wikipedia", progress: 0.05 });
        try {
          const wiki = await fetchWikipediaPlot(b, log);
          // Only a page confirmed to be this movie (year + language in its intro) is used;
          // otherwise it may be a different film, so the AI searches the web instead.
          if (wiki.confirmed) plotText = wiki.plot;
          else {
            log(`Not using "${wiki.page}": it may be a different movie. The AI will search the web itself.`);
            web = true;
          }
        } catch (e) {
          log(`${e.message} The AI will search the web itself.`);
          web = true;
        }
      }
      const label = ENGINES[engine]?.label || engine;
      update({ step: `Writing Tamil script with ${label}`, progress: 0.15 });
      const prompt = (withWeb) => buildChatPrompt({ ...b, plotText, targetSeconds, searchInChat: withWeb });
      // The CLI gives no progress while it works: move the bar slowly and show the elapsed time.
      const onTick = (sec) =>
        update({ step: `Writing Tamil script with ${label} · ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`, progress: Math.min(0.85, 0.15 + 0.7 * (1 - Math.exp(-sec / 240))), quiet: true });
      const out = await runCli(engine, prompt(web), { web, log, schema: jsonSchema, onTick, retryPrompt: prompt(false) });
      update({ step: "Reading the reply", progress: 0.9 });
      const script = importChatReply(out, { movieDuration: b.movieDuration });
      log(`Script ready: ${script.scenes.length} scenes.`);
      return { script };
    }
    let plotText = b.plotText || "";
    if (b.useOnline && !plotText) {
      update({ step: "Searching online for the story", progress: 0.1 });
      plotText = await researchPlot(b, log);
    }
    update({ step: "Writing Tamil narration script", progress: 0.4 });
    const script = await generateScript({ ...b, plotText, targetSeconds, movieDuration: b.movieDuration }, log);
    return { script, plotText };
  });
  res.json({ jobId: id });
});

// No-key mode: the prompt to paste into Claude / Gemini / Grok in the browser.
app.post("/api/script/prompt", (req, res) => {
  const b = req.body;
  if (!b.srtText && !b.useOnline) return res.status(400).json({ error: "Add a subtitles file or turn on online story search." });
  if (b.useOnline && !b.title) return res.status(400).json({ error: "Movie title is needed for online search." });
  const targetSeconds = Math.round((Number(b.targetMinutes) || 8) * 60);
  res.json({ prompt: buildChatPrompt({ ...b, targetSeconds, searchInChat: !!b.useOnline }) });
});

// No-key mode: turn the pasted chat reply into a script.
app.post("/api/script/import", (req, res) => {
  try {
    res.json(importChatReply(req.body.text, { movieDuration: req.body.movieDuration }));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Rewrite one scene, or write a new one, with the chosen AI.
app.post("/api/scene/rewrite", async (req, res) => {
  try {
    const b = req.body;
    if (!b.script?.scenes?.[b.index]) return res.status(400).json({ error: "Scene not found." });
    res.json(await rewriteScene(b, (m) => console.log("[scene]", m)));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Continuity pass over the whole script (runs as a job: it can take a few minutes locally).
app.post("/api/script/polish", (req, res) => {
  const b = req.body;
  if (!b.script?.scenes?.length) return res.status(400).json({ error: "No script to polish." });
  const id = startJob("polish", async (update) => {
    update({ step: "Smoothing the story flow between scenes", progress: 0.2 });
    const script = await polishScript(b, (m) => update({ log: m }));
    return { script };
  });
  res.json({ jobId: id });
});

// Name who is talking in every clip (talks, pitches, panels), from the transcript.
app.post("/api/script/speakers", (req, res) => {
  const b = req.body;
  if (!b.script?.scenes?.length) return res.status(400).json({ error: "No script yet." });
  const id = startJob("speakers", async (update) => {
    update({ step: "The AI is working out who speaks in each clip", progress: 0.2 });
    return labelSpeakers(b, (m) => update({ log: m }));
  });
  res.json({ jobId: id });
});

// Re-apply clip defaults after manual edits (e.g. user cleared clips of a scene).
app.post("/api/script/normalise", (req, res) => {
  res.json(normaliseScript(req.body.script, { movieDuration: req.body.movieDuration }));
});

// The script checked against the movie and its subtitles (times, movie moments, name cards).
app.post("/api/script/check", (req, res) => {
  if (!req.body?.script?.scenes) return res.status(400).json({ error: "No script." });
  const script = normaliseScript(req.body.script, { movieDuration: req.body.movieDuration });
  res.json(checkRecap(script, { movieDuration: req.body.movieDuration, cues: typeof req.body.srtText === "string" ? parseSrt(req.body.srtText) : [], kind: kindOf(req.body.style || "") }));
});

// ---------- render ----------
// Only one render runs at a time: two renders share the voice worker and the CPU, so both
// crawl, and a second click (or a reload, or another tab) used to start a duplicate.
// A new request while one is running gets the running job back instead.
let activeRender = null;
const renderRunning = () => activeRender && jobs.get(activeRender)?.status === "running";
app.get("/api/render/active", (_req, res) => res.json(renderRunning() ? { jobId: activeRender } : {}));
app.post("/api/render", (req, res) => {
  if (renderRunning()) return res.json({ jobId: activeRender, already: true });
  const { moviePath, script, config } = req.body;
  if (!moviePath || !fs.existsSync(moviePath)) return res.status(400).json({ error: "Movie file missing." });
  if (!script?.scenes?.length) return res.status(400).json({ error: "Script has no scenes." });
  const runId = `${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const outDir = path.join(OUTPUTS, runId);
  const id = startJob("render", async (update) => {
    const r = await renderRecap({ moviePath, script, config, outDir, update, srtText: typeof req.body.srtText === "string" ? req.body.srtText : "" });
    return { ...r, base: `/files/${runId}/` };
  });
  activeRender = id;
  res.json({ jobId: id });
});

// Past renders, newest first, so a finished video can be reopened and re-rendered.
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
app.get("/api/runs", (_req, res) => {
  const dirs = fs.existsSync(OUTPUTS) ? fs.readdirSync(OUTPUTS).filter((d) => fs.existsSync(path.join(OUTPUTS, d, "script.json"))) : [];
  res.json(dirs.sort().reverse().map((id) => {
    const s = readJson(path.join(OUTPUTS, id, "script.json"));
    const run = readJson(path.join(OUTPUTS, id, "run.json"));
    return { id, title: s?.movie_title || id, voiceRate: run?.result?.voiceRate, hasMovie: !!run?.moviePath && fs.existsSync(run.moviePath) };
  }));
});
app.get("/api/runs/:id", (req, res) => {
  const dir = path.join(OUTPUTS, path.basename(req.params.id));
  const script = readJson(path.join(dir, "script.json"));
  if (!script) return res.status(404).json({ error: "That video's script is missing." });
  const run = readJson(path.join(dir, "run.json")) || {};
  let result = run.result;
  if (!result) {
    // Older runs have no run.json: rebuild the output list from the files.
    const files = fs.readdirSync(dir);
    const outputs = files.filter((f) => /^(recap|part_\d+)\.mp4$/.test(f)).sort((a, b) => (a === "recap.mp4" ? -1 : b === "recap.mp4" ? 1 : a.localeCompare(b, undefined, { numeric: true })))
      .map((name) => ({ name, captions: name.replace(".mp4", ".ta.srt"), duration: 0, label: name === "recap.mp4" ? "Full recap" : name.replace("part_", "Part ").replace(".mp4", "") }));
    result = { outputs, youtube: "youtube.txt" };
  }
  const movieOk = run.moviePath && fs.existsSync(run.moviePath);
  res.json({ script, config: run.config || null, movie: movieOk ? { path: run.moviePath } : null, result: { ...result, base: `/files/${path.basename(dir)}/` } });
});


// Delete one past video (its whole folder).
app.delete("/api/runs/:id", (req, res) => {
  const dir = path.join(OUTPUTS, path.basename(req.params.id));
  if (!fs.existsSync(path.join(dir, "script.json"))) return res.status(404).json({ error: "Video not found." });
  fs.rmSync(dir, { recursive: true, force: true });
  res.json({ ok: true });
});

// Disk used by the app, and clearing it.
function dirSize(p) {
  if (!fs.existsSync(p)) return 0;
  const st = fs.statSync(p);
  if (!st.isDirectory()) return st.size;
  return fs.readdirSync(p).reduce((a, f) => a + dirSize(path.join(p, f)), 0);
}
const STORE = {
  videos: { dir: OUTPUTS, keep: (f) => f === "subtitles" },
  subtitles: { dir: path.join(OUTPUTS, "subtitles"), keep: () => false },
  uploads: { dir: UPLOADS, keep: () => false },
};
app.get("/api/storage", (_req, res) => {
  const out = {};
  for (const [k, { dir, keep }] of Object.entries(STORE)) {
    const items = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => !keep(f) && !f.startsWith(".")) : [];
    out[k] = { count: items.length, bytes: items.reduce((a, f) => a + dirSize(path.join(dir, f)), 0) };
  }
  res.json(out);
});
app.delete("/api/storage/:kind", (req, res) => {
  const s = STORE[req.params.kind];
  if (!s) return res.status(400).json({ error: "Unknown storage kind." });
  if (fs.existsSync(s.dir)) {
    for (const f of fs.readdirSync(s.dir)) if (!s.keep(f)) fs.rmSync(path.join(s.dir, f), { recursive: true, force: true });
  }
  res.json({ ok: true });
});

app.use("/files", express.static(OUTPUTS));

// ---------- YouTube chapters for a full video (separate from recaps) ----------
const chapterStore = createStore(path.join(WORKSPACE, "chapters"));
const chapterRoute = (fn) => async (req, res) => {
  try {
    res.json(await fn(req));
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message });
  }
};
app.get("/api/chapters", chapterRoute(() => chapterStore.list()));
app.post("/api/chapters", chapterRoute((req) => chapterStore.create(req.body.path, req.body.name)));
// A running Whisper or AI job per project, so a reloaded page can pick it back up.
const chapterJobs = new Map();
const runningJob = (id) => {
  const j = chapterJobs.get(id);
  return j && jobs.get(j)?.status === "running" ? j : null;
};
app.get("/api/chapters/:id", chapterRoute((req) => ({ ...chapterStore.get(req.params.id), job: runningJob(req.params.id) })));
app.get("/api/chapters/:id/transcript", chapterRoute((req) => ({ text: chapterStore.load(req.params.id).srtText || "" })));
app.patch("/api/chapters/:id", chapterRoute((req) => chapterStore.rename(req.params.id, req.body.title)));
app.delete("/api/chapters/:id", chapterRoute((req) => (chapterStore.remove(req.params.id), { ok: true })));
// A subtitles file the page already turned into SRT text.
app.put("/api/chapters/:id/transcript", chapterRoute((req) => chapterStore.setTranscript(req.params.id, req.body.name, String(req.body.text || ""))));
app.put("/api/chapters/:id/chapters", chapterRoute((req) => chapterStore.setChapters(req.params.id, req.body.chapters)));
// No subtitles: make the transcript from the video's audio with Whisper.
app.post("/api/chapters/:id/transcribe", chapterRoute((req) => {
  const p = chapterStore.load(req.params.id);
  if (!fs.existsSync(p.videoPath)) throw new Error("The video file is missing.");
  if (runningJob(p.id)) return { jobId: runningJob(p.id) };
  const jobId = startJob("chapters-transcribe", async (update) => {
    const r = await transcribeMovie(p.videoPath, { language: req.body.language || "", update });
    return chapterStore.setTranscript(p.id, `Whisper (${r.language})`, r.srtText);
  });
  chapterJobs.set(p.id, jobId);
  return { jobId };
}));
// The AI splits the transcript into chapters, then a thumbnail is taken for each.
app.post("/api/chapters/:id/generate", chapterRoute((req) => {
  const p = chapterStore.load(req.params.id);
  if (runningJob(p.id)) return { jobId: runningJob(p.id) };
  const jobId = startJob("chapters-ai", async (update) => {
    const list = await aiChapters({ srtText: p.srtText, duration: p.duration, engine: req.body.engine, ollamaModel: req.body.ollamaModel, count: req.body.count }, update);
    update({ step: "Taking a thumbnail for each chapter", progress: 0.9 });
    return chapterStore.setChapters(p.id, list, { merge: true });
  });
  chapterJobs.set(p.id, jobId);
  return { jobId };
}));
// The video itself, streamed with range requests so the player can seek.
app.get("/api/chapters/:id/video", (req, res) => {
  try {
    const p = chapterStore.load(req.params.id);
    if (!fs.existsSync(p.videoPath)) return res.status(404).end();
    res.sendFile(p.videoPath);
  } catch {
    res.status(404).end();
  }
});
app.use("/chapter-files", express.static(chapterStore.root));

// ---------- What the page has open (step, script, settings…), kept on disk, not in the browser ----------
const STATE_FILE = path.join(WORKSPACE, "state.json");
const readState = () => {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
  } catch {
    return {};
  }
};
app.get("/api/state", (_req, res) => res.json(readState()));
app.put("/api/state/:key", (req, res) => {
  const key = String(req.params.key);
  if (!/^[\w.-]{1,60}$/.test(key)) return res.status(400).json({ error: "Bad key." });
  const st = readState();
  if (req.body.value === null || req.body.value === undefined) delete st[key];
  else st[key] = req.body.value;
  const tmp = `${STATE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(st));
  fs.renameSync(tmp, STATE_FILE); // never leaves a half-written file
  res.json({ ok: true });
});

// ---------- Shorts v2: a vertical Short cut from a full video ----------
// Everything is kept on disk in workspace/shorts/<id>/ (the browser stores nothing).
const shortsStore = createShortsStore(path.join(WORKSPACE, "shorts"));
const shortJobs = new Map();
const shortJob = (id) => {
  const j = shortJobs.get(id);
  return j && jobs.get(j)?.status === "running" ? j : null;
};
const startShortJob = (id, kind, fn) => {
  if (shortJob(id)) return { jobId: shortJob(id) };
  const jobId = startJob(kind, fn);
  shortJobs.set(id, jobId);
  return { jobId };
};
app.get("/api/shorts", chapterRoute(() => shortsStore.list()));
app.post("/api/shorts", chapterRoute((req) => shortsStore.create(req.body.path, req.body.name)));
app.get("/api/shorts/:id/cues", chapterRoute((req) => shortsStore.cues(req.params.id)));
app.get("/api/shorts/:id", chapterRoute((req) => {
  const p = shortsStore.get(req.params.id);
  const jobId = shortJob(p.id);
  return { ...p, job: jobId ? { id: jobId, kind: jobs.get(jobId)?.kind } : null };
}));
app.get("/api/shorts/:id/transcript", chapterRoute((req) => ({ text: shortsStore.load(req.params.id).srtText || "" })));
app.patch("/api/shorts/:id", chapterRoute((req) => shortsStore.rename(req.params.id, req.body.title)));
app.delete("/api/shorts/:id", chapterRoute((req) => (shortsStore.remove(req.params.id), { ok: true })));
app.put("/api/shorts/:id/transcript", chapterRoute((req) => shortsStore.setTranscript(req.params.id, req.body.name, String(req.body.text || ""))));
app.put("/api/shorts/:id/short", chapterRoute((req) => shortsStore.setShort(req.params.id, req.body.short)));
app.post("/api/shorts/:id/asset", chapterRoute((req) => shortsStore.addAsset(req.params.id, req.body.name, req.body.data)));
// Card designs: built-in covers plus the user's own saved templates.
const cardTemplates = createTemplateStore(path.join(WORKSPACE, "shorts-templates"));
app.get("/api/shorts-templates", chapterRoute(() => cardTemplates.list()));
app.post("/api/shorts-templates", chapterRoute((req) => {
  const p = shortsStore.load(req.body.projectId);
  return cardTemplates.save(shortsStore.dirOf(p.id), req.body);
}));
app.patch("/api/shorts-templates/:tid", chapterRoute((req) => (cardTemplates.rename(req.params.tid, req.body.name), { ok: true })));
app.delete("/api/shorts-templates/:tid", chapterRoute((req) => (cardTemplates.remove(req.params.tid), { ok: true })));
app.use("/shorts-tpl", express.static(cardTemplates.files));
// Use a template in a project: its pictures are copied into the project.
app.post("/api/shorts/:id/apply-template", chapterRoute((req) => cardTemplates.copyIntoProject(req.body.card || {}, shortsStore.dirOf(shortsStore.load(req.params.id).id))));
app.get("/api/shorts/:id/frame", async (req, res) => {
  try {
    const p = shortsStore.load(req.params.id);
    res.sendFile(await frameAt(p, shortsStore.dirOf(p.id), req.query.t));
  } catch {
    res.status(404).end();
  }
});
app.get("/api/shorts-styles", chapterRoute(() => styleList()));
// Clears earlier style previews, then renders a new one (a few seconds of video and 3 stills).
app.post("/api/shorts/:id/style-preview", chapterRoute(async (req) => {
  const dir = shortsStore.dirOf(req.params.id);
  const pv = path.join(dir, "previews");
  for (const f of (fs.existsSync(pv) ? fs.readdirSync(pv, { withFileTypes: true }) : []).filter((d) => d.isDirectory() && d.name.startsWith("style-"))) fs.rmSync(path.join(dir, "previews", f.name), { recursive: true, force: true });
  return previewStyle(shortsStore.load(req.params.id), dir, req.body.look || {});
}));
app.post("/api/shorts/:id/card-preview", chapterRoute((req) => previewCard(shortsStore.load(req.params.id), shortsStore.dirOf(req.params.id), req.body.card || {}, req.body.look || {})));
app.delete("/api/shorts/:id/renders/:rid", chapterRoute((req) => shortsStore.removeRender(req.params.id, req.params.rid)));
app.post("/api/shorts/:id/transcribe", chapterRoute((req) => {
  const p = shortsStore.load(req.params.id);
  if (!fs.existsSync(p.videoPath)) throw new Error("The video file is missing.");
  return startShortJob(p.id, "shorts-transcribe", async (update) => {
    const r = await transcribeMovie(p.videoPath, { language: req.body.language || "", update });
    return shortsStore.setTranscript(p.id, `Whisper (${r.language})`, r.srtText);
  });
}));
app.post("/api/shorts/:id/draft", chapterRoute((req) => {
  const p = shortsStore.load(req.params.id);
  return startShortJob(p.id, "shorts-draft", async (update) => {
    const short = await draftShort(p, req.body, update);
    return shortsStore.setShort(p.id, short);
  });
}));
app.post("/api/shorts/:id/topics", chapterRoute((req) => {
  const p = shortsStore.load(req.params.id);
  return startShortJob(p.id, "shorts-topics", async (update) => shortsStore.setTopics(p.id, await findTopics(p, req.body, update)));
}));
app.post("/api/shorts/:id/fill-graphics", chapterRoute((req) => {
  const p = shortsStore.load(req.params.id);
  return startShortJob(p.id, "shorts-graphics", async (update) => {
    const short = await fillGraphics(p, req.body, update);
    return shortsStore.setShort(p.id, short);
  });
}));
// The clip editor (like Edit scenes): one clip's text by AI (answers directly), and jobs that
// change the clips (speakers, narration flow, a new clip found by description).
app.post("/api/shorts/:id/clip-ai", chapterRoute((req) => rewriteClipText(shortsStore.load(req.params.id), req.body)));
for (const [route, kind, fn] of [["find-speakers", "shorts-speakers", findClipSpeakers], ["polish", "shorts-polish", polishClips], ["find-moment", "shorts-moment", findMoment]]) {
  app.post(`/api/shorts/:id/${route}`, chapterRoute((req) => {
    const p = shortsStore.load(req.params.id);
    return startShortJob(p.id, kind, async (update) => shortsStore.setShort(p.id, await fn(p, req.body, update)));
  }));
}
app.post("/api/shorts/:id/render", chapterRoute((req) => {
  const p = shortsStore.load(req.params.id);
  return startShortJob(p.id, "shorts-render", async (update) => {
    const r = await renderShort(shortsStore.load(p.id), shortsStore.dirOf(p.id), update);
    return shortsStore.addRender(p.id, r);
  });
}));
app.get("/api/shorts/:id/video", (req, res) => {
  try {
    const p = shortsStore.load(req.params.id);
    if (!fs.existsSync(p.videoPath)) return res.status(404).end();
    res.sendFile(p.videoPath);
  } catch {
    res.status(404).end();
  }
});
app.use("/shorts-files", express.static(shortsStore.root));
// Shorts v3 (its own projects and code; v2 above is unchanged)
mountShorts3(app, { root: path.join(WORKSPACE, "shorts3"), jobs, startJob, chapterRoute, cardTemplates });
// Shorts v4: a copy of v3 with its own projects and code (v2 and v3 are unchanged)
mountShorts4(app, { root: path.join(WORKSPACE, "shorts4"), jobs, startJob, chapterRoute, cardTemplates });
mountShorts5(app, { root: path.join(WORKSPACE, "shorts5"), jobs, startJob, chapterRoute, cardTemplates });
// Signals v1: a copy of v5 with its own projects and code (v5 is unchanged)
const signals1Store = mountSignals1(app, { root: path.join(WORKSPACE, "signals1"), jobs, startJob, chapterRoute, cardTemplates });
// GFTN sessions become Signals v1 projects (several sessions in one project)
mountGftnImport(app, { store: signals1Store, eventsRoot: path.join(WORKSPACE, "signals1-events"), uploads: UPLOADS, startJob, chapterRoute });
mountGftnThumbs(app, { root: path.join(WORKSPACE, "gftn-thumbs"), uploads: UPLOADS, chapterRoute });
// new UI: a GFTN program's own settings (logos, details, theme, templates)
mountProgramSettings(app, { root: path.join(WORKSPACE, "program-settings"), chapterRoute });

// Production: serve the built React app.
const dist = path.join(ROOT, "dist");
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^\/(?!api|files).*/, (_req, res) => res.sendFile(path.join(dist, "index.html")));
}

const PORT = Number(process.env.API_PORT) || 5174;
// HOST=0.0.0.0 shares it on the network on purpose; by default only this Mac can reach it.
const HOST = process.env.HOST || "127.0.0.1";
app.listen(PORT, HOST, () => {
  console.log(`API on http://${HOST === "127.0.0.1" ? "localhost" : HOST}:${PORT}  (outputs in ${OUTPUTS})`);
  if (!ffmpegHas("ass")) console.warn("Note: this ffmpeg has no libass (`ass` filter): Shorts captions and graphics will fail. brew install ffmpeg-full");
});
