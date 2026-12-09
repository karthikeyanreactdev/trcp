// Rewrite one scene (or write a new one) with the chosen AI, using the scenes around it
// and the subtitles at that point in the movie as context.
import { langName, systemPrompt, streamFinal, textOf } from "./script.js";
import { compactSrt, parseSrt, secondsToTs, tsToSeconds } from "./srt.js";
import { runOllama } from "./ollama.js";
import { runCli } from "./cli.js";

const WORDS_PER_SECOND = 1.6;

const sceneSchema = {
  type: "object",
  additionalProperties: false,
  required: ["heading", "narration", "clips"],
  properties: {
    heading: { type: "string" },
    narration: { type: "string" },
    clips: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["start", "end"],
        properties: { start: { type: "string" }, end: { type: "string" }, speaker: { type: "string" } },
      },
    },
  },
};

const words = (t) => String(t || "").split(/\s+/).filter(Boolean).length;
const clipText = (clips) => (clips || []).map((c) => `${secondsToTs(c.start)}-${secondsToTs(c.end)}`).join(", ") || "(none)";

// The part of the movie this scene covers: its own clips, or the gap between its neighbours.
function sceneWindow(script, index, movieDuration) {
  const s = script.scenes[index];
  const prev = script.scenes[index - 1];
  const next = script.scenes[index + 1];
  if (s?.clips?.length) {
    return [Math.min(...s.clips.map((c) => c.start)), Math.max(...s.clips.map((c) => c.end))];
  }
  const from = prev?.clips?.length ? Math.max(...prev.clips.map((c) => c.end)) : 0;
  const to = next?.clips?.length ? Math.min(...next.clips.map((c) => c.start)) : movieDuration || from + 600;
  return [from, Math.max(to, from + 60)];
}

function buildPrompt({ script, index, instruction, srtText, movieDuration, isNew, langStyle, style }) {
  const SYSTEM = systemPrompt(langStyle, style);
  const s = script.scenes[index];
  const prev = script.scenes[index - 1];
  const next = script.scenes[index + 1];
  const [from, to] = sceneWindow(script, index, movieDuration);
  const cues = srtText ? parseSrt(srtText).filter((c) => c.end >= from - 45 && c.start <= to + 45).slice(0, 120) : [];
  const targetWords = Math.max(25, words(s?.narration) || 60);

  const task = isNew
    ? `Write ONE NEW scene to go between the previous and next scene below.
What the user wants in this scene: ${instruction || "the part of the story that happens between those two scenes"}.
Length: about 50-90 ${langName(langStyle)} words.`
    : `Rewrite ONE scene of the script.
User's instruction: ${instruction || "Make it sound more natural and engaging in spoken ${langName(langStyle)}. Keep the same events and about the same length."}
Keep about ${targetWords} words unless the instruction asks for shorter or longer.`;

  return `${SYSTEM}

Movie: ${script.movie_title || "(unknown)"}

${task}

PREVIOUS SCENE (for continuity, do not repeat it):
${prev ? `${prev.heading}: ${prev.narration}` : "(this is the first scene)"}

${isNew ? "" : `CURRENT SCENE:
Heading: ${s.heading}
Narration: ${s.narration || "(empty)"}
Clips: ${clipText(s.clips)}
`}
NEXT SCENE (for continuity, do not repeat it):
${next ? `${next.heading}: ${next.narration}` : "(this is the last scene)"}

${cues.length ? `SUBTITLES AROUND THIS PART OF THE MOVIE ([HH:MM:SS] text):
${compactSrt(cues)}` : "No subtitles available for this part; rely on the scenes above."}

Clips: 2-5 movie time ranges (HH:MM:SS), each 3-12 seconds, that show what the narration describes${cues.length ? ", taken from the subtitle times above" : ""}${movieDuration ? `, all before ${secondsToTs(movieDuration)}` : ""}.
Heading: a short English label.

Reply with ONLY one JSON object, no other text:
{"heading": "...", "narration": "${langName(langStyle)} narration", "clips": [{"start": "HH:MM:SS", "end": "HH:MM:SS"}]}`;
}

function parseReply(text, whole = false) {
  let body = String(text || "").trim();
  const fence = body.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) body = fence[1];
  const a = body.indexOf("{");
  const b = body.lastIndexOf("}");
  if (a === -1 || b <= a) throw new Error("The AI's reply had no scene in it. Try again.");
  const data = JSON.parse(body.slice(a, b + 1).replace(/,\s*([}\]])/g, "$1"));
  if (!whole && !data.narration?.trim()) throw new Error("The AI returned an empty narration. Try again.");
  return data;
}

