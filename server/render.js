// Render pipeline: Tamil TTS per scene -> movie clips cut to fit -> recap video,
// optional YouTube Shorts parts, Tamil captions (.srt) and upload metadata.
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { ownPaceVoice, synthesize } from "./tts.js";
import { concatAudio, concatCopy, duration, probe, run } from "./ffmpeg.js";
import { buildSrt, tsToSeconds, parseSrt } from "./srt.js";
import { checkRecap } from "./check-recap.js";
import { kindOf } from "./script.js";
import { spawn as spawnRaw } from "node:child_process";
import { track, onStop } from "./jobctx.js";
import { num, oneOf } from "./safe.js";
import { normalizeFile } from "./loudness.js";

// every program a job starts is tracked, so Stop can end it at once
const spawn = (...a) => track(spawnRaw(...a));
import os from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PY = path.join(ROOT, "tts-env", "bin", "python");
const FACE_MODEL = path.join(os.homedir(), ".cache", "recap-faces", "face_detection_yunet_2023mar.onnx");
const FONT_BOLD = "/System/Library/Fonts/Supplemental/Arial Bold.ttf";
const FONT_ANY = "/System/Library/Fonts/Supplemental/Arial Unicode.ttf"; // names in Tamil and other scripts

const TAIL = 0.4; // seconds of breathing room after each scene's narration

const SIZES = {
  "16:9": { 1080: [1920, 1080], 720: [1280, 720] },
  "9:16": { 1080: [1080, 1920], 720: [720, 1280] },
};

// Fold the hook into the first scene and the outro into the last one.
export function narrationScenes(script) {
  const scenes = script.scenes.map((s) => ({ ...s, clips: [...s.clips] }));
  if (script.hook) scenes[0].narration = `${script.hook} ${scenes[0].narration}`;
  if (script.outro) scenes[scenes.length - 1].narration += ` ${script.outro}`;
  return scenes.filter((s) => s.narration.trim());
}

// Stretch or shrink the chosen clips so they last exactly `need` seconds.
export function planClips(clips, need, movieDur) {
  let list = clips
    .map((c) => ({ start: Math.max(0, c.start), end: Math.min(c.end, movieDur || c.end), speaker: c.speaker || "" }))
    .filter((c) => c.end - c.start > 0.5)
    .sort((a, b) => a.start - b.start);
  if (!list.length) list = [{ start: 0, end: Math.min(need, movieDur || need) }];

  const total = list.reduce((a, c) => a + (c.end - c.start), 0);
  if (total > need) {
    const k = need / total;
    list = list.map((c) => ({ ...c, end: c.start + (c.end - c.start) * k }));
    // Very short pieces look like flicker; drop pieces under 1s when there are several.
    if (list.length > 1) {
      const kept = list.filter((c) => c.end - c.start >= 1);
      if (kept.length) {
        const t2 = kept.reduce((a, c) => a + (c.end - c.start), 0);
        list = kept.map((c) => ({ ...c, end: c.start + (c.end - c.start) * (need / t2) }));
      }
    }
  } else if (total < need) {
    let deficit = need - total;
    const per = deficit / list.length;
    for (const c of list) {
      const room = (movieDur || Infinity) - c.end;
      const add = Math.min(per, room);
      c.end += add;
      deficit -= add;
    }
    if (deficit > 0.05) {
      // Near the end of the movie: extend backwards from the first clip instead.
      list[0].start = Math.max(0, list[0].start - deficit);
    }
  }
  return list.map((c) => ({ start: c.start, len: Math.max(0.5, c.end - c.start), speaker: c.speaker || "" }));
}

