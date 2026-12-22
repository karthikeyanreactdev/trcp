// The second clean-up of a Short's clips, after their edges are found by ear and before the
// video is cut. The words come from the event's transcript; Whisper is what checks them.
//
// 1. Sentence edges. The AI reads each clip with the words said just before and after it, and
//    picks the word it should start with and the word it should end with. That way a clip
//    doesn't start with the leftover end of a sentence, stop before its sentence is finished, or
//    run into the next one. A clip whose edges change is found again by ear.
// 2. Words. The AI compares each clip's caption words with what Whisper hears in the same sound.
//    - A wrong word is corrected, but only to a word Whisper heard in that clip.
//    - Junk (fillers, stutters, repeated words, false starts, broken words) is dropped from the
//      captions and cut out of the video, when its place can be heard clearly enough to cut.
//
// The same clips come back for the next shape (9:16, then 16:9), so the answers are kept here
// and the AI is asked once.

const memo = new Map();
const CONTEXT = 45; // words of context each side of a clip
const MIN_PIECE = 1.6; // each piece left between cuts (a shorter one is dropped later, as a scene's leftover)
const MAX_EXTRA = 12; // a clip's start or end moves at most this far (seconds) to finish a sentence

const edgeSchema = {
  type: "object",
  properties: { clips: { type: "array", items: { type: "object", properties: { n: { type: "integer" }, first: { type: "string" }, last: { type: "string" }, note: { type: "string" } }, required: ["n", "first", "last", "note"], additionalProperties: false } } },
  required: ["clips"],
  additionalProperties: false,
};
const wordSchema = {
  type: "object",
  properties: {
    clips: {
      type: "array",
      items: {
        type: "object",
        properties: {
          n: { type: "integer" },
          fixes: { type: "array", items: { type: "object", properties: { i: { type: "integer" }, word: { type: "string" } }, required: ["i", "word"], additionalProperties: false } },
          junk: { type: "array", items: { type: "object", properties: { from: { type: "integer" }, to: { type: "integer" } }, required: ["from", "to"], additionalProperties: false } },
        },
        required: ["n", "fixes", "junk"],
        additionalProperties: false,
      },
    },
  },
  required: ["clips"],
  additionalProperties: false,
};

const one = (sg) => !(sg.parts?.length >= 2);
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const quote = (ws) => {
  const t = ws.join(" ");
  return t.length > 60 ? `${t.slice(0, 57)}…` : t;
};
// what junk may be: only fillers, or a stutter / restart (the dropped words start the same way
// as the words said right after them: "the the", "we were, we are")
const FILLER = new Set(["um", "umm", "uh", "uhh", "er", "erm", "ah", "eh", "hmm", "mm", "like", "so", "you", "know", "i", "mean", "sort", "kind", "of", "basically", "actually", "literally", "right", "okay", "ok", "well", "yeah"]);
function junkOk(ws, f, t, norm) {
  const run = ws.slice(f, t + 1).map((w) => norm(w.text));
  if (run.every((w) => FILLER.has(w))) return true;
  const next = ws.slice(t + 1, t + 1 + run.length).map((w) => norm(w.text));
  if (!next.length) return false;
  if (run[0] === next[0]) return true; // "we were, | we are" / "the | the"
  return run.length <= 2 && run.every((w) => w.length <= 3 && next.some((x) => x.startsWith(w))); // a broken start: "tr- | trust"
}
const NUMS = "zero one two three four five six seven eight nine ten eleven twelve".split(" ");
const numWord = (w) => (/^\d+$/.test(w) && NUMS[+w] ? NUMS[+w] : w);

async function ask(kit, ai, key, prompt, schema) {
  if (memo.has(key)) return memo.get(key);
  const d = kit.parseJson(await kit.askAI(ai, prompt, schema, () => {}));
  memo.set(key, d);
  if (memo.size > 200) memo.delete(memo.keys().next().value);
  return d;
}

