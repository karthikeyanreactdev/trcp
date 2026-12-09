// Render pipeline: Tamil TTS per scene -> movie clips cut to fit -> recap video,
// optional YouTube Shorts parts, Tamil captions (.srt) and upload metadata.
import fs from "node:fs/promises";
import path from "node:path";
import { synthesize } from "./tts.js";
import { concatAudio, concatCopy, duration, probe, run } from "./ffmpeg.js";
import { buildSrt } from "./srt.js";

const TAIL = 0.4; // seconds of breathing room after each scene's narration

const SIZES = {
  "16:9": { 1080: [1920, 1080], 720: [1280, 720] },
  "9:16": { 1080: [1080, 1920], 720: [720, 1280] },
};

// Fold the hook into the first scene and the outro into the last one.
function narrationScenes(script) {
  const scenes = script.scenes.map((s) => ({ ...s, clips: [...s.clips] }));
  if (script.hook) scenes[0].narration = `${script.hook} ${scenes[0].narration}`;
  if (script.outro) scenes[scenes.length - 1].narration += ` ${script.outro}`;
  return scenes.filter((s) => s.narration.trim());
}

// Stretch or shrink the chosen clips so they last exactly `need` seconds.
export function planClips(clips, need, movieDur) {
  let list = clips
    .map((c) => ({ start: Math.max(0, c.start), end: Math.min(c.end, movieDur || c.end) }))
    .filter((c) => c.end - c.start > 0.5)
    .sort((a, b) => a.start - b.start);
  if (!list.length) list = [{ start: 0, end: Math.min(need, movieDur || need) }];

  const total = list.reduce((a, c) => a + (c.end - c.start), 0);
  if (total > need) {
    const k = need / total;
    list = list.map((c) => ({ start: c.start, end: c.start + (c.end - c.start) * k }));
    // Very short pieces look like flicker; drop pieces under 1s when there are several.
    if (list.length > 1) {
      const kept = list.filter((c) => c.end - c.start >= 1);
      if (kept.length) {
        const t2 = kept.reduce((a, c) => a + (c.end - c.start), 0);
        list = kept.map((c) => ({ start: c.start, end: c.start + (c.end - c.start) * (need / t2) }));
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
  return list.map((c) => ({ start: c.start, len: Math.max(0.5, c.end - c.start) }));
}

function fitFilter(inLabel, outLabel, aspect, fit, W, H, tag) {
  if (aspect === "9:16" && fit === "blur") {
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

async function renderSegment({ moviePath, movieInfo, clips, narrationWav, need, outFile, cfg }) {
  const [W, H] = SIZES[cfg.aspect][cfg.resolution];
  const args = ["-y", "-v", "error"];
  clips.forEach((c) => args.push("-ss", c.start.toFixed(3), "-t", c.len.toFixed(3), "-i", moviePath));
  const narrIdx = clips.length;
  args.push("-i", narrationWav);

  const f = [];
  clips.forEach((_, k) => {
    f.push(fitFilter(`${k}:v`, `v${k}`, cfg.aspect, cfg.fit, W, H, k));
    if (movieInfo.hasAudio) f.push(`[${k}:a]aresample=48000,aformat=channel_layouts=stereo[a${k}]`);
  });
  if (movieInfo.hasAudio) {
    f.push(`${clips.map((_, k) => `[v${k}][a${k}]`).join("")}concat=n=${clips.length}:v=1:a=1[vc][ac]`);
    f.push(`[ac]volume=${cfg.bgVolume},apad[bga]`);
  } else {
    f.push(`${clips.map((_, k) => `[v${k}]`).join("")}concat=n=${clips.length}:v=1:a=0[vc]`);
    f.push(`anullsrc=r=48000:cl=stereo[bga]`);
  }
  f.push(`[vc]tpad=stop_mode=clone:stop_duration=30[v]`);
  f.push(`[${narrIdx}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${cfg.narrationGain},apad[nar]`);
  f.push(`[nar][bga]amix=inputs=2:duration=longest:normalize=0[a]`);

  args.push("-filter_complex", f.join(";"), "-map", "[v]", "-map", "[a]", "-t", need.toFixed(3), ...ENCODE, outFile);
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

export async function renderRecap({ moviePath, script, config, outDir, update }) {
  // outDir is workspace/outputs/<run>; realistic-voice audio is cached once per workspace.
  const PARLER_CACHE = path.join(outDir, "..", "..", "parler-cache");
  const cfg = {
    voice: "ta-IN-PallaviNeural",
    aspect: "16:9",
    resolution: 1080,
    fit: "pad",
    bgVolume: 0.12,
    narrationGain: 1.5,
    targetSeconds: 480,
    matchLength: true,
    voiceSpeed: 15,
    shortsSplitSeconds: 0,
    ...config,
  };
  if (cfg.aspect === "9:16" && cfg.fit === "pad") cfg.fit = "blur";
  await fs.mkdir(outDir, { recursive: true });
  const work = path.join(outDir, "work");
  await fs.mkdir(work, { recursive: true });

  const movieInfo = await probe(moviePath);
  const scenes = narrationScenes(script);
  const n = scenes.length;

  // 1. Narration audio (and one speed correction pass to land near the target length).
  async function speakAll(ratePercent, label) {
    const out = [];
    for (let i = 0; i < n; i++) {
      update({ step: `${label}: scene ${i + 1}/${n}`, progress: 0.05 + 0.3 * (i / n) });
      const dir = path.join(work, `tts_${Math.round(ratePercent)}_${i}`);
      const chunks = await synthesize(scenes[i].narration, dir, { voice: cfg.voice, ratePercent, cacheDir: PARLER_CACHE, log: (m) => update({ log: m }) });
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
  let audio = await speakAll(rate, "Tamil voice-over");
  const spoken = audio.reduce((a, x) => a + x.dur + TAIL, 0);
  if (cfg.matchLength && cfg.targetSeconds && spoken > cfg.targetSeconds * 1.08) {
    // Edge rate is relative to normal speed: duration scales by (100 + base) / (100 + rate).
    rate = Math.min(baseRate + 35, (100 + baseRate) * (spoken / cfg.targetSeconds) - 100);
    update({ log: `Narration is ${Math.round(spoken)}s vs target ${cfg.targetSeconds}s; re-voicing at +${Math.round(rate)}% speed.` });
    audio = await speakAll(rate, "Adjusting voice speed");
  } else if (cfg.targetSeconds && spoken < cfg.targetSeconds * 0.92) {
    update({ log: `Narration is ${Math.round(spoken)}s, shorter than the ${cfg.targetSeconds}s target. Kept the voice at your speed; regenerate a longer script for a longer video.` });
  }

  // 2. One video segment per scene.
  const segs = [];
  for (let i = 0; i < n; i++) {
    update({ step: `Cutting clips: scene ${i + 1}/${n}`, progress: 0.35 + 0.55 * (i / n) });
    const need = audio[i].dur + TAIL;
    const clips = planClips(scenes[i].clips, need, movieInfo.duration);
    const seg = path.join(work, `seg_${String(i).padStart(3, "0")}.mp4`);
    await renderSegment({ moviePath, movieInfo, clips, narrationWav: audio[i].wav, need, outFile: seg, cfg });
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

  const outputs = [{ name: "recap.mp4", captions: "recap.ta.srt", duration: await duration(recap), label: "Full recap" }];

  // 4. Shorts parts.
  if (cfg.shortsSplitSeconds > 0) {
    const groups = groupParts(segs.map((s) => s.dur), cfg.shortsSplitSeconds);
    for (let p = 0; p < groups.length; p++) {
      update({ step: `Shorts part ${p + 1}/${groups.length}`, progress: 0.94 + 0.05 * (p / groups.length) });
      const name = `part_${p + 1}.mp4`;
      await concatCopy(groups[p].map((i) => segs[i].file), path.join(outDir, name), path.join(work, `part_${p}.txt`));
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