// x position (pixels) of a 9:16 window that follows the speaker: a piecewise-linear path
// through the face positions found by scripts/faces.py, kept inside the picture.
function followExpr(track, W) {
  const pts = [];
  track.t.forEach((t, k) => {
    const x = track.x[k];
    // keep only the points where the path bends
    if (k === 0 || k === track.t.length - 1 || x !== track.x[k - 1] || x !== track.x[k + 1]) pts.push([t, x]);
  });
  const at = (k) => `(${pts[k][1]}*iw-${W / 2})`;
  let e = at(pts.length - 1);
  for (let k = pts.length - 2; k >= 0; k--) {
    const [t0, x0] = pts[k];
    const [t1, x1] = pts[k + 1];
    const seg = x0 === x1 ? at(k) : `(${x0}+(${x1 - x0})*(t-${t0})/${Math.max(0.01, t1 - t0)})*iw-${W / 2}`;
    e = `if(lt(t,${t1}),${seg},${e})`;
  }
  return `max(0,min(iw-${W},${e}))`;
}

function fitFilter(inLabel, outLabel, aspect, fit, W, H, tag, track) {
  if (aspect === "9:16" && fit === "speaker" && track && !track.wide) {
    return `[${inLabel}]scale=-2:${H},crop=${W}:${H}:x='${followExpr(track, W)}':y=0,fps=30,setsar=1,format=yuv420p[${outLabel}]`;
  }
  if (aspect === "9:16" && (fit === "blur" || fit === "speaker")) {
    const w4 = Math.round(W / 4 / 2) * 2;
    const h4 = Math.round(H / 4 / 2) * 2;
    return (
      `[${inLabel}]split[bgsrc${tag}][fgsrc${tag}];` +
      `[bgsrc${tag}]scale=${w4}:${h4}:force_original_aspect_ratio=increase,crop=${w4}:${h4},boxblur=10:2,scale=${W}:${H}[bg${tag}];` +
      `[fgsrc${tag}]scale=${W}:-2[fg${tag}];` +
      `[bg${tag}][fg${tag}]overlay=(W-w)/2:(H-h)/2,fps=30,setsar=1,format=yuv420p[${outLabel}]`
    );
  }
  if (fit === "crop") {
    return `[${inLabel}]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=30,setsar=1,format=yuv420p[${outLabel}]`;
  }
  return `[${inLabel}]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black,fps=30,setsar=1,format=yuv420p[${outLabel}]`;
}

const ENCODE = [
  "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-r", "30", "-pix_fmt", "yuv420p",
  "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
];

// Lower-third name tag ("Priya Raman" / "GXS Bank") for the first seconds of a clip where a
// new person starts talking. Text goes through files so names need no escaping.
async function nameTag(speaker, outFile, k, W, H) {
  const [name, ...rest] = String(speaker).split(",");
  const role = rest.join(",").trim();
  const base = outFile.replace(/\.mp4$/, "");
  await fs.writeFile(`${base}_n${k}.txt`, name.trim());
  if (role) await fs.writeFile(`${base}_r${k}.txt`, role);
  const font = (t) => (/^[\x00-\x7F]*$/.test(t) ? FONT_BOLD : FONT_ANY);
  const vertical = H > W;
  const size = Math.round((vertical ? W : H) / (vertical ? 19 : 22));
  const x = Math.round(W * (vertical ? 0.06 : 0.045));
  const y = Math.round(H * (vertical ? 0.77 : 0.78));
  const show = "enable='lt(t,4.5)':alpha='if(lt(t,0.35),t/0.35,if(gt(t,4.1),(4.5-t)/0.4,1))'";
  let tag =
    `drawtext=fontfile='${font(name)}':textfile='${base}_n${k}.txt':fontsize=${size}:fontcolor=white:` +
    `box=1:boxcolor=black@0.62:boxborderw=${Math.round(size * 0.35)}:x=${x}:y=${y}:${show}`;
  if (role) {
    const rs = Math.round(size * 0.62);
    tag +=
      `,drawtext=fontfile='${font(role)}':textfile='${base}_r${k}.txt':fontsize=${rs}:fontcolor=0xF2C46D:` +
      `box=1:boxcolor=black@0.62:boxborderw=${Math.round(size * 0.3)}:x=${x}:y=${y + Math.round(size * 1.55)}:${show}`;
  }
  return tag;
}

