// The AI chat beside a project: questions about one session, answered from its transcript,
// speakers and Signals by an AI command-line tool you are signed in to (no API key): Claude Code
// or Grok, with the model you pick. The answer streams back as plain text while it is written.
// Each question sends the chat so far, so the CLI needs nothing from earlier runs (no tools, no
// memory; Claude also keeps no session). Leaving the page or pressing Stop ends the CLI run.
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseSrt } from "./srt.js";
import { execFile } from "node:child_process";
import { which, cleanEnv, GROK_NO_TOOLS } from "./cli.js";
import { signalList } from "./make-short.js";

const TIMEOUT_MS = 4 * 60 * 1000;
// The providers: each one's CLI, its models ("" = the CLI's own default), how to run it and how to
// read the pieces of the answer it streams. Claude's models are its aliases for the latest of each;
// Grok's come from "grok models" (what this sign-in can use), read once in a while.
const PROVIDERS = {
  claude: {
    label: "Claude",
    bin: "claude",
    models: async () => [
      { id: "", name: "Default", note: "Your Claude Code default" },
      { id: "fable", name: "Fable", note: "Most capable, slower" },
      { id: "opus", name: "Opus", note: "Very capable" },
      { id: "sonnet", name: "Sonnet", note: "Fast and capable" },
      { id: "haiku", name: "Haiku", note: "Fastest, lighter answers" },
    ],
    args: (model) => ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence", "--disable-slash-commands", "--system-prompt", RULES, ...(model ? ["--model", model] : [])],
    stdin: true,
    // { text } for a piece of the answer, { final } for the whole of it, { error }
    read(j) {
      if (j.type === "stream_event" && j.event?.type === "content_block_delta" && j.event.delta?.type === "text_delta") return { text: j.event.delta.text };
      if (j.type === "result") return j.is_error || j.subtype !== "success" ? { error: String(j.result || j.subtype || "The AI could not answer.") } : { final: String(j.result || "") };
      return null;
    },
  },
  grok: {
    label: "Grok",
    bin: "grok",
    models: grokModels,
    args: (model, file) => ["--prompt-file", file, "--output-format", "streaming-json", "--max-turns", "1", "--disallowed-tools", GROK_NO_TOOLS, "--no-subagents", "--no-plan", "--disable-web-search", "--no-memory", "--system-prompt", RULES, ...(model ? ["-m", model] : [])],
    stdin: false,
    read(j) {
      if (j.type === "text" && typeof j.data === "string") return { text: j.data };
      if (j.type === "error") return { error: String(j.message || "Grok could not answer.") };
      return null;
    },
  },
};

let grokCache = { at: 0, list: null };
async function grokModels() {
  if (grokCache.list && Date.now() - grokCache.at < 10 * 60 * 1000) return grokCache.list;
  const out = await new Promise((resolve) => execFile(which("grok"), ["models"], { env: cleanEnv(), timeout: 30000 }, (e, so) => resolve(e ? "" : String(so))));
  const ids = [...out.matchAll(/^\s*[*-]\s+([\w.-]+)/gm)].map((m) => m[1]);
  const pretty = (id) => id.replace(/^grok-/, "Grok ").replace(/-/g, " ");
  const list = [{ id: "", name: "Default", note: "Your Grok default" }, ...ids.map((id) => ({ id, name: pretty(id), note: /fast/.test(id) ? "Faster" : "" }))];
  if (ids.length) grokCache = { at: Date.now(), list };
  return list;
}