export async function rewriteScene(opts, log = () => {}) {
  const { engine, ollamaModel, script, index, movieDuration, isNew } = opts;
  const prompt = buildPrompt(opts);
  let out;
  if (engine === "ollama" || engine === "chat") {
    if (!ollamaModel) throw new Error("Pick a local model in the AI settings.");
    out = await runOllama(ollamaModel, prompt, { schema: sceneSchema, log, maxOutputTokens: 2000 });
  } else if (engine === "api") {
    const msg = await streamFinal({
      max_tokens: 4000,
      output_config: { effort: "medium", format: { type: "json_schema", schema: sceneSchema } },
      system: systemPrompt(opts.langStyle, opts.style),
      messages: [{ role: "user", content: prompt }],
    });
    if (msg.stop_reason === "refusal") throw new Error("Claude declined to rewrite this scene.");
    out = textOf(msg);
  } else {
    out = await runCli(engine, prompt, { web: false, log, schema: typeof schema !== "undefined" ? schema : sceneSchema });
  }

  const data = parseReply(out);
  const D = movieDuration || 0;
  let clips = (data.clips || [])
    .map((c) => ({ start: tsToSeconds(c.start), end: tsToSeconds(c.end), ...(c.speaker ? { speaker: String(c.speaker).trim() } : {}) }))
    .filter((c) => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start && c.end - c.start <= 30)
    .filter((c) => !D || c.start < D)
    .map((c) => (D ? { ...c, end: Math.min(c.end, D) } : c));
  if (!clips.length) {
    // Keep the old clips, or for a new scene take a few short clips from the gap between neighbours.
    const old = script.scenes[index]?.clips;
    if (!isNew && old?.length) clips = old;
    else {
      const [from, to] = sceneWindow(script, index, movieDuration);
      const step = (to - from) / 4;
      clips = [0, 1, 2, 3].map((k) => ({ start: from + step * k, end: from + step * k + Math.min(8, Math.max(3, step * 0.6)) }));
    }
  }
  return {
    heading: String(data.heading || script.scenes[index]?.heading || "Scene").trim(),
    narration: data.narration.trim(),
    clips,
    seconds: Math.round(words(data.narration) / WORDS_PER_SECOND),
  };
}

// Continuity pass over the whole script: fix transitions between scenes, remove quoted
// subtitle dialogue and garbled words. Events, scene count and clips stay the same.
export async function polishScript({ engine, ollamaModel, script, instruction, langStyle, style }, log = () => {}) {
  const SYSTEM = systemPrompt(langStyle, style);
  const n = script.scenes.length;
  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["hook", "scenes", "outro"],
    properties: {
      hook: { type: "string" },
      scenes: { type: "array", minItems: n, maxItems: n, items: { type: "string" } },
      outro: { type: "string" },
    },
  };
  const body = script.scenes.map((s, i) => `${i + 1}. [${s.heading}] ${s.narration}`).join("\n");
  const prompt = `${SYSTEM}

Movie: ${script.movie_title || "(unknown)"}

Below is a ${langName(langStyle)} recap script split into ${n} scenes. Edit it so it plays as ONE smooth, continuous story:
- Every scene must flow from the one before it, with a natural linking phrase, and no repeated information.
- Remove any copied dialogue or quotation marks; retell in the narrator's own words.
- Fix garbled, misheard or nonsense words (they come from automatic subtitles). If a phrase makes no sense, drop it.
- Keep the same events, the same order, exactly ${n} scenes, and about the same length for each scene.
${instruction ? `- The creator also asks: ${instruction}\n` : ""}
HOOK: ${script.hook}

SCENES:
${body}

OUTRO: ${script.outro}

Reply with ONLY this JSON, no other text:
{"hook": "...", "scenes": ["scene 1 narration", "... exactly ${n} strings"], "outro": "..."}`;

  let out;
  if (engine === "ollama" || engine === "chat") {
    if (!ollamaModel) throw new Error("Pick a local model in the AI settings.");
    out = await runOllama(ollamaModel, prompt, { schema, log, maxOutputTokens: 12000 });
  } else if (engine === "api") {
    const msg = await streamFinal({
      max_tokens: 32000,
      output_config: { effort: "medium", format: { type: "json_schema", schema } },
      system: SYSTEM,
      messages: [{ role: "user", content: prompt }],
    });
    out = textOf(msg);
  } else {
    out = await runCli(engine, prompt, { web: false, log, schema: typeof schema !== "undefined" ? schema : sceneSchema });
  }
  const data = parseReply(out, true);
  if (!Array.isArray(data.scenes) || data.scenes.length !== n) {
    throw new Error(`The AI returned ${data.scenes?.length ?? 0} scenes instead of ${n}. Try again.`);
  }
  return {
    ...script,
    hook: data.hook?.trim() || script.hook,
    outro: data.outro?.trim() || script.outro,
    scenes: script.scenes.map((s, i) => ({ ...s, narration: String(data.scenes[i] || s.narration).trim() })),
  };
}