// Where the speaking person is in every clip (scripts/faces.py), for 9:16 "follow the speaker".
// Who speaks when in each clip, by voice (the sound split by voice, sherpa-onnx). Listens to
// the clips only, all in one go so a voice keeps its number across clips. null when the voice
// models aren't installed (then the picture alone decides).
const VOICE_DIR = path.join(os.homedir(), ".cache", "recap-voices");
const VOICE_SEG = path.join(VOICE_DIR, "sherpa-onnx-pyannote-segmentation-3-0", "model.onnx");
const VOICE_EMB = path.join(VOICE_DIR, "wespeaker_en_voxceleb_resnet34_LM.onnx");
export function findVoices(moviePath, clips) {
  if (!existsSync(VOICE_SEG) || !existsSync(VOICE_EMB)) return Promise.resolve(null);
  return new Promise((resolve) => {
    const p = spawn(PY, [path.join(ROOT, "scripts", "voices.py")], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("error", () => resolve(null));
    p.on("close", () => {
      try {
        const r = JSON.parse(out);
        resolve(r.error ? null : r);
      } catch {
        resolve(null);
      }
    });
    p.stdin.end(JSON.stringify({ video: moviePath, seg: VOICE_SEG, emb: VOICE_EMB, clips: clips.map((c) => ({ start: c.start, len: c.len })) }));
  });
}

// opts (v3 only; v2 calls without them and keeps the old behaviour): { topK, loneSeat }
export function findFaces(moviePath, clips, opts = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(PY, [path.join(ROOT, "scripts", "faces.py")], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) => {
      try {
        const r = JSON.parse(out);
        if (r.error) return reject(new Error(r.error));
        resolve(r);
      } catch {
        reject(new Error(`Finding faces failed (${code}): ${err.split("\n").filter((l) => !/WARN/.test(l)).slice(-3).join(" ")}`));
      }
    });
    p.stdin.end(JSON.stringify({ video: moviePath, model: FACE_MODEL, clips: clips.map((c) => ({ start: c.start, len: c.len, speaker: c.speaker || "", turns: c.turns || [] })), step: 0.5, ...opts }));
  });
}

// A scene's "movie moment": after the voice-over, the movie plays with its own sound
// for a few seconds (a punch dialogue, a song line). Returns the clip to play, or null.
export function movieMoment(scene, clips, movieDur) {
  const m = scene.movieMoment;
  const len = Math.min(30, Number(m?.seconds) || 0);
  if (len < 0.5) return null;
  let start = m.start !== "" && m.start != null ? tsToSeconds(m.start) : NaN;
  if (!Number.isFinite(start)) {
    const last = clips[clips.length - 1];
    start = last ? last.start + last.len : 0; // carry on from where the scene's clips stop
  }
  if (movieDur) start = Math.max(0, Math.min(start, movieDur - len));
  return { start, len };
}

