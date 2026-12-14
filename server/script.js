// Generates the Tamil narration script with Claude.
// Sources: the movie's SRT (with timestamps), an online plot found with web search, or both.
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { compactSrt, parseSrt, secondsToTs, tsToSeconds } from "./srt.js";
import { parseJsonText } from "./safe.js";

const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-5";
const client = new Anthropic(); // ANTHROPIC_API_KEY or an `ant auth login` profile

// Spoken Tamil narration at a normal pace is roughly 1.6 words per second.
// The renderer also adjusts the TTS speed to land on the target length.
const WORDS_PER_SECOND = 1.6;
// English narration is spoken faster in words: about 2.4 words per second.
export const wordsPerSecond = (langStyle) => (langStyle === "english" ? 2.4 : WORDS_PER_SECOND);
export const langName = (langStyle) => (langStyle === "english" ? "English" : "Tamil");

const SceneSchema = z.object({
  heading: z.string(),
  narration: z.string(),
  clips: z.array(z.object({ start: z.string(), end: z.string(), speaker: z.string().optional() })),
});

const ScriptSchema = z.object({
  movie_title: z.string(),
  hook: z.string(),
  scenes: z.array(SceneSchema).min(1),
  outro: z.string(),
  youtube: z.object({
    title: z.string(),
    description: z.string(),
    hashtags: z.array(z.string()),
  }),
});

// JSON Schema for structured outputs (every object closed, every field required).
export const jsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["movie_title", "hook", "scenes", "outro", "youtube"],
  properties: {
    movie_title: { type: "string" },
    hook: { type: "string", description: "Opening line in the narration language that grabs attention (5-8 seconds spoken)." },
    scenes: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["heading", "narration", "clips"],
        properties: {
          heading: { type: "string", description: "Short English label for the editor." },
          narration: { type: "string", description: "Narration for this scene, in the narration language." },
          card: {
            type: "object",
            additionalProperties: false,
            required: ["name", "role"],
            description: "Movies only: when a main character first appears in this scene, their name card (shown over their first clip). At most 7 in the whole script; a group gets one card. Leave out otherwise.",
            properties: {
              name: { type: "string", description: "The character's name, as in the movie (in English letters)." },
              role: { type: "string", description: "What they are, in a few English words, e.g. \"Giant panda · noodle cook\"." },
            },
          },
          clips: {
            type: "array",
            description: "Movie time ranges (HH:MM:SS) to show while this narration plays.",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["start", "end"],
              properties: {
                start: { type: "string" },
                end: { type: "string" },
                speaker: { type: "string", description: "Talks and events only: who is speaking in this clip, as \"Name, role or company\"; empty if unknown." },
              },
            },
          },
        },
      },
    },
    outro: { type: "string", description: "Closing line in the narration language (ask viewers to like/subscribe)." },
    youtube: {
      type: "object",
      additionalProperties: false,
      required: ["title", "description", "hashtags"],
      properties: {
        title: { type: "string", description: "YouTube title in the narration language (Tamil may mix in English), under 90 characters." },
        description: { type: "string" },
        hashtags: { type: "array", items: { type: "string" } },
      },
    },
  },
};

const LANG_RULES = {
  tanglish: `Write narration in TANGLISH, the everyday spoken Tamil of Tamil YouTube recap channels: Tamil sentences in Tamil script, mixed with the English words people naturally say in Tamil conversation (police, plan, twist, climax, family, love, college, office, phone, money, problem, boss, gang, mission, flashback, interval, finally, actually, but, so), written in English letters inside the Tamil sentence. Example: "நம்ம hero ஒரு police officer. ஆனா அவனுக்கு ஒரு பெரிய problem இருக்கு, அது தான் இந்த கதையோட main twist." Roughly one English word every sentence or two; keep sentence structure and grammar Tamil, never write whole sentences in English, and never write Tamil words in English letters.
- Write numbers as Tamil words or digits. Keep character names in Tamil script.`,
  tamil: `Write narration in natural spoken Tamil script (தமிழ் எழுத்து), the way popular Tamil movie-explanation channels talk.
- Use Tamil script only in narration. Write numbers as Tamil words. Keep character names as they are, written in Tamil script.`,
  english: `Write narration in clear, natural spoken English, the way popular "movie explained" / "movie recap" YouTube channels talk.
- English only. Simple everyday words, easy for an Indian audience to follow. Keep character names as they are in the movie.`,
};
const LINKS = {
  tamil: "அதே நேரத்துல, இதுக்கு நடுவுல, ஆனா அங்க தான் ஒரு twist, கொஞ்ச நாள் கழிச்சு",
  english: "meanwhile, but here's the twist, a few days later, and that's when things go wrong",
};

