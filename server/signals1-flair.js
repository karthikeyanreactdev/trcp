// Flair for Signals v1: a clip's hardest-hitting words in big type as they are said (a "punch
// line"), the captions quiet under it, a slow push-in on every clip, and synthesised sound effects
// (scripts/sfx.py). Everything here is drawn from the clip's own words and times: nothing invented.
import { assTime, assText, assColor } from "./signals1-graphics.js";

const norm = (w) => String(w || "").toLowerCase().replace(/[^\p{L}\p{N}%$]/gu, "");
const STOP = new Set("a an the and or but so of to in on at for with by from as is are was were be been it its this that these those we you they i he she our your their my me us them there here what which who will would can could should do does did have has had not no just very really also then than into about over more most some any all".split(" "));
const isNumber = (w) => /\d/.test(w);
const endsSentence = (w) => /[.!?]["')\]]?$/.test(w);

// The punch line by rule (when no AI pick): the words from a number on (up to 4), else the
// longest word that carries meaning with a word on each side. Returns [first, last] word index.
export function rulePunch(words) {
  if (!words.length) return null;
  const n = words.length;
  const stop = (i) => STOP.has(norm(words[i].text)) && !/^(not|never|no)$/.test(norm(words[i].text));
  const ends = (i) => endsSentence(words[i].text);
  // grow [a, b] to up to `max` words inside one sentence, leftwards first, never ending on a filler
  const grow = (a, b, max) => {
    while (b - a + 1 < max) {
      if (a > 0 && !ends(a - 1) && !stop(a - 1)) a--;
      else if (b < n - 1 && !ends(b) && !stop(b + 1)) b++;
      else break;
    }
    while (b > a && stop(b) && !isNumber(words[b].text)) b--;
    while (a < b && stop(a) && !isNumber(words[a].text)) a++;
    return [a, b];
  };
  const k = words.findIndex((w) => isNumber(w.text) && norm(w.text).length >= 2);
  if (k >= 0) {
    // the number and what it counts ("99 percent of", "$1,900 a year"), else what comes before it
    let b = k;
    while (b < n - 1 && b - k < 2 && !ends(b) && !stop(b + 1)) b++;
    return b > k ? [k, b] : grow(k, b, 3);
  }
  let best = -1;
  for (let i = 0; i < n; i++) {
    const w = norm(words[i].text);
    if (stop(i) || w.length < 4) continue;
    if (best < 0 || w.length > norm(words[best].text).length) best = i;
  }
  if (best < 0) return null;
  return grow(best, best, 3);
}

// Where an AI-picked phrase is said in the clip's words (loose: case and punctuation ignored).
export function findPunch(words, phrase) {
  const want = String(phrase || "").split(/\s+/).map(norm).filter(Boolean);
  if (want.length < 1 || want.length > 7) return null;
  const have = words.map((w) => norm(w.text));
  for (let i = 0; i + want.length <= have.length; i++) if (want.every((x, j) => have[i + j] === x)) return [i, i + want.length - 1];
  return null;
}

// The word to colour: a number first, else the longest word.
export function keyWord(words) {
  const k = words.findIndex((w) => isNumber(w.text));
  if (k >= 0) return k;
  let best = 0;
  words.forEach((w, i) => norm(w.text).length > norm(words[best].text).length && (best = i));
  return best;
}

// The ASS file for the punch lines: each line's words appear one by one as they are said and stay
// until `hold` s after the last one. 9:16: centred low over a soft dark glow; 16:9: on the left over
// a dark wash. windows: [{words: [{text, start, end}] (Short time), until}]
export function punchAss({ W, H, windows, flashes = [], accent = "#E9A80C", hold = 1.0 }) {
  const u = Math.min(W, H) / 1080;
  const px = (v) => Math.round(v * u);
  const tall = H > W;
  const size = tall ? px(118) : px(104);
  const col = (h, a) => assColor(h, a);
  const ev = [];
  const add = (layer, a, b, style, text) => b - a > 0.02 && ev.push(`Dialogue: ${layer},${assTime(a)},${assTime(b)},${style},,0,0,0,,${text}`);
  const shown = [];
  for (const win of windows) {
    const ws = win.words;
    if (!ws.length) continue;
    const a = ws[0].start;
    const b = Math.min(win.until ?? Infinity, ws[ws.length - 1].end + hold);
    if (b - a < 0.6) continue;
    shown.push({ a, b });
    const k = keyWord(ws);
    const line = (upTo) =>
      ws
        .map((w, j) => {
          const t = assText(w.text.replace(/[,;:]+$/, "").toUpperCase());
          const c = j === k ? `\\1c${col(accent)}` : "\\1c&HFFFFFF&";
          return `{${c}${j > upTo ? "\\alpha&HFF&" : "\\alpha&H00&"}}${t}`;
        })
        .join(" ");
    const x = tall ? W / 2 : px(90);
    const y = tall ? Math.round(H * 0.6) : Math.round(H * 0.52);
    const an = tall ? 5 : 4;
    const wrap = tall ? `\\q0` : `\\q0`;
    // the dark behind it
    if (tall) add(5, a, b, "PunchBg", `{\\an5\\pos(${W / 2},${y})\\fad(150,200)\\blur${px(60)}\\1c&H000000&\\1a&H70&\\bord0\\p1}m ${-W * 0.48} ${-size * 1.6} l ${W * 0.48} ${-size * 1.6} l ${W * 0.48} ${size * 1.6} l ${-W * 0.48} ${size * 1.6}{\\p0}`);
    else add(5, a, b, "PunchBg", `{\\an7\\pos(0,0)\\fad(150,200)\\bord0\\blur${px(40)}\\1c&H000000&\\p1}m ${-px(200)} ${-px(200)} l ${Math.round(W * 0.6)} ${-px(200)} l ${Math.round(W * 0.6)} ${H + px(200)} l ${-px(200)} ${H + px(200)}{\\p0}`);
    if (!tall) add(6, a, b, "PunchMark", `{\\an4\\pos(${px(40)},${y - Math.round(size * 0.9)})\\fad(150,200)\\1c${col(accent)}}“`);
    // one event per word said: the words so far visible, the rest held in place but clear
    for (let j = 0; j < ws.length; j++) {
      const s = j === 0 ? a : ws[j].start;
      const e = j + 1 < ws.length ? ws[j + 1].start : b;
      const pop = j === 0 ? "\\fscx90\\fscy90\\t(0,120,\\fscx100\\fscy100)\\fad(120,0)" : "";
      const out = j === ws.length - 1 ? "\\fad(0,200)" : "";
      add(7, s, e, "Punch", `{\\an${an}\\pos(${x},${y})${wrap}${pop}${out}}${line(j)}`);
    }
  }
  // the cold open: a white flash in, the key word huge across the middle
  for (const f of flashes) {
    shown.push({ a: f.t0, b: f.t1 });
    add(8, f.t0, Math.min(f.t1, f.t0 + 0.2), "PunchBg", `{\\an7\\pos(0,0)\\bord0\\1c&HFFFFFF&\\1a&H00&\\fad(0,180)\\p1}m 0 0 l ${W} 0 l ${W} ${H} l 0 ${H}{\\p0}`);
    const big = Math.round(Math.min(W / Math.max(3, f.word.length * 0.55), H * 0.3));
    add(9, f.t0 + 0.05, f.t1, "Punch", `{\\an5\\pos(${W / 2},${Math.round(H * 0.5)})\\fs${big}\\1c${col(accent)}\\bord${px(4)}\\3c&H000000&\\fscx120\\fscy120\\t(0,250,\\fscx100\\fscy100)}${assText(f.word)}`);
  }
  const marginH = tall ? px(70) : px(90);
  const head = `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Punch,Avenir Next Condensed,${size},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,${px(1)},0,1,0,${px(3)},5,${marginH},${tall ? marginH : Math.round(W * 0.4)},0,1
Style: PunchBg,Arial,10,&H70000000,&H70000000,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
Style: PunchMark,Georgia,${px(200)},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,0,0,4,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  return { ass: head + ev.join("\n") + "\n", shown };
}

// The captions are left out while a punch line is on screen (a caption that started before it
// ends when it comes).
export function quietCaptions(ass, shown) {
  if (!shown.length) return ass;
  const t = (s) => {
    const [h, m, x] = s.split(":");
    return +h * 3600 + +m * 60 + +x;
  };
  return ass
    .split("\n")
    .flatMap((line) => {
      const m = /^Dialogue: (\d+),([^,]+),([^,]+),(Cap|CapBox|CapLine),(.*)$/.exec(line);
      if (!m) return [line];
      const a = t(m[2]);
      const b = t(m[3]);
      const hit = shown.find((w) => a < w.b && b > w.a);
      if (!hit) return [line];
      if (a < hit.a - 0.15) return [`Dialogue: ${m[1]},${m[2]},${assTime(hit.a)},${m[4]},${m[5]}`];
      return [];
    })
    .join("\n");
}

// The push-in: the picture grows from 1.0 by `rate` per second (at most `max`), from `from`
// seconds into the clip (a piece after a pause carries on where the clip was).
export function pushInFilter(W, H, { rate = 0.0045, max = 1.05, from = 0 } = {}) {
  const z = `min(${max},1+${rate}*(t+${from.toFixed(3)}))`;
  return `scale=w='trunc(${W}*${z}/2)*2':h='trunc(${H}*${z}/2)*2':eval=frame:flags=bicubic,crop=${W}:${H},setsar=1`;
}

// When each sound effect plays (seconds in the Short): a whoosh peaking on every card / opener /
// closer cut, a swish when a punch line comes, a boom at the very start and on the closer.
export function sfxCues(plan, shown, fx) {
  const cues = [];
  const at = (name, t, gainDb) => fx[name] && t - fx[name].peak >= 0 && cues.push({ file: fx[name].file, t: t - fx[name].peak, gainDb });
  plan.forEach((it, k) => {
    if (k === 0) {
      if (it.kind === "opener" || it.kind === "montage") at("boom", 0.02, -6);
      return;
    }
    if (["card", "opener", "closer", "montage", "speakers"].includes(it.kind) || ["card", "opener", "montage", "speakers"].includes(plan[k - 1].kind)) at("whoosh", it.t0, -10);
    if (it.kind === "closer") at("boom", it.t0 + 0.02, -8);
  });
  for (const w of shown) at(plan.some((it) => it.flash && Math.abs(it.t0 - w.a) < 0.01) ? "whoosh" : "swish", w.a, w.b - w.a < 1.2 ? -10 : -14);
  return cues.sort((a, b) => a.t - b.t);
}