// 1. ---- sentence edges --------------------------------------------------------------------
async function planEdges(list, ctx, kit) {
  const { p, words, sound, look, ai, update } = ctx;
  const mid = (w) => (w.start + w.end) / 2;
  const items = list
    .map((c, k) => ({ ...c, k }))
    .filter((c) => c.sg.audio !== "voice" && one(c.sg) && c.sg.sayTimed?.length >= 3)
    .map((c, j) => {
      const st = c.sg.sayTimed;
      const near = (w, t) => words.findIndex((x) => Math.abs(mid(x) - t) < 1.5 && kit.sameWord(kit.norm(x.text), kit.norm(w.text)));
      let i0 = near(st[0], st[0].start + 0.15);
      if (i0 < 0) i0 = words.findIndex((w) => mid(w) >= c.sg.start);
      let i1 = -1;
      for (let k = words.length - 1; k >= 0 && i1 < 0; k--) if (Math.abs(mid(words[k]) - st[st.length - 1].start - 0.15) < 1.5 && kit.sameWord(kit.norm(words[k].text), kit.norm(st[st.length - 1].text))) i1 = k;
      if (i1 < 0) i1 = words.findLastIndex((w) => mid(w) <= c.sg.end);
      const before = i0 > 0 ? words.slice(Math.max(0, i0 - CONTEXT), i0) : [];
      const after = i1 >= 0 ? words.slice(i1 + 1, i1 + 1 + CONTEXT) : [];
      return { ...c, n: j + 1, before, after };
    });
  if (!items.length) return list.map(() => null);
  update({ step: "The AI is checking each clip starts and ends on a whole sentence" });
  const label = (ws, pre) => ws.map((w, i) => `${pre}${i + 1}:${w.text}`).join(" ");
  const text = items
    .map((c) => `Clip ${c.n} (${c.label}), CLIP has ${c.sg.sayTimed.length} words
BEFORE: ${label(c.before, "B") || "(start of the talk)"}
CLIP: ${label(c.sg.sayTimed, "")}
AFTER: ${label(c.after, "A") || "(end of the talk)"}`)
    .join("\n\n");
  const prompt = `Each clip below is a piece of a talk, cut for a short video. BEFORE is what is said just before the clip, CLIP is what the clip says and AFTER is what follows. Every word has a label: B12, 7, A3.
Pick the word each clip should START with and the word it should END with:
- It starts at the beginning of a sentence or thought: not with the leftover end of the sentence before, not mid-sentence. When it starts mid-sentence, start earlier at that sentence's first word (in BEFORE, at most about 25 words back), or start later at the next sentence's first word (inside CLIP), whichever keeps the clip's point.
- It ends on a finished sentence or thought: not cut off mid-sentence (then end later, at that sentence's last word in AFTER, at most about 25 words on) and not running into the start of the next sentence (then end earlier, on the last word of the finished sentence inside CLIP).
- Don't start on a reply to the host or another speaker ("Perfect,", "Great question.", "Thank you.").
- A clip that already starts and ends well keeps first "1" and last its last word number.
Judge by meaning, not by punctuation (the transcript's punctuation can be wrong). Don't rewrite anything.
"note": a few plain words saying what you changed and why, or "" when nothing.

${text}

Reply with ONLY JSON: {"clips": [{"n": 1, "first": "1", "last": "24", "note": ""}]}`;
  let d;
  try {
    d = await ask(kit, ai, `edges|${text}`, prompt, edgeSchema);
  } catch (e) {
    update({ log: `AI sentence check skipped (${e.message}).` });
    return list.map(() => null);
  }
  const out = list.map(() => null);
  let changed = 0;
  for (const c of items) {
    const x = (d.clips || []).find((y) => y.n === c.n);
    if (!x) continue;
    const st = c.sg.sayTimed;
    const n = st.length;
    const lab = (v) => {
      const m = /^([BA]?)(\d+)$/i.exec(String(v || "").trim());
      return m ? { side: m[1].toUpperCase(), i: +m[2] - 1 } : null;
    };
    const fi = lab(x.first);
    const la = lab(x.last);
    if (!fi || !la) continue;
    const big = (w) => /^["'“‘(]?\p{Lu}/u.test(w || "");
    const pause = (a, b) => (sound ? kit.pausesNear(sound, a, b, look) : []);
    // a sentence edge: a full stop, a capital after it, or a pause in the voice there
    const gapBefore = (ws, k) => (k > 0 ? pause(ws[k - 1].start + 0.1, ws[k].start + 0.15).length > 0 : true);
    // the start: back to a sentence's first word (after a full stop, or a capital), or on inside
    // the clip, past a stray word or two or to the next sentence
    let from = 0;
    let earlier = null;
    if (fi.side === "B" && c.before[fi.i]) {
      const k = fi.i;
      const ok = (k === 0 ? c.before.length < CONTEXT : kit.endsSentence(c.before[k - 1].text)) || big(c.before[k].text) || gapBefore(c.before, k);
      if (ok && c.sg.start - c.before[k].start <= MAX_EXTRA) earlier = c.before[k].start;
    } else if (fi.side === "" && fi.i > 0 && fi.i < n - 3 && (fi.i <= 2 || kit.endsSentence(st[fi.i - 1].text))) from = fi.i;
    // the end: on to a sentence's last word, or back inside the clip to the end of a sentence
    let to = n - 1;
    let later = null;
    if (la.side === "A" && c.after[la.i]) {
      const k = la.i;
      const ok = kit.endsSentence(c.after[k].text) || (c.after[k + 1] && big(c.after[k + 1].text) && !/^I\b/.test(c.after[k + 1].text)) || (c.after[k + 1] ? gapBefore(c.after, k + 1) : true);
      if (ok && c.after[k].end - c.sg.end <= MAX_EXTRA) later = c.after[k].end;
    } else if (la.side === "" && la.i >= from + 3 && la.i < n - 1 && (kit.endsSentence(st[la.i].text) || n - 1 - la.i <= 2)) to = la.i;
    if (!from && to === n - 1 && earlier === null && later === null) {
      if (x.note) update({ log: `⚠ ${cap(c.label)}: ${x.note} (couldn't fix it safely; left as it is).` });
      continue;
    }
    let sg;
    if (earlier !== null || later !== null) {
      // words of the sentence outside the clip: the edge moves into the pause there; the edge
      // that isn't moving stays where it was found by ear; the words are timed by ear again
      let s = from ? st[from].start - 0.05 : c.sg.start;
      let e = to < n - 1 ? st[to + 1].start - 0.04 : c.sg.end;
      const texts = st.slice(from, to + 1).map((w) => w.text);
      // the new edge where Whisper hears that word (the transcript's times are only rough)
      if (earlier !== null) {
        const k = c.before.findIndex((w) => w.start === earlier);
        const h = (await kit.heardTimed(ctx.video, Math.max(0, earlier - 3), c.sg.start + 0.5)) || [];
        const want = c.before.slice(k, k + 3).map((w) => kit.norm(w.text));
        const j = h.findIndex((x, i) => x.t < c.sg.start && want.every((y, q) => !h[i + q] || kit.sameWord(y, h[i + q].n)));
        if (j < 0) {
          update({ log: `⚠ ${cap(c.label)}: couldn't hear where its sentence starts; left as it is.` });
          continue;
        }
        const g = j > 0 ? pause(h[j - 1].t + 0.1, h[j].t).pop() : null;
        s = Math.max(0, g ? Math.max(g[0], g[1] - 0.1) : h[j].t - 0.12);
        texts.unshift(...c.before.slice(k).map((w) => w.text));
      }
      if (later !== null) {
        const k = c.after.findIndex((w) => w.end === later);
        const h = (await kit.heardTimed(ctx.video, Math.max(0, c.sg.end - 0.5), later + 3)) || [];
        const want = c.after.slice(Math.max(0, k - 2), k + 1).map((w) => kit.norm(w.text));
        let j = -1;
        for (let i = h.length - 1; i >= want.length - 1 && j < 0; i--) if (h[i].t > c.sg.end - 0.3 && want.every((y, q) => kit.sameWord(y, h[i - want.length + 1 + q].n))) j = i;
        if (j < 0) {
          update({ log: `⚠ ${cap(c.label)}: couldn't hear where its sentence ends; left as it is.` });
          continue;
        }
        const nx = h[j + 1];
        const g = nx ? pause(h[j].t + 0.1, nx.t).shift() : pause(h[j].t + 0.1, h[j].t + 1.2).shift();
        e = Math.min(p.duration || Infinity, g ? Math.min(g[1], g[0] + 0.12) : nx ? nx.t - 0.1 : h[j].t + 0.6);
        texts.push(...c.after.slice(0, k + 1).map((w) => w.text));
      }
      if (e - s < 3 || e - s > c.sg.end - c.sg.start + 15) continue;
      const timed = await kit.timeByEar(ctx.video, texts, s, e, { pre: true, post: true });
      if (!timed?.length) continue;
      if (!big(timed[0].text)) timed[0] = { ...timed[0], text: timed[0].text.charAt(0).toUpperCase() + timed[0].text.slice(1) };
      sg = { ...c.sg, start: s, end: e, sayTimed: timed, captionText: "" };
    } else {
      // inside the clip: its words are already where Whisper heard them
      let s = c.sg.start;
      let e = c.sg.end;
      if (from) {
        const g = pause(st[from - 1].start + 0.1, st[from].start).pop();
        s = g ? Math.max(g[0], g[1] - 0.1) : st[from].start - 0.05;
      }
      if (to < n - 1) {
        const g = pause(st[to].start + 0.1, st[to + 1].start)[0];
        e = g ? Math.min(g[1], g[0] + 0.12) : st[to + 1].start - 0.04;
      }
      const kept = st.slice(from, to + 1).map((w, i) => (i === 0 && !big(w.text) ? { ...w, text: w.text.charAt(0).toUpperCase() + w.text.slice(1) } : w));
      sg = { ...c.sg, start: s, end: e, sayTimed: kept, captionText: "" };
    }
    const ds = Math.abs(sg.start - c.sg.start);
    const de = Math.abs(sg.end - c.sg.end);
    if (ds < 0.3 && de < 0.3) continue;
    const what = [ds >= 0.3 ? `starts at “${quote(sg.sayTimed.slice(0, 4).map((w) => w.text))}”` : "", de >= 0.3 ? `ends at “…${quote(sg.sayTimed.slice(-4).map((w) => w.text))}”` : ""].filter(Boolean).join(" and ");
    out[c.k] = { sg, note: x.note || "", what, moved: { start: Math.round((c.sg.start - sg.start) * 10) / 10, end: Math.round((sg.end - c.sg.end) * 10) / 10 } };
    changed += 1;
  }
  update({ log: changed ? `Whole sentences: the start or end of ${changed} of ${items.length} clip(s) to fix.` : `Whole sentences: all ${items.length} clips start and end on a whole sentence.` });
  return out;
}

// 2. ---- words: corrected by Whisper, junk out ---------------------------------------------
const heardOf = async (sg, ctx, kit) => {
  const spans = one(sg) ? [{ start: sg.start, end: sg.end }] : sg.parts;
  const heard = [];
  for (const x of spans) heard.push(...((await kit.heardTimed(ctx.video, x.start, x.end)) || []));
  return heard;
};

// what the AI proposes for each clip: { fixes: [{ i, word, old }], ranges: [[f, t]] } (word
// numbers from 0), checked: fixes only to a word Whisper heard there, junk only fillers / restarts
async function planWords(list, ctx, kit) {
  const { ai, update } = ctx;
  const items = [];
  for (const [k, c] of list.entries()) {
    const sg = c.sg;
    if (sg.audio === "voice" || !(sg.sayTimed?.length >= 4)) continue;
    const heard = await heardOf(sg, ctx, kit);
    if (heard.length < 3) continue;
    items.push({ ...c, k, heard, n: items.length + 1 });
  }
  const out = list.map(() => null);
  if (!items.length) return out;
  update({ step: "The AI is checking the words against what Whisper heard" });
  const text = items.map((c) => `Clip ${c.n} (${c.label})
CAPTION: ${c.sg.sayTimed.map((w, i) => `${i + 1}:${w.text}`).join(" ")}
WHISPER: ${c.heard.map((h) => h.w).join(" ")}`).join("\n\n");
  const prompt = `Each clip below has two versions of the same speech:
- CAPTION: the words we will show (from the event's transcript), each with its number.
- WHISPER: what a speech recogniser heard in the same sound.
Do these two things, and nothing else:
1. "fixes": where a CAPTION word is wrong and WHISPER clearly has the right one (a misheard word, a name, a term, a number), give its number and the right word, spelled as in WHISPER. One word for one word. Never for style, grammar or punctuation, and never when unsure.
2. "junk": the word numbers (from, to) to drop because they aren't part of what the speaker means: fillers (um, uh, er, ah, hmm), stutters and repeated words ("the the", "we we"), a false start the speaker abandons and restarts ("we were, we are building": drop "we were,"), broken or garbled words. "you know", "I mean", "like", "sort of" only when they are pure filler. Keep every word that carries meaning: what is left must read as the same sentences, naturally. Never drop a whole sentence. Most clips have little or no junk; [] is a fine answer.

${text}

Reply with ONLY JSON: {"clips": [{"n": 1, "fixes": [{"i": 4, "word": "tokenised"}], "junk": [{"from": 7, "to": 8}]}]}`;
  let d;
  try {
    d = await ask(kit, ai, `words|${text}`, prompt, wordSchema);
  } catch (e) {
    update({ log: `Word check skipped (${e.message}).` });
    return out;
  }
  for (const c of items) {
    const x = (d.clips || []).find((y) => y.n === c.n);
    if (!x) continue;
    const st = c.sg.sayTimed;
    const n = st.length;
    const fixes = [];
    for (const f of x.fixes || []) {
      const i = f.i - 1;
      const right = String(f.word || "").trim().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
      if (!st[i] || !right || /\s/.test(right) || right.length > 30 || fixes.some((y) => y.i === i)) continue;
      const nr = kit.norm(right);
      // Whisper heard that word there (within a moment of where the caption word is said)
      const there = c.heard.filter((h) => Math.abs(h.t - 0.05 - st[i].start) < 0.7).map((h) => numWord(h.n));
      if (!nr || nr === kit.norm(st[i].text) || !there.includes(numWord(nr))) continue;
      const old = st[i].text;
      const lead = /^[^\p{L}\p{N}]*/u.exec(old)[0];
      const tail = /[^\p{L}\p{N}]*$/u.exec(old)[0];
      const core = old.slice(lead.length, old.length - tail.length);
      const word = /^\p{Lu}/u.test(core) ? right.charAt(0).toUpperCase() + right.slice(1) : right;
      fixes.push({ i, old, word: `${lead}${word}${tail}` });
    }
    // the junk: whole ranges, merged; never most of the clip
    const drop = new Array(n).fill(false);
    for (const j of x.junk || []) {
      const a = Math.max(1, j.from);
      const b = Math.min(n, j.to);
      if (!(b >= a) || b - a + 1 > 8 || !junkOk(st, a - 1, b - 1, kit.norm)) continue;
      for (let i = a - 1; i < b; i++) drop[i] = true;
    }
    if (drop.filter(Boolean).length > n * 0.35 || n - drop.filter(Boolean).length < 4) drop.fill(false);
    const ranges = [];
    for (let i = 0; i < n; i++) if (drop[i]) (ranges.length && ranges[ranges.length - 1][1] === i - 1 ? (ranges[ranges.length - 1][1] = i) : ranges.push([i, i]));
    if (fixes.length || ranges.length) out[c.k] = { fixes: fixes.filter((f) => !drop[f.i]), ranges, heard: c.heard.map((h) => h.w).join(" ") };
  }
  return out;
}

// the chosen fixes and junk, applied to a clip: its captions, and the video cut around the junk
// where it can be cut cleanly. { sg, cut: [true/false per range], secs }
function applyWords(sg0, heard, fixes, ranges, ctx, kit) {
  const { sound, look } = ctx;
  const st = sg0.sayTimed.map((w) => ({ ...w }));
  const n = st.length;
  for (const f of fixes) if (st[f.i]) st[f.i] = { ...st[f.i], text: f.word };
  const drop = new Array(n).fill(false);
  for (const [f, t] of ranges) for (let i = f; i <= t; i++) drop[i] = true;
  // where each range can be cut: from a word Whisper placed (its start is where it is said) or
  // from a pause, to the start of the next word kept (placed by Whisper)
  const placed = (i) => st[i] && heard.some((h) => Math.abs(h.t - 0.05 - st[i].start) < 0.03 && kit.sameWord(kit.norm(sg0.sayTimed[i].text), h.n));
  const cutFrom = (f) => {
    if (placed(f)) return st[f].start - 0.04;
    if (f === 0 || !sound) return null;
    const g = kit.pausesNear(sound, st[f - 1].start + 0.12, st[f].start + 0.4, look)[0];
    return g ? g[0] + 0.02 : null;
  };
  let start = sg0.start;
  let end = sg0.end;
  const cuts = [];
  const cut = ranges.map(() => false);
  if (one(sg0))
    for (const [r, [f, t]] of ranges.entries()) {
      if (f === 0) {
        if (t + 1 < n && placed(t + 1)) (start = Math.max(start, st[t + 1].start - 0.08)), (cut[r] = true);
        continue;
      }
      if (t === n - 1) {
        const a = cutFrom(f);
        if (a !== null && a > start + 1) (end = Math.min(end, a)), (cut[r] = true);
        continue;
      }
      const a = cutFrom(f);
      const b = placed(t + 1) ? st[t + 1].start - 0.06 : null;
      const prev = cuts.length ? cuts[cuts.length - 1][1] : start;
      if (a === null || b === null || b - a < 0.1 || a - prev < MIN_PIECE) continue;
      cuts.push([a, b, r]);
      cut[r] = true;
    }
  const parts = [];
  let from = start;
  for (const [a, b] of cuts) {
    parts.push({ start: from, end: a });
    from = b;
  }
  parts.push({ start: from, end });
  if (parts.length >= 2 && parts[parts.length - 1].end - parts[parts.length - 1].start < MIN_PIECE) {
    // the last piece too short to keep on its own: the last cut is left in
    const last = parts.pop();
    parts[parts.length - 1].end = last.end;
    cut[cuts[cuts.length - 1][2]] = false;
  }
  for (const [f, t] of ranges) {
    const nx = st[t + 1];
    if (nx && /^\p{Lu}/u.test(st[f].text) && /^\p{Ll}/u.test(nx.text) && (f === 0 || kit.endsSentence(st[f - 1].text))) st[t + 1] = { ...nx, text: nx.text.charAt(0).toUpperCase() + nx.text.slice(1) };
  }
  const kept = st.filter((_, i) => !drop[i]);
  if (kept[0] && /^\p{Ll}/u.test(kept[0].text) && !/\p{Lu}/u.test(kept[0].text)) kept[0] = { ...kept[0], text: kept[0].text.charAt(0).toUpperCase() + kept[0].text.slice(1) };
  let sg = { ...sg0, sayTimed: kept, captionText: "" };
  if (one(sg0)) sg = { ...sg, start: parts[0].start, end: parts[parts.length - 1].end, parts: parts.length >= 2 ? parts : [] };
  const secs = one(sg0) ? Math.max(0, sg0.end - sg0.start - parts.reduce((x, y) => x + y.end - y.start, 0)) : 0;
  return { sg, cut, secs };
}

// the words of one version of a clip against another's (the same word at about the same time)
function wordDiff(a, b, kit) {
  const same = (x, y) => kit.sameWord(kit.norm(x.text), kit.norm(y.text)) && Math.abs(x.start - y.start) < 1.2;
  const n = a.length;
  const m = b.length;
  const L = Array.from({ length: n + 1 }, () => new Int16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = same(a[i], b[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && same(a[i], b[j])) ops.push({ op: "same", a: i++, b: j++ });
    else if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) ops.push({ op: "add", b: j++ });
    else ops.push({ op: "del", a: i++ });
  }
  return ops;
}

// ---- the review: the user approves each change before the video is cut -----------------
const waiting = new Map(); // project id → the answer to its review
const answered = new Map(); // the same review again (the next shape): the same answer
export function answerReview(id, accept) {
  const w = waiting.get(String(id));
  if (!w) return false;
  w(Array.isArray(accept) ? accept.map(String) : []);
  return true;
}
async function askReview(ctx, review) {
  const key = JSON.stringify(review.clips.map((c) => [c.label, c.words, c.changes.map((x) => x.id)]));
  if (answered.has(key)) {
    ctx.update({ log: "Using the clean-up you approved for the first shape." });
    return answered.get(key);
  }
  const id = String(ctx.p.id);
  let answer = null;
  waiting.set(id, (a) => (answer = a));
  ctx.update({ step: "Waiting for you to review the clean-up", review });
  try {
    // checks for an answer, and lets Stop end the job while it waits
    while (answer === null) {
      await new Promise((r) => setTimeout(r, 700));
      ctx.update({});
    }
  } finally {
    waiting.delete(id);
    ctx.update({ review: null });
  }
  answered.set(key, answer);
  if (answered.size > 50) answered.delete(answered.keys().next().value);
  return answer;
}

// lines and scenes, cleaned: { lines, scenes }
export async function cleanClips(ctx, kit) {
  const { update } = ctx;
  const list = [...ctx.lines.map((sg, k) => ({ sg, label: `line ${k + 1}` })), ...ctx.scenes.map((sg, k) => ({ sg, label: `scene ${k + 1}` }))];
  const edges = ctx.words?.length ? await planEdges(list, ctx, kit) : list.map(() => null);
  const work = list.map((c, k) => ({ ...c, sg: edges[k]?.sg || c.sg }));
  const plans = await planWords(work, ctx, kit);
  // what each change is, for the review (and its own id, to approve it by)
  const clips = [];
  for (const [k, c] of list.entries()) {
    const e = edges[k];
    const w = plans[k];
    if (!e && !w) continue;
    const ws = work[k].sg.sayTimed;
    const try1 = w ? applyWords(work[k].sg, await heardOf(work[k].sg, ctx, kit), w.fixes, w.ranges, ctx, kit) : null;
    const changes = [
      ...(e ? [{ id: `${k}:edge`, kind: "edge", what: e.what, note: e.note, moved: e.moved }] : []),
      ...(w?.fixes || []).map((f) => ({ id: `${k}:fix:${f.i}`, kind: "fix", at: f.i, from: f.old, to: f.word })),
      ...(w?.ranges || []).map(([f, t], r) => ({ id: `${k}:junk:${f}`, kind: "junk", from: f, to: t, words: ws.slice(f, t + 1).map((x) => x.text).join(" "), video: !!try1?.cut[r] })),
    ];
    clips.push({
      k,
      label: cap(c.label),
      speaker: c.sg.speaker || "",
      // the words as they are now and as proposed (with the edge change), and how they line up
      was: c.sg.sayTimed.map((x) => x.text),
      words: ws.map((x) => x.text),
      ops: e ? wordDiff(c.sg.sayTimed, ws, kit) : ws.map((_, i) => ({ op: "same", a: i, b: i })),
      heard: w?.heard || "",
      changes,
    });
  }
  if (!clips.length) {
    update({ log: "Clean-up: nothing to change." });
    return { lines: ctx.lines, scenes: ctx.scenes };
  }
  const all = clips.flatMap((c) => c.changes.map((x) => x.id));
  const ok = new Set(ctx.review ? await askReview(ctx, { clips: clips.map(({ k, ...c }) => c), total: all.length }) : all);
  // the approved changes, applied: a word change counts only where its word is in the version kept
  const out = list.map((c) => c.sg);
  let edgeN = 0;
  let fixN = 0;
  let junkN = 0;
  let secs = 0;
  let notCut = 0;
  for (const c of clips) {
    const k = c.k;
    const useEdge = edges[k] && ok.has(`${k}:edge`);
    const base = useEdge ? edges[k].sg : list[k].sg;
    if (useEdge) edgeN += 1;
    const w = plans[k];
    if (!w) {
      out[k] = base;
      continue;
    }
    const wsWork = work[k].sg.sayTimed;
    // a word of the proposed version, found in the version kept (the same word, at the same time)
    const at = (i) => (base === work[k].sg ? i : base.sayTimed.findIndex((x) => Math.abs(x.start - wsWork[i].start) < 0.35 && kit.sameWord(kit.norm(x.text), kit.norm(wsWork[i].text))));
    const fixes = w.fixes.filter((f) => ok.has(`${k}:fix:${f.i}`)).map((f) => ({ ...f, i: at(f.i) })).filter((f) => f.i >= 0);
    const ranges = w.ranges.filter(([f]) => ok.has(`${k}:junk:${f}`)).map(([f, t]) => [at(f), at(t)]).filter(([f, t]) => f >= 0 && t >= f);
    if (!fixes.length && !ranges.length) {
      out[k] = base;
      continue;
    }
    const r = applyWords(base, await heardOf(base, ctx, kit), fixes, ranges, ctx, kit);
    out[k] = r.sg;
    fixN += fixes.length;
    junkN += ranges.length;
    secs += r.secs;
    notCut += r.cut.filter((x) => !x).length;
    const said = [fixes.length ? `fixed ${fixes.map((f) => `“${f.old}” → “${f.word}”`).join(", ")}` : "", ranges.length ? `cut ${ranges.map(([f, t]) => `“${quote(base.sayTimed.slice(f, t + 1).map((x) => x.text))}”`).join(", ")}` : ""].filter(Boolean).join("; ");
    update({ log: `${c.label}: ${said}.` });
  }
  for (const c of clips) if (edges[c.k] && ok.has(`${c.k}:edge`)) update({ log: `${c.label} now ${edges[c.k].what}${edges[c.k].note ? ` (${edges[c.k].note})` : ""}.` });
  const asked = all.length;
  update({ log: `Clean-up: ${ok.size} of ${asked} change(s) ${ctx.review ? "approved" : "made"}: ${edgeN} sentence edge(s), ${fixN} word(s) corrected to what Whisper heard, ${junkN} bit(s) of junk dropped${secs >= 0.1 ? ` (${secs.toFixed(1)} s cut)` : ""}${notCut ? `; ${notCut} couldn't be cut cleanly, so only left out of the captions` : ""}.` });
  return { lines: out.slice(0, ctx.lines.length), scenes: out.slice(ctx.lines.length) };
}