function moviePrompt(langStyle) {
  const L = langName(langStyle);
  return `You write ${L} movie-recap narration scripts for YouTube ("movie explained in ${L}" style): warm, energetic, conversational, easy for a text-to-speech voice to read.
${LANG_RULES[langStyle] || LANG_RULES.tanglish}
- Short sentences. No emojis, no stage directions, no brackets${langStyle === "english" ? "" : ", no English-only sentences"}.
- Cover the WHOLE movie in order: setup, every major turn, the climax and the ending. Never stop halfway or tease "watch the movie to find out".
- Do not invent events. If the source is thin on a part of the story, summarise it briefly instead of making things up.
- You are a NARRATOR retelling the story in your own words, in third person. NEVER copy or quote subtitle lines or dialogue, no quotation marks at all. Subtitles are only a source of facts and timing, and they often contain transcription mistakes and nonsense words: understand what happens, then say it in clean, correct ${L}.
- The scenes are one continuous story. Each scene must pick up exactly where the previous one ended and lead naturally into the next: open with a varied linking phrase (for example ${LINKS[langStyle] || LINKS.tamil}) instead of starting cold, and never repeat what was already said.
- Explain who each character is the first time they appear, and why things happen (cause and effect), so a viewer who has not seen the movie can follow.
- Name cards: in the scene where a main character first appears, add "card" with their name and what they are (for example {"name": "Po", "role": "Giant panda · noodle cook"}); put a clip that shows that character's face first in that scene's clips. At most 7 cards in the whole script; a group (a gang, a family) gets one card.`;
}
// "Conversation" tones: the video is an event, not a movie. A narrator retells it for
// viewers who weren't there: one speaker's presentation, or a moderator with speakers.
export const kindOf = (style = "") =>
  style.startsWith("conversation-panel") ? "panel" : style.startsWith("conversation-talk") ? "talk" : "movie";

const EVENT_RULES = {
  talk: `The video is ONE PERSON'S PRESENTATION or talk. Introduce the speaker (name and role, if the source says them) in the hook or first scene. Then walk through the talk in order: the problem they start with, each main idea, the examples, numbers and demos they show, and what they conclude or ask the audience to do. Explain why each point matters, in simple words.`,
  panel: `The video is a DISCUSSION: a moderator (host) with one or more speakers or panelists (a panel, interview, Q&A, fireside chat or judging round). Introduce the moderator and every speaker by name and role the first time they appear. Retell it as a conversation the viewer is following: what the moderator asks, how each speaker answers, where they agree or push back, and the key takeaway of each exchange. Always make clear WHO is saying what, using reported speech (for example "moderator asks…, and the founder explains…").`,
};

const EVENT_LANG = {
  tanglish: `Write narration in TANGLISH, everyday spoken Tamil: Tamil sentences in Tamil script, mixed with the English words people naturally say in Tamil conversation (startup, founder, idea, problem, solution, product, demo, data, model, customer, bank, market, team, judge, question, point, finally, actually, but, so), written in English letters inside the Tamil sentence. Example: "அடுத்து moderator ஒரு நல்ல question கேக்கறாரு. அதுக்கு founder சொல்றாரு, அவங்க model ஒவ்வொரு customer-ஓட risk-ஐயும் real time-ல பாக்குதுன்னு." Keep sentence structure and grammar Tamil, never write whole sentences in English, and never write Tamil words in English letters.
- Write numbers as digits or Tamil words. Keep people's names, company and product names as they are.`,
  tamil: `Write narration in natural spoken Tamil script (தமிழ் எழுத்து). Use Tamil words; keep people's names, company and product names and unavoidable technical terms as they are.`,
  english: `Write narration in clear, natural spoken English, simple everyday words, easy for an Indian audience to follow. Keep people's names, company and product names as they are.`,
};