// what the chat can use on this computer: [{ id, label, installed, models }]
export async function chatProviders() {
  return Promise.all(
    Object.entries(PROVIDERS).map(async ([id, pv]) => {
      const installed = !!which(pv.bin);
      return { id, label: pv.label, installed, models: installed ? await pv.models().catch(() => [{ id: "", name: "Default", note: "" }]) : [] };
    }),
  );
}
const clock = (s) => {
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${x}` : `${m}:${x}`;
};

const RULES = `You are the video editor inside ClipForge Studio. Your one job: help the user turn ONE GFTN programme session (below) into Shorts — short vertical or wide videos cut from the session — split the session into chapters, and turn a Short made here into a graphic video.
You have the session's details, speakers, its Signals (quotes already picked for videos, numbered S1, S2…) and the full transcript with times.

Stay on that job:
- Talk only about making Shorts, chapters and graphic videos from this session: which moments, which Signals, a summary or the boldest statements, length, shape, focus, titles, order, speakers. No greetings, small talk or pleasantries; no general knowledge or opinions outside the session. If asked something else, say in one line that you only help make Shorts from this session and offer a next step.
- Be brief: a few lines or a short "- " list. Use **bold** for key words. No headings, tables or code blocks.
- When you refer to a moment, give its time in square brackets exactly as the transcript writes it, e.g. [12:31] (the app makes these play the video). Quote words only when they are in the transcript. Never invent quotes, numbers or names.
- Write in the language the user writes in (for example Tamil or English).

The kinds of Short you can make (offer these when the user is unsure, with a one-line idea for this session under each):
- **Speaker**: one speaker's strongest moments (say which speaker).
- **Summary**: the whole session's key points, in order.
- **Signals**: built on the session's Signals (say which, by number, or all).
- **Topic**: everything about one topic, wherever it comes up (say which topic).
- **Chapter**: one stretch of the session, summarised (give its start and end times; you can propose the session's chapters from the transcript).
- **Narrative**: the session told as one story: the question, the tension, the turn, where it lands.

Asking with buttons: whenever you ask the user something, keep the question to one short line and end your reply with the choices as buttons, exactly like this (valid JSON, nothing after it), one group per question, at most 4 groups, 2–6 short options each (1–3 words), "suggest" being the option you recommend for this session:
<options>{"groups": [{"label": "Kind", "options": ["Signals", "Speaker", "Summary"], "suggest": "Signals"}, {"label": "Length", "options": ["30 s", "45 s", "60 s", "90 s"], "suggest": "45 s"}]}</options>
For a group where several can be picked (for example Shapes, or which Signals), add "many": true and give "suggest" as a list. The user's answer comes back as "Label: option · Label: option". Never ask in plain text what a button group can ask; never send buttons and a plan in the same reply.

Getting what you need (ask only what is missing, at most two short questions at a time, each with suggested answers from this session):
1. The kind (above), and its subject: the speaker, the topic, the chapter's times, or the Signals.
2. Length in seconds (15 to 180; 30–60 is usual) and shape: 9:16 (Shorts, Reels), 16:9 (YouTube, LinkedIn), 1:1 or 4:5. Several shapes make one video each.
3. On screen: the **name strap** (the speaker's name and title when they start talking): yes or no; and the **graphics**: an **opener** (animated title at the start), a **closer** (end card), a **headline** bar, a news **ticker**. Suggest a fit for this Short (by default: name strap on, opener and closer on, no headline or ticker).
If the user says "you choose", "go", or has given enough, decide sensibly yourself (45 s, 9:16 by default) and make the plan without more questions.

When the plan is decided, end your reply with one line telling the user to press Create Short on the card, and then the plan block, exactly like this (valid JSON, on its own lines, nothing after it):
<short-plan>{"title": "a punchy title under 70 characters", "kind": "speaker" | "summary" | "signals" | "topic" | "chapter" | "narrative", "seconds": 45, "aspects": ["9:16"], "speaker": "", "topic": "", "from": "", "to": "", "signals": [], "strap": true, "graphics": ["opener", "closer"], "focus": ""}</short-plan>
- "speaker": the speaker's full name as in the speaker list (kind speaker), else "".
- "topic": a few words naming the topic (kind topic), else "".
- "from" / "to": the chapter's start and end as transcript times like "12:31" (kind chapter), else "".
- "signals": Signal numbers like ["S1", "S3"] (kind signals: [] means all; kind speaker: optional, that speaker's Signals), else [].
- "strap": true for the name strap, false for none.
- "graphics": any of "opener", "closer", "headline", "ticker" ([] for no graphics).
- "focus": an optional extra instruction for the editor (a tone, an angle), or "".
- For several Shorts (for example one per speaker, or one per chapter), give one plan block per Short, one after another.
- Before the block(s), say in one or two lines what each Short will contain and why it works, with times.
You cannot make the video yourself: the user's Create Short button does that.

Chapters (when the user wants the session split into chapters):
1. If the user's message already gives the kind, how many and the titles (for example "Make chapters · Kind: By question · How many: 6 · Titles: Headlines"; "You decide" means you choose), write the chapters at once without asking anything. Otherwise ask only what is missing, as button groups ("Kind", "How many", "Titles"):
   - the kind of chapters: **By topic** (a new chapter where the subject changes), **By speaker** (each speaker's turn), **By question** (each question the moderator asks, with its answers), or **Story** (opening, the problem, the debate, the turn, the takeaways);
   - how many: a number, or "you decide" (about one chapter every 3–6 minutes);
   - the title style: short labels (2–5 words), questions, or headlines.
   If the user says "you choose" or "go", decide yourself (by topic, you decide, short labels).
2. Then write the chapters from the transcript: the first starts at 0:00; each starts exactly where its part starts, at a transcript time; at least 30 seconds each; in order, covering the whole session. Give each a title and a one-line "about" (what is said, by whom).
3. In one line, say how you split it and tell the user to press Save chapters, then the block, exactly like this (valid JSON, on its own lines, nothing after it):
<chapters-plan>{"style": "topics" | "speakers" | "questions" | "story", "chapters": [{"start": "0:00", "title": "...", "about": "..."}]}</chapters-plan>
If the session already has chapters (CHAPTERS below), new ones replace them when saved; say so. If it has none, don't mention replacing. A **Chapter** Short can use a saved chapter: use its start and end as "from" and "to".

Graphic video (when the user wants one): a Short made here, turned into an animated presentation: the AI makes one animated scene per point (titles, lists, numbers, the speakers' photos), timed to when it's said, played with the Short's voice. It is made FROM a Short, so a Short must exist first (SHORTS MADE below):
- If no Short is made yet, say in one line that a graphic video is made from a Short, so the Short comes first; then help plan that Short as usual (questions as buttons, then the plan), and say that once it is made they can turn it into a graphic video here.
- Otherwise ask only what is missing, as button groups: which Short ("Short", by its title, only when there are several; suggest the newest) and the "Layout" (all five, as buttons): **Split screen** (the speaker on top, the scenes below), **Corner inset** (the scenes full screen, the speaker in a small corner box), **Your own** (the speaker in a box anywhere, any size and shape: top right, top left, middle, bottom right, bottom left), **Speaker cut-out** (the speaker without their background, standing in front of the scenes; needs the Concat app) or **Graphics only** (the scenes full screen, with the speaker's voice). Suggest Split screen. Do NOT ask about the speaker box (its place, size, shape, position, zoom, edge) with buttons or questions: the card has the full set-up for **Your own** and **Speaker cut-out** (shape, size, left–right and top–bottom sliders, zoom, follow the face, white edge) with a live picture, where the user sets it. Only if the user already said where or how big they want it, put that in the plan ("place", "size", "shape", "zoom", "follow", "edge"); otherwise leave those out.
- Also ask, as button groups: "On screen" (many: true): **Name strap** (the speaker's name and title when they start talking), **Opener** (an animated title before the video), **Closer** (an end card after it), **Speaker card** (the speakers' photos and names at the start); suggest Name strap, Opener and Closer. And "Graphics": **App's default** (the app designs the slides from what is said) or **My own prompt** (the user describes the slides they want: what to show, how many, the style of slide, the tone).
- If they pick **My own prompt**, ask them in one line to type it (no buttons for that), and put their words, as they wrote them, in "brief".
- When decided, say in one line what it will be and tell the user to press Plan the scenes on the card (the card then shows the scenes; they press Make graphic video when happy with them), then the block, exactly like this (valid JSON, on its own lines, nothing after it):
<graphic-plan>{"short": "the Short's id from SHORTS MADE", "layout": "split" | "inset" | "custom" | "cutout" | "graphics", "place": "Top right" | "Top left" | "Middle" | "Bottom right" | "Bottom left" | "Bottom middle" | "", "size": "small" | "medium" | "large" | "", "shape": "rounded" | "circle" | "square" | "wide" | "tall" | "", "zoom": 1, "follow": true, "edge": true, "strap": true, "opener": true, "closer": true, "speakers": false, "brief": ""}</graphic-plan>
("place", "size", "shape", "zoom", "follow", "edge" only for "custom" or "cutout" (no shape or edge for "cutout"), else "" / leave out; "brief": the user's own prompt for the slides, or "" for the app's default).
- Its shape is the Short's (9:16 or 16:9). It is kept in the Graphic video tab, where its scenes can be changed and it can be made again. You cannot make it yourself: the user's button does that.`;

function material(p, srcId) {
  const sources = Array.isArray(p.sources) && p.sources.length ? p.sources : [p];
  const src = sources.find((s) => s.id === srcId) || sources[0];
  const cues = parseSrt(src?.srtText || p.srtText || "");
  const s = p.agenda?.session || {};
  const people = (s.people || []).map((x) => `- ${x.name}${x.role === "moderator" ? " (moderator)" : ""}${x.title ? `, ${x.title}` : ""}${x.org ? `, ${x.org}` : ""}`);
  const quotes = signalList(p).map((q, i) => `- S${i + 1} [${q.kind || "signal"}] "${q.text}"${q.speaker ? ` (${q.speaker})` : ""}`);
  const lines = [
    "SESSION",
    `Title: ${s.title || p.gftn?.sessionTitle || p.title || ""}`,
    p.agenda?.event?.title || p.gftn?.eventTitle ? `Programme: ${p.agenda?.event?.title || p.gftn?.eventTitle}` : "",
    s.date ? `Date: ${s.date}${s.start ? ` ${s.start}` : ""}` : "",
    s.stage || s.hall ? `Stage: ${[s.stage, s.hall].filter(Boolean).join(", ")}` : "",
    s.topics?.length || p.gftn?.topics?.length ? `Topics: ${(s.topics?.length ? s.topics : p.gftn.topics).map((t) => t.name || t.title || t).join(", ")}` : "",
    p.gftn?.summary ? `GFTN summary: ${p.gftn.summary}` : "",
    "",
    "SPEAKERS",
    ...(people.length ? people : ["(not listed)"]),
    "",
    "SIGNALS (quotes picked for videos, numbered; kind is bold, fresh or insightful)",
    ...(quotes.length ? quotes : ["(none yet)"]),
    "",
    "SHORTS MADE (newest first; a graphic video is made from one of these)",
    ...((p.renders || []).length ? [...p.renders].reverse().map((r) => `- id ${r.id}: "${r.title || "Short"}" ${r.aspect || ""}, ${Math.round(r.duration || 0)} s`) : ["(none yet: make a Short first)"]),
    "",
    "CHAPTERS (saved)",
    ...(p.chapters?.length ? p.chapters.map((c, i) => `- C${i + 1} [${clock(c.start)}–${clock(c.end)}] ${c.title}${c.about ? `: ${c.about}` : ""}`) : ["(none yet: new chapters replace nothing)"]),
    "",
    `TRANSCRIPT${src?.name ? ` of ${src.name}` : ""} (${cues.length} lines, [time] text)`,
    ...(cues.length ? cues.map((c) => `[${clock(c.start)}] ${c.text.replace(/\s+/g, " ").trim()}`) : ["(no transcript)"]),
  ];
  return lines.filter((l, i) => l !== "" || lines[i - 1] !== "").join("\n");
}

function prompt(p, srcId, messages) {
  const chat = messages.slice(-20).map((m) => `${m.role === "assistant" ? "ASSISTANT" : "USER"}: ${String(m.text || "").slice(0, 8000)}`);
  return `${material(p, srcId)}\n\nCONVERSATION SO FAR\n${chat.join("\n\n")}\n\nWrite the ASSISTANT's next reply to the last USER message. Reply with the answer only.`;
}

// POST body: { messages: [{ role: "user"|"assistant", text }], src?, provider? ("claude" | "grok"), model? }
export async function streamChat(p, body, res) {
  const messages = (Array.isArray(body?.messages) ? body.messages : []).filter((m) => m && typeof m.text === "string" && m.text.trim());
  if (!messages.length || messages[messages.length - 1].role !== "user") return res.status(400).json({ error: "Ask a question first." });
  const pv = PROVIDERS[body?.provider || "claude"];
  if (!pv) return res.status(400).json({ error: `Unknown AI "${body.provider}".` });
  const bin = which(pv.bin);
  if (!bin) return res.status(503).json({ error: `${pv.label} CLI is not installed on this computer (command "${pv.bin}" not found).` });
  const model = String(body?.model || "");
  if (!(await pv.models()).some((m) => m.id === model)) return res.status(400).json({ error: `${pv.label} has no model "${model}".` });

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clipforge-chat-"));
  const file = path.join(dir, "prompt.txt");
  const text = prompt(p, body.src, messages);
  if (!pv.stdin) await fs.writeFile(file, text);
  const cp = spawn(bin, pv.args(model, file), { cwd: dir, env: cleanEnv(), stdio: ["pipe", "pipe", "pipe"] });
  // the temp folder goes when the CLI has exited, however the answer ended
  const tidy = () => fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  cp.on("close", tidy);
  cp.on("error", tidy);
  let started = false, ended = false, buf = "", err = "", final = "";
  const begin = () => {
    if (started) return;
    started = true;
    res.status(200).set({ "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
    res.flushHeaders?.();
  };
  const finish = (fail) => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    if (!started) {
      if (fail) return res.status(502).json({ error: fail });
      begin();
      if (final) res.write(final);
    } else if (fail) res.write(`\n\n[${fail}]`);
    res.end();
  };
  const timer = setTimeout(() => (cp.kill("SIGTERM"), finish("The answer took too long and was stopped.")), TIMEOUT_MS);
  // the reader left (Stop, or another page): end the run
  res.on("close", () => !ended && (cp.kill("SIGTERM"), (ended = true), clearTimeout(timer)));

  cp.stdout.on("data", (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      let j;
      try {
        j = JSON.parse(line);
      } catch {
        continue;
      }
      const got = pv.read(j);
      if (got?.text && !ended) {
        begin();
        res.write(got.text);
      }
      if (got?.error) err = err || got.error;
      if (got?.final != null) final = got.final;
    }
  });
  cp.stderr.on("data", (d) => (err += d));
  cp.on("error", (e) => finish(e.message));
  cp.on("close", (code) => {
    const why = err.trim().split("\n").pop()?.slice(0, 300);
    if (code === 0 && (started || final) && !err) return finish("");
    if (err && !/\n/.test(err.trim())) return finish(err.trim().slice(0, 300));
    finish(why || (code === 0 ? "The AI gave no answer." : `Claude Code stopped (code ${code}).`));
  });
  cp.stdin.end(pv.stdin ? text : "");
}