export async function renderSegment({ moviePath, movieInfo, clips, narrationWav, need, outFile, cfg, moment, tracks = [] }) {
  const [W, H] = SIZES[cfg.aspect][cfg.resolution];
  const fade = Math.max(0.05, Number(cfg.momentFade ?? 0.8));
  const total = need + (moment ? moment.len : 0);
  if (moment) clips = [...clips, moment];
  const args = ["-y", "-v", "error"];
  clips.forEach((c) => args.push("-ss", c.start.toFixed(3), "-t", c.len.toFixed(3), "-i", moviePath));
  const narrIdx = clips.length;
  args.push("-i", narrationWav);

  const f = [];
  for (let k = 0; k < clips.length; k++) {
    const c = clips[k];
    // a character's name card (movies) on the first clip of the scene they first appear in
    const tag = c.card ? await nameTag(`${c.card.name}, ${c.card.role}`, outFile, k, W, H) : cfg.nameTags && c.tag ? await nameTag(c.speaker, outFile, k, W, H) : "";
    f.push(fitFilter(`${k}:v`, tag ? `f${k}` : `v${k}`, cfg.aspect, cfg.fit, W, H, k, tracks[k]));
    if (tag) f.push(`[f${k}]${tag}[v${k}]`);
    if (movieInfo.hasAudio) f.push(`[${k}:a]aresample=48000,aformat=channel_layouts=stereo[a${k}]`);
  }
  if (movieInfo.hasAudio) {
    f.push(`${clips.map((_, k) => `[v${k}][a${k}]`).join("")}concat=n=${clips.length}:v=1:a=1[vc][ac]`);
    // Movie sound sits low under the voice, then rises to full for the movie moment.
    const vol = moment
      ? `'if(lt(t,${need.toFixed(3)}),${cfg.bgVolume},min(1,${cfg.bgVolume}+(1-${cfg.bgVolume})*(t-${need.toFixed(3)})/${fade}))':eval=frame`
      : `${cfg.bgVolume}`;
    f.push(`[ac]volume=${vol},apad[bga]`);
  } else {
    f.push(`${clips.map((_, k) => `[v${k}]`).join("")}concat=n=${clips.length}:v=1:a=0[vc]`);
    f.push(`anullsrc=r=48000:cl=stereo[bga]`);
  }
  f.push(`[vc]tpad=stop_mode=clone:stop_duration=30[v]`);
  f.push(`[${narrIdx}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${cfg.narrationGain},apad[nar]`);
  // (The voice has already finished when the moment starts, so it needs no fade of its own.)
  f.push(`[nar][bga]amix=inputs=2:duration=longest:normalize=0[a]`);

  args.push("-filter_complex", f.join(";"), "-map", "[v]", "-map", "[a]", "-t", total.toFixed(3), ...ENCODE, outFile);
  await run("ffmpeg", args);
}

// Split narration into caption lines and spread them over the scene by length.
function sceneCaptions(text, start, dur) {
  const pieces = (text.match(/[^.!?।]+[.!?।]*/g) || [text])
    .flatMap((s) => {
      // Break long sentences into ~8-word lines so they fit on screen.
      const w = s.trim().split(/\s+/).filter(Boolean);
      const out = [];
      for (let i = 0; i < w.length; i += 8) out.push(w.slice(i, i + 8).join(" "));
      return out;
    })
    .filter(Boolean);
  const total = pieces.reduce((a, p) => a + p.length, 0) || 1;
  let t = start;
  return pieces.map((p) => {
    const d = (dur * p.length) / total;
    const e = { start: t, end: t + d, text: p };
    t += d;
    return e;
  });
}

// Group consecutive scenes into parts no longer than maxSec (Shorts are up to 3 minutes).
function groupParts(durations, maxSec) {
  const parts = [];
  let cur = [];
  let len = 0;
  durations.forEach((d, i) => {
    if (cur.length && len + d > maxSec) {
      parts.push(cur);
      cur = [];
      len = 0;
    }
    cur.push(i);
    len += d;
  });
  if (cur.length) parts.push(cur);
  return parts;
}

// The render settings from a request, made safe: numbers in range and known choices only (they
// go into ffmpeg filter strings, so nothing else may get through).
export function tidyRenderConfig(c = {}) {
  return {
    aspect: oneOf(c.aspect, Object.keys(SIZES), "16:9"),
    resolution: SIZES["16:9"][Number(c.resolution)] ? Number(c.resolution) : 1080,
    fit: oneOf(c.fit, ["pad", "crop", "blur", "speaker"], "pad"),
    nameTags: !!c.nameTags,
    characterCards: c.characterCards !== false,
    bgVolume: num(c.bgVolume, 0.12, 0, 1),
    narrationGain: num(c.narrationGain, 1.5, 0, 4),
    momentFade: num(c.momentFade, 0.8, 0.05, 5),
    targetSeconds: num(c.targetSeconds, 480, 0, 3 * 3600),
    matchLength: c.matchLength !== false,
    voiceSpeed: num(c.voiceSpeed, 0, -20, 60),
    shortsSplitSeconds: num(c.shortsSplitSeconds, 0, 0, 3600),
    // final loudness in LUFS (YouTube plays at about -14); 0 = leave the sound as mixed
    loudness: c.loudness === 0 || c.loudness === "off" ? 0 : num(c.loudness, -14, -24, -9),
  };
}