function eventPrompt(langStyle, kind) {
  const L = langName(langStyle);
  return `You write ${L} recap narration scripts for YouTube that retell an event video for viewers who weren't there. One narrator tells the story of what happened, warm, clear and conversational, easy for a text-to-speech voice to read.
${langStyle === "english" ? EVENT_LANG.english : langStyle === "tamil" ? EVENT_LANG.tamil : EVENT_LANG.tanglish}
${EVENT_RULES[kind]}
- Short sentences. No emojis, no stage directions, no brackets${langStyle === "english" ? "" : ", no English-only sentences (names, company and product names, and technical terms may stay in English)"}.
- Cover the WHOLE event in order, from the opening to the final remarks. Never stop halfway or tease "watch the full video".
- Do not invent facts, names, numbers or opinions. If the source is unclear about something, leave it out or keep it general.
- You are the NARRATOR, in third person. NEVER copy or quote lines word for word, no quotation marks at all. Transcripts and subtitles are only a source of facts and timing, and they often contain transcription mistakes: understand what was said, then retell it in clean, correct ${L}. Spell people's, company and product names correctly.
- The scenes are one continuous story. Each scene picks up where the previous one ended (for example ${langStyle === "english" ? "next, then the moderator turns to, and here's the interesting part" : "அடுத்து, அப்போ moderator கேக்கறாரு, இங்க தான் interesting part"}) and never repeats what was already said.`;
}

export function systemPrompt(langStyle = "tanglish", style = "") {
  const kind = kindOf(style);
  return kind === "movie" ? moviePrompt(langStyle) : eventPrompt(langStyle, kind);
}
export const SYSTEM = systemPrompt("tanglish");

export async function streamFinal(params) {
  const stream = client.beta.messages.stream({
    model: MODEL,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default", // re-run on a fallback model if the request is declined
    ...params,
  });
  return stream.finalMessage();
}

export function textOf(message) {
  return message.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");
}

// Phase 1 (optional): find the full plot online with Claude's web search tool.
export async function researchPlot({ title, year, language }, log = () => {}) {
  log(`Searching online for the plot of "${title}"...`);
  const messages = [
    {
      role: "user",
      content: `Find the complete plot of the movie "${title}"${year ? ` (${year})` : ""}${
        language ? `, ${language} language` : ""
      }. Use Wikipedia and other reliable sources. Then write a detailed, chronological plot summary in English (1500-3000 words) covering every major event, twist and the full ending, with character names. Output only the summary.`,
    },
  ];
  // Server tools can pause a long turn; resume until it ends.
  for (let i = 0; i < 6; i++) {
    const msg = await streamFinal({
      max_tokens: 32000,
      output_config: { effort: "medium" },
      tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 6 }],
      messages,
    });
    if (msg.stop_reason === "refusal") throw new Error("Claude declined the plot research request.");
    if (msg.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: msg.content });
      continue;
    }
    const text = textOf(msg).trim();
    if (!text) throw new Error("Online search returned no plot summary.");
    log(`Found plot summary (${text.split(/\s+/).length} words).`);
    return text;
  }
  throw new Error("Online search did not finish.");
}

