// Works out who is talking in each clip of a script, from the subtitles / transcript.
// Subtitles have no speaker labels, so the AI reads introductions ("I'm Priya from GXS"),
// hand-overs ("over to you, Rahul") and context, and names the person for every clip.
import { compactSrt, parseSrt, secondsToTs } from "./srt.js";
import { streamFinal, textOf } from "./script.js";
import { runOllama } from "./ollama.js";
import { runCli } from "./cli.js";
import { parseJsonText } from "./safe.js";

const schema = {
  type: "object",
  additionalProperties: false,
  required: ["speakers"],
  properties: {
    speakers: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["clip", "speaker"],
        properties: { clip: { type: "integer" }, speaker: { type: "string" } },
      },
    },
  },
};

function parseJson(text) {
  const body = String(text || "").replace(/```(?:json)?/g, "");
  const a = body.indexOf("{");
  const b = body.lastIndexOf("}");
  if (a === -1 || b <= a) throw new Error("The AI's reply had no speaker list in it. Try again.");
  return parseJsonText(body.slice(a, b + 1));
}

export async function labelSpeakers({ engine, ollamaModel, script, srtText }, log = () => {}) {
  const cues = srtText ? parseSrt(srtText) : [];
  if (!cues.length) throw new Error("Finding speakers needs the subtitles or transcript from step 1.");

  // Number every clip and show what is said during it, so the answer can be matched back.
  const list = [];
  script.scenes.forEach((s, si) =>
    (s.clips || []).forEach((c, ci) => {
      const said = cues
        .filter((q) => q.end > c.start - 1 && q.start < c.end + 1)
        .map((q) => q.text)
        .join(" ")
        .slice(0, 400);
      list.push({ id: list.length + 1, si, ci, line: `${list.length + 1}. ${secondsToTs(c.start)}-${secondsToTs(c.end)}: ${said || "(no speech)"}` });
    })
  );
  if (!list.length) throw new Error("The script has no clips yet.");

  const prompt = `This is the transcript of an event video (a talk, pitch, panel or interview), followed by a numbered list of clips from it.
For EVERY clip, say who is talking during that clip.

Rules:
- Work it out from the transcript: people introduce themselves ("I'm …, CEO of …"), the host introduces them ("please welcome …"), and hand over ("over to you, …"). Follow the flow: the same person keeps talking until someone else takes over.
- Write it as "Name, role or company" (for example "Priya Raman, GXS Bank"), or "Moderator" / "Host" when that is all that is known. Spell each person exactly the same way every time.
- Correct obvious transcription mistakes in names when the right spelling is clear from the transcript.
- Use "" (empty) when nobody can be identified, nobody speaks, or it is applause, music or a video.
- Never invent a name that is not supported by the transcript.

<transcript>
${compactSrt(cues)}
</transcript>

<clips>
${list.map((x) => x.line).join("\n")}
</clips>

Reply with ONLY one JSON object: {"speakers": [{"clip": 1, "speaker": "Name, company"}, ...]} covering all ${list.length} clips.`;

  let out;
  if (engine === "ollama" || engine === "chat") {
    if (!ollamaModel) throw new Error("Pick a local model in the AI settings.");
    out = await runOllama(ollamaModel, prompt, { schema, log, maxOutputTokens: 8000 });
  } else if (engine === "api") {
    const msg = await streamFinal({
      max_tokens: 16000,
      output_config: { effort: "medium", format: { type: "json_schema", schema } },
      messages: [{ role: "user", content: prompt }],
    });
    if (msg.stop_reason === "refusal") throw new Error("Claude declined this request.");
    out = textOf(msg);
  } else {
    out = await runCli(engine, prompt, { web: false, log, schema });
  }

  const got = new Map((parseJson(out).speakers || []).map((x) => [Number(x.clip), String(x.speaker || "").trim()]));
  const scenes = script.scenes.map((s) => ({ ...s, clips: (s.clips || []).map((c) => ({ ...c })) }));
  let named = 0;
  for (const x of list) {
    const name = got.get(x.id);
    const clip = scenes[x.si].clips[x.ci];
    if (name) {
      clip.speaker = name;
      named++;
    } else delete clip.speaker;
  }
  const people = [...new Set([...got.values()].filter(Boolean))];
  log(`Named the speaker in ${named} of ${list.length} clips: ${people.slice(0, 8).join("; ")}${people.length > 8 ? "…" : ""}`);
  return { script: { ...script, scenes }, named, total: list.length, people };
}
