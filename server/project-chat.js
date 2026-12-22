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

const RULES = `You are the assistant inside ClipForge Studio, a tool that turns GFTN programme session replays into short videos (Shorts and Signals).
You help the user understand and use ONE session, described below: its details, speakers, the Signals (quotes picked for videos) and the full transcript with times.

How to answer:
- Answer from the session material. If something is not in it, say so plainly; do not invent quotes, numbers or names.
- When you refer to a moment, give its time in square brackets exactly as the transcript writes it, e.g. [12:31]. The app turns these into buttons that play the video there.
- Quote speakers word for word only when the words are in the transcript. Name who said it when the transcript or the speaker list makes it clear; say when it is not clear.
- Write in the language the user writes in (for example Tamil or English).
- Be concise and readable: short paragraphs, "- " bullets when listing, **bold** for key words. No headings bigger than a bold line, no tables, no code blocks.
- You cannot change the project, render videos or browse the web; if asked, say what the user can do in the app instead.`;

function material(p, srcId) {
  const sources = Array.isArray(p.sources) && p.sources.length ? p.sources : [p];
  const src = sources.find((s) => s.id === srcId) || sources[0];
  const cues = parseSrt(src?.srtText || p.srtText || "");
  const s = p.agenda?.session || {};
  const people = (s.people || []).map((x) => `- ${x.name}${x.role === "moderator" ? " (moderator)" : ""}${x.title ? `, ${x.title}` : ""}${x.org ? `, ${x.org}` : ""}`);
  const quotes = (p.short?.quotes || []).map((q) => `- [${q.kind || "signal"}] "${q.text}"${q.speaker ? ` (${q.speaker})` : ""}`);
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
    "SIGNALS (quotes picked for videos; kind is bold, fresh or insightful)",
    ...(quotes.length ? quotes : ["(none yet)"]),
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