// Builds the request text shared by the API mode and the chat (no key) mode.
function buildRequest(opts) {
  const {
    title,
    year,
    language,
    srtText,
    plotText,
    targetSeconds,
    movieDuration,
    style = "engaging",
    notes = "",
  } = opts;

  const cues = srtText ? parseSrt(srtText) : [];
  const wps = wordsPerSecond(opts.langStyle);
  const words = Math.round(targetSeconds * wps);
  const sceneCount = Math.max(4, Math.round(targetSeconds / 30));

  const parts = [];
  const isEvent = kindOf(style) !== "movie";
  const thing = isEvent ? "Video" : "Movie";
  parts.push(`${thing}: ${title || "(unknown title)"}${year ? ` (${year})` : ""}${language ? `, ${language}` : ""}`);
  if (movieDuration) parts.push(`${thing} runtime: ${secondsToTs(movieDuration)}.`);
  parts.push(
    `Target narration length: about ${Math.round(targetSeconds / 60 * 10) / 10} minutes, so about ${words} ${langName(opts.langStyle)} words in total (hook + scenes + outro). Split into about ${sceneCount} scenes of 20-45 seconds each.`
  );
  parts.push(isEvent ? `Narration tone: conversational, like telling a friend what happened at the event.` : `Narration tone: ${style}.`);
  if (cues.length) {
    parts.push(
      `For each scene, pick 2-5 clip ranges from the subtitles below that show what the narration describes. Every clip start/end must be a real HH:MM:SS time inside the movie${
        movieDuration ? ` (00:00:00 to ${secondsToTs(movieDuration)})` : ""
      }, clips 3-12 seconds long, in increasing time order, and their total length close to the time it takes to speak that scene's narration (~${wps} words per second). ${isEvent ? "Prefer moments that show the person speaking at that point; skip title cards, intros and long slides with nobody on screen." : "Prefer moments with action or faces; skip opening and closing credits."}`
    );
  } else {
    parts.push(`No subtitles are available, so return an empty clips array for every scene; the editor will place clips automatically in story order.`);
  }
  if (notes) parts.push(`Extra instructions from the creator: ${notes}`);
  if (isEvent && cues.length) {
    parts.push(
      `For each clip also give "speaker": who is talking in that clip, as "Name, role or company" (for example "Priya Raman, GXS Bank" or "Moderator"), worked out from introductions and context in the subtitles. Use exactly the same spelling every time the same person appears. Leave it empty ("") if nobody can be identified or only a slide is shown.`
    );
  }
  if (opts.searchInChat) {
    parts.push(
      `Before writing, search the web (Wikipedia and other reliable sources) for the complete plot of this movie, including the ending, and base the story on it${
        cues.length ? " together with the subtitles" : ""
      }.`
    );
  }
  if (plotText) parts.push(`<plot_summary>\n${plotText}\n</plot_summary>`);
  if (cues.length) parts.push(`<subtitles>\n${compactSrt(cues)}\n</subtitles>`);
  return { userText: parts.join("\n\n"), words, sceneCount, hasSrt: cues.length > 0 };
}

const jsonExample = (langStyle, event = false) => {
  const en = langStyle === "english";
  return `{
  "movie_title": "...",
  "hook": "${en ? "Opening line in English..." : "தமிழில் தொடக்க வரி..."}",
  "scenes": [
    {
      "heading": "Short English label",
      "narration": "${en ? "Narration for this scene in English..." : "இந்த காட்சிக்கான தமிழ் விவரிப்பு..."}",
      "clips": [{ "start": "00:05:12", "end": "00:05:20"${event ? ', "speaker": "Name, company"' : ""} }]
    }
  ],
  "outro": "${en ? "Closing line in English..." : "தமிழில் முடிவு வரி..."}",
  "youtube": { "title": "...", "description": "...", "hashtags": ["${en ? "#movierecap" : "#tamil"}", "..."] }
}`;
};

// No-API-key mode: a single prompt to paste into Claude, Gemini or Grok in the browser.
export function buildChatPrompt(opts) {
  const { userText } = buildRequest(opts);
  return `${systemPrompt(opts.langStyle, opts.style)}

${userText}

OUTPUT FORMAT
Reply with ONLY one JSON object, inside a single \`\`\`json code block, no other text. Use exactly this shape:
${jsonExample(opts.langStyle, kindOf(opts.style) !== "movie")}
Write the whole script in one reply; do not stop early or ask questions.`;
}