export async function renderRecap({ moviePath, script, config, outDir, update, srtText = "" }) {
  // outDir is workspace/outputs/<run>; realistic-voice audio is cached once per workspace.
  const PARLER_CACHE = path.join(outDir, "..", "..", "parler-cache");
  const cfg = {
    voice: "ta-IN-PallaviNeural",
    aspect: "16:9",
    resolution: 1080,
    fit: "pad",
    nameTags: false,
    bgVolume: 0.12,
    narrationGain: 1.5,
    targetSeconds: 480,
    matchLength: true,
    voiceSpeed: ownPaceVoice(config?.voice) ? 0 : 15,
    shortsSplitSeconds: 0,
    ...config,
  };
  Object.assign(cfg, tidyRenderConfig(cfg));
  if (cfg.aspect === "9:16" && cfg.fit === "pad") cfg.fit = "blur";
  await fs.mkdir(outDir, { recursive: true });
  // a stopped render leaves nothing half-made behind
  onStop(() => fs.rm(outDir, { recursive: true, force: true }));
  const work = path.join(outDir, "work");
  await fs.mkdir(work, { recursive: true });

  const movieInfo = await probe(moviePath);
  // every time checked against the movie and its subtitles before anything is voiced or cut
  {
    const chk = checkRecap(script, { movieDuration: movieInfo.duration, cues: srtText ? parseSrt(srtText) : [], kind: kindOf(cfg.style || "") });
    script = chk.script;
    for (const x of chk.notes) update({ log: `${x.level === "warn" ? "⚠ " : ""}Scene ${x.scene}: ${x.text}.` });
  }
  const scenes = narrationScenes(script);
  const n = scenes.length;

  // 1. Narration audio (and one speed correction pass to land near the target length).
  async function speakAll(ratePercent, label) {
    const out = [];
    // Time left, from how long the scenes that really had to be voiced took (saved scenes
    // come back in a moment and would make the estimate far too hopeful).
    let slowSecs = 0;
    let slowCount = 0;
    for (let i = 0; i < n; i++) {
      const perScene = slowCount ? slowSecs / slowCount : 0;
      const left = perScene * (n - i);
      const eta = perScene
        ? ` · about ${perScene >= 60 ? `${(perScene / 60).toFixed(1)} min` : `${Math.round(perScene)} s`} per scene, ${left >= 90 ? `${Math.round(left / 60)} min` : `${Math.round(left)} s`} left`
        : "";
      const step = `${label}: scene ${i + 1}/${n}${eta}`;
      update({ step, progress: 0.05 + 0.3 * (i / n) });
      const dir = path.join(work, `tts_${Math.round(ratePercent)}_${i}`);
      const t0 = Date.now();
      // A running clock on slow scenes, so a long one (Parler on a busy Mac can take minutes)
      // shows it is still working instead of looking frozen.
      const clock = setInterval(() => {
        const s = Math.round((Date.now() - t0) / 1000);
        if (s >= 10) update({ step: `${step} · voicing this one for ${s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`}`, quiet: true });
      }, 5000);
      let chunks;
      try {
        chunks = await synthesize(scenes[i].narration, dir, { voice: cfg.voice, ratePercent, cacheDir: PARLER_CACHE, log: (m) => update({ log: m }) });
      } finally {
        clearInterval(clock);
      }
      const took = (Date.now() - t0) / 1000;
      if (took > 3) {
        slowSecs += took;
        slowCount++;
      }
      const wav = path.join(work, `narr_${i}.wav`);
      await concatAudio(chunks, wav, path.join(dir, "list.txt"));
      out.push({ wav, dur: await duration(wav) });
    }
    return out;
  }

  // The chosen speed is a floor: length matching may speed the voice up to fit,
  // but never slows it below what the user picked (slow Tamil TTS sounds dragged).
  const baseRate = Math.max(-20, Math.min(60, Number(cfg.voiceSpeed) || 0));
  let rate = baseRate;
  let audio = await speakAll(rate, cfg.langStyle === "english" ? "English voice-over" : "Tamil voice-over");
  // Movie moments add their own seconds, so the voice only has to fit what is left of the target.
  const momentSecs = scenes.reduce((a, sc) => a + Math.min(30, Number(sc.movieMoment?.seconds) || 0), 0);
  const spoken = audio.reduce((a, x) => a + x.dur + TAIL, 0) + momentSecs;
  if (cfg.matchLength && cfg.targetSeconds && spoken > cfg.targetSeconds * 1.08) {
    // Edge rate is relative to normal speed: duration scales by (100 + base) / (100 + rate).
    // Parler and Gemini are sped up after the fact, which sounds rushed past about +10%; Edge re-speaks natively.
    const maxUp = ownPaceVoice(cfg.voice) ? 10 : 35;
    const voice = spoken - momentSecs;
    const room = Math.max(1, cfg.targetSeconds - momentSecs);
    rate = Math.min(baseRate + maxUp, (100 + baseRate) * (voice / room) - 100);
    update({ log: `Narration is ${Math.round(spoken)}s vs target ${cfg.targetSeconds}s; re-voicing at +${Math.round(rate)}% speed.` });
    audio = await speakAll(rate, "Adjusting voice speed");
  } else if (cfg.targetSeconds && spoken < cfg.targetSeconds * 0.92) {
    update({ log: `Narration is ${Math.round(spoken)}s, shorter than the ${cfg.targetSeconds}s target. Kept the voice at your speed; regenerate a longer script for a longer video.` });
  }

  // 2. One video segment per scene.
  const plans = scenes.map((sc, i) => {
    const need = audio[i].dur + TAIL;
    const clips = planClips(sc.clips, need, movieInfo.duration);
    return { need, clips, moment: movieMoment(sc, clips, movieInfo.duration) };
  });
  // Character cards (movies): over the scene's clip where a face is clearest (biggest single face),
  // put first, so the name sits on the person it names
  const carded = cfg.characterCards !== false ? plans.map((pl, i) => (scenes[i].card && pl.clips.length ? i : -1)).filter((i) => i >= 0) : [];
  if (carded.length) {
    try {
      const all = carded.flatMap((i) => plans[i].clips);
      const t = await findFaces(moviePath, all);
      let k = 0;
      let moved = 0;
      for (const i of carded) {
        const cl = plans[i].clips;
        const tr = t.slice(k, k + cl.length);
        k += cl.length;
        const best = tr.map((x, j) => ({ j, fw: !x.wide && Number.isFinite(x.fw) ? x.fw : 0 })).sort((a, b) => b.fw - a.fw)[0];
        if (best && best.fw > 0 && best.j > 0) {
          const [c] = cl.splice(best.j, 1);
          cl.unshift(c);
          moved += 1;
        }
        if (!best?.fw) update({ log: `⚠ Scene ${i + 1}: no clear face for ${scenes[i].card.name}'s name card.` });
      }
      if (moved) update({ log: `Name cards: ${moved} put on the clip with the clearest face.` });
    } catch (e) {
      update({ log: `Couldn't look for faces for the name cards (${e.message}).` });
    }
    for (const i of carded) plans[i].clips[0].card = scenes[i].card;
  }
  // Name tags: only where a different person starts talking, not on every clip.
  let lastSpeaker = "";
  for (const pl of plans)
    for (const c of pl.clips) {
      c.tag = !!c.speaker && c.speaker !== lastSpeaker;
      lastSpeaker = c.speaker || lastSpeaker;
    }
  // Follow the speaker (9:16): find the faces in every clip once, before cutting.
  let faceTracks = null;
  if (cfg.aspect === "9:16" && cfg.fit === "speaker") {
    update({ step: "Finding the speaker in each clip", progress: 0.33 });
    const all = plans.flatMap((pl) => [...pl.clips, ...(pl.moment ? [pl.moment] : [])]);
    try {
      const t = await findFaces(moviePath, all);
      faceTracks = [];
      let k = 0;
      for (const pl of plans) {
        const n2 = pl.clips.length + (pl.moment ? 1 : 0);
        faceTracks.push(t.slice(k, k + n2));
        k += n2;
      }
      const followed = t.filter((x) => !x.wide).length;
      update({ log: `Following the speaker in ${followed} of ${t.length} clips; the rest show the whole frame.` });
    } catch (e) {
      update({ log: `Couldn't find faces (${e.message}); using the blurred-edges fit instead.` });
    }
  }
  const segs = [];
  for (let i = 0; i < n; i++) {
    update({ step: `Cutting clips: scene ${i + 1}/${n}`, progress: 0.35 + 0.55 * (i / n) });
    const { need, clips, moment } = plans[i];
    const seg = path.join(work, `seg_${String(i).padStart(3, "0")}.mp4`);
    await renderSegment({ moviePath, movieInfo, clips, narrationWav: audio[i].wav, need, outFile: seg, cfg, moment, tracks: faceTracks?.[i] || [] });
    segs.push({ file: seg, dur: await duration(seg) });
  }

  // 3. Full recap + captions.
  update({ step: "Joining scenes", progress: 0.92 });
  const recap = path.join(outDir, "recap.mp4");
  await concatCopy(segs.map((s) => s.file), recap, path.join(work, "concat.txt"));

  const captionsFor = (idxs) => {
    let t = 0;
    const entries = [];
    for (const i of idxs) {
      entries.push(...sceneCaptions(scenes[i].narration, t, audio[i].dur));
      t += segs[i].dur;
    }
    return buildSrt(entries);
  };
  await fs.writeFile(path.join(outDir, "recap.ta.srt"), captionsFor(scenes.map((_, i) => i)));

  if (cfg.loudness) {
    update({ step: `Bringing the sound to ${cfg.loudness} LUFS`, progress: 0.93 });
    const r = await normalizeFile(recap, { target: cfg.loudness });
    if (r) update({ log: `Loudness: ${r.before.toFixed(1)} → ${cfg.loudness} LUFS.` });
  }
  const outputs = [{ name: "recap.mp4", captions: "recap.ta.srt", duration: await duration(recap), label: "Full recap" }];

  // 4. Shorts parts.
  if (cfg.shortsSplitSeconds > 0) {
    const groups = groupParts(segs.map((s) => s.dur), cfg.shortsSplitSeconds);
    for (let p = 0; p < groups.length; p++) {
      update({ step: `Shorts part ${p + 1}/${groups.length}`, progress: 0.94 + 0.05 * (p / groups.length) });
      const name = `part_${p + 1}.mp4`;
      await concatCopy(groups[p].map((i) => segs[i].file), path.join(outDir, name), path.join(work, `part_${p}.txt`));
      if (cfg.loudness) await normalizeFile(path.join(outDir, name), { target: cfg.loudness });
      await fs.writeFile(path.join(outDir, `part_${p + 1}.ta.srt`), captionsFor(groups[p]));
      outputs.push({
        name,
        captions: `part_${p + 1}.ta.srt`,
        duration: await duration(path.join(outDir, name)),
        label: `Part ${p + 1} of ${groups.length}`,
      });
    }
  }

  // 5. Upload metadata.
  const yt = script.youtube || {};
  const meta = [
    `TITLE:\n${yt.title || script.movie_title}`,
    `\nDESCRIPTION:\n${yt.description || ""}`,
    `\nHASHTAGS:\n${(yt.hashtags || []).map((h) => (h.startsWith("#") ? h : `#${h}`)).join(" ")}`,
    `\nSHORTS PART TITLES:\n${outputs
      .slice(1)
      .map((o, i) => `${yt.title || script.movie_title} | Part ${i + 1} #shorts`)
      .join("\n")}`,
  ].join("\n");
  await fs.writeFile(path.join(outDir, "youtube.txt"), meta);
  await fs.writeFile(path.join(outDir, "script.json"), JSON.stringify(script, null, 2));

  if (!process.env.KEEP_WORK) await fs.rm(work, { recursive: true, force: true });
  const result = { outputs, youtube: "youtube.txt", voiceRate: Math.round(rate) };
  // Everything needed to reopen and re-render this video later.
  await fs.writeFile(path.join(outDir, "run.json"), JSON.stringify({ moviePath, config, result }, null, 2));
  return result;
}