// Pull the JSON object out of a pasted chat reply and validate it.
export function importChatReply(text, { movieDuration } = {}) {
  let body = String(text || "").trim();
  const fence = body.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) body = fence[1];
  const a = body.indexOf("{");
  const b = body.lastIndexOf("}");
  if (a === -1 || b <= a) throw new Error("No JSON found in the pasted reply. Copy the AI's whole answer.");
  let data;
  try {
    data = parseJsonText(body.slice(a, b + 1));
  } catch (e) {
    throw new Error(`The reply's JSON is incomplete or broken (${e.message}). If the AI stopped early, ask it to "continue" and paste the full JSON.`);
  }
  data.youtube ??= { title: data.movie_title || "", description: "", hashtags: [] };
  data.hook ??= "";
  data.outro ??= "";
  data.scenes = (data.scenes || []).map((s) => ({ heading: s.heading || "", narration: s.narration || "", clips: s.clips || [] }));
  const parsed = ScriptSchema.safeParse(data);
  if (!parsed.success) throw new Error(`The reply doesn't match the script format: ${parsed.error.issues[0]?.message}`);
  return normaliseScript(parsed.data, { movieDuration });
}

// Phase 2: write the narration script as structured JSON.
export async function generateScript(opts, log = () => {}) {
  const { movieDuration } = opts;
  const { userText, words, sceneCount, hasSrt } = buildRequest(opts);

  log(`Writing ${langName(opts.langStyle)} script (~${words} words, ~${sceneCount} scenes) with ${MODEL}...`);
  const msg = await streamFinal({
    max_tokens: 64000,
    output_config: { effort: "high", format: { type: "json_schema", schema: jsonSchema } },
    system: systemPrompt(opts.langStyle, opts.style),
    messages: [{ role: "user", content: userText }],
  });
  if (msg.stop_reason === "refusal") throw new Error("Claude declined to write this script.");
  if (msg.stop_reason === "max_tokens") throw new Error("Script was cut off (max_tokens). Try a shorter target length.");

  const parsed = ScriptSchema.parse(JSON.parse(textOf(msg)));
  const script = normaliseScript(parsed, { movieDuration, hasSrt });
  log(`Script ready: ${script.scenes.length} scenes, ${countWords(script)} words.`);
  return script;
}

export function countWords(script) {
  const all = [script.hook, ...script.scenes.map((s) => s.narration), script.outro].join(" ");
  return all.split(/\s+/).filter(Boolean).length;
}

// Convert clip times to seconds, clamp to the movie, and fill in clips when none were given.
export function normaliseScript(script, { movieDuration }) {
  const D = movieDuration || 0;
  // Keep everything else on a scene (movie moments, speaker names) through edits.
  const scenes = script.scenes.map((s) => ({
    ...s,
    heading: s.heading,
    narration: s.narration,
    clips: (s.clips || [])
      .map((c) => ({ start: tsToSeconds(c.start), end: tsToSeconds(c.end), ...(c.speaker ? { speaker: String(c.speaker).trim() } : {}) }))
      .filter((c) => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start)
      .map((c) => (D ? { ...c, start: Math.min(c.start, D - 1), end: Math.min(c.end, D) } : c)),
  }));

  // Scenes without clips: spread them over the movie in story order,
  // weighted by narration length, skipping the first/last 3% (credits).
  if (D && scenes.some((s) => s.clips.length === 0)) {
    const lo = D * 0.03;
    const hi = D * 0.95;
    const weights = scenes.map((s) => Math.max(1, s.narration.length));
    const total = weights.reduce((a, b) => a + b, 0);
    let acc = 0;
    scenes.forEach((s, i) => {
      const from = lo + ((hi - lo) * acc) / total;
      acc += weights[i];
      const to = lo + ((hi - lo) * acc) / total;
      if (s.clips.length) return;
      const n = 4;
      const step = (to - from) / n;
      s.clips = Array.from({ length: n }, (_, k) => {
        const start = from + step * k;
        return { start, end: Math.min(start + Math.min(8, Math.max(4, step * 0.6)), to) };
      });
    });
  }

  return {
    movie_title: script.movie_title,
    hook: script.hook,
    scenes,
    outro: script.outro,
    youtube: script.youtube,
  };
}
