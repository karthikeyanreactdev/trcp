// Runs the script prompt through an AI command-line tool you are already signed in to
// (Claude Code, Gemini CLI, Grok CLI) - no API key needed.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const TIMEOUT_MS = 20 * 60 * 1000;

export const ENGINES = {
  "claude-cli": { label: "Claude Code CLI", bin: "claude" },
  "gemini-cli": { label: "Gemini CLI", bin: "gemini" },
  "grok-cli": { label: "Grok CLI", bin: "grok" },
  "codex-cli": { label: "Codex CLI", bin: "codex" },
};

export function which(bin) {
  try {
    return execFileSync("/bin/sh", ["-lc", `command -v ${bin}`], { encoding: "utf8" }).trim() || null;
  } catch {
    return null;
  }
}

export function availableEngines() {
  return Object.entries(ENGINES).map(([id, e]) => ({ id, label: e.label, installed: !!which(e.bin) }));
}

// Each CLI's one-shot (headless) invocation. The prompt goes in through stdin or a file,
// because a full movie's subtitles are too long for a command-line argument.
// Grok CLI is a coding agent: left alone it writes the answer into files and edits them for
// many turns. One turn (a few more with web search), no files or commands, JSON schema output.
const GROK_RULES =
  "You are answering a writing request, not doing a coding task. Do not create, read or edit files, do not run commands, do not use subagents. Put the complete answer directly in your reply.";

// Every Grok tool except web search/fetch: without them it can only answer in the reply.
export const GROK_NO_TOOLS = [
  "read_file", "write", "search_replace", "run_terminal_command", "grep", "list_dir", "todo_write",
  "get_command_or_subagent_output", "kill_command_or_subagent", "monitor", "ask_user_question",
  "search_tool", "image_gen", "image_edit", "reference_to_video",
].join(",");

function command(engine, promptFile, { web, schema, dir, maxTurns }) {
  switch (engine) {
    case "codex-cli":
      // Headless Codex: prompt on stdin, read-only sandbox (it can't change any files),
      // JSON schema for the answer, and only the final message written to a file.
      return {
        bin: "codex",
        args: [
          ...(web ? ["--search"] : []),
          "exec",
          "--skip-git-repo-check",
          "--sandbox", "read-only",
          "--ephemeral",
          "--color", "never",
          ...(schema ? ["--output-schema", path.join(dir, "schema.json")] : []),
          "-o", path.join(dir, "answer.txt"),
          "-",
        ],
        stdinFile: promptFile,
        outFile: path.join(dir, "answer.txt"),
      };
    case "claude-cli":
      return {
        bin: "claude",
        args: ["-p", "--output-format", "text", "--tools", web ? "WebSearch,WebFetch" : "", ...(web ? ["--allowedTools", "WebSearch WebFetch"] : [])],
        stdinFile: promptFile,
      };
    case "gemini-cli":
      return {
        bin: "gemini",
        args: ["-p", "Follow all the instructions above and reply with only the JSON.", "-o", "text"],
        stdinFile: promptFile,
      };
    case "grok-cli":
      return {
        bin: "grok",
        args: [
          "--prompt-file", promptFile,
          "--output-format", "plain",
          "--max-turns", String(maxTurns || (web ? 16 : 6)),
          "--disallowed-tools", GROK_NO_TOOLS,
          "--no-subagents",
          "--no-plan",
          "--rules", GROK_RULES,
          ...(schema ? ["--json-schema", JSON.stringify(schema)] : []),
          ...(web ? [] : ["--disable-web-search"]),
        ],
      };
    default:
      throw new Error(`Unknown engine ${engine}`);
  }
}

// Remove variables that would make a nested CLI think it runs inside another agent session.
export function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k === "CLAUDECODE" || k.startsWith("CLAUDE_CODE_") || k === "CLAUDE_AGENT_SDK_VERSION") delete env[k];
  }
  return env;
}

// After a web search Grok's answer can hold several JSON objects back to back: a placeholder
// written before searching, then the real answer. Keep the last one that parses.
export function lastJson(text) {
  const found = [];
  let depth = 0, start = -1, inStr = false, esc = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "{") {
      if (depth++ === 0) start = i;
    } else if (c === "}" && depth > 0 && --depth === 0) {
      found.push(text.slice(start, i + 1));
    }
  }
  for (let i = found.length - 1; i >= 0; i--) {
    try {
      JSON.parse(found[i]);
      return found[i];
    } catch {
      /* try the one before */
    }
  }
  return text;
}

// Grok stops with "max turns reached" when it keeps searching the web (common for new or
// little-known movies). With retryPrompt, it gets one more try without web search.
export async function runCli(engine, prompt, opts = {}) {
  const { log = () => {}, retryPrompt = null, onTick = null } = opts;
  const started = Date.now();
  const ticker = onTick ? setInterval(() => onTick(Math.round((Date.now() - started) / 1000)), 2000) : null;
  try {
    try {
      return await runOnce(engine, prompt, opts);
    } catch (e) {
      if (!/max turns/i.test(e.message)) throw e;
      log(`${ENGINES[engine].label} ran out of turns${opts.web ? " while searching the web" : ""}. Trying once more${opts.web ? " without web search" : ""}, with more turns...`);
      return await runOnce(engine, retryPrompt || prompt, { ...opts, web: false, maxTurns: 10 });
    }
  } finally {
    if (ticker) clearInterval(ticker);
  }
}

async function runOnce(engine, prompt, { web = false, log = () => {}, schema = null, maxTurns = null } = {}) {
  const def = ENGINES[engine];
  if (!def) throw new Error(`Unknown engine ${engine}`);
  if (!which(def.bin)) throw new Error(`${def.label} is not installed (command "${def.bin}" not found).`);

  // Run in an empty folder so the CLI doesn't pick up project files or instructions.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tamil-recap-"));
  const promptFile = path.join(dir, "prompt.txt");
  await fs.writeFile(promptFile, prompt);
  if (schema) await fs.writeFile(path.join(dir, "schema.json"), JSON.stringify(schema));
  const { bin, args, stdinFile, outFile } = command(engine, promptFile, { web, schema, dir, maxTurns });
  log(`Running ${def.label} (this can take a few minutes for a full movie)...`);

  try {
    return await new Promise((resolve, reject) => {
      // Gemini CLI won't run headless in a folder it hasn't been told to trust. This folder is
      // the empty temp folder made above (only the prompt is in it), so trusting it is safe.
      const env = engine === "gemini-cli" ? { ...cleanEnv(), GEMINI_CLI_TRUST_WORKSPACE: "true" } : cleanEnv();
      const p = spawn(which(bin), args, { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let err = "";
      const timer = setTimeout(() => {
        p.kill("SIGTERM");
        reject(new Error(`${def.label} took longer than ${TIMEOUT_MS / 60000} minutes.`));
      }, TIMEOUT_MS);
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (err += d));
      p.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      p.on("close", async (code) => {
        clearTimeout(timer);
        // Codex prints its progress to the terminal and writes only the answer to a file.
        if (code === 0 && outFile) {
          const answer = await fs.readFile(outFile, "utf8").catch(() => "");
          if (answer.trim()) return resolve(lastJson(answer));
        }
        if (code === 0 && out.trim() && !outFile) {
          // Grok with --json-schema prints an envelope: {"text": "<the JSON answer>", "usage": ...}.
          try {
            const env = JSON.parse(out);
            if (env && typeof env.text === "string" && env.text.trim()) return resolve(lastJson(env.text));
          } catch {
            /* plain text answer */
          }
          return resolve(out);
        }
        const msg = (err || out).trim().split("\n").slice(-6).join("\n");
        // Only suggest signing in when the error is about sign-in.
        const authHint = /log ?in|sign(ed)? ?in|auth|credential|unauthori[sz]ed|401/i.test(msg)
          ? ` Make sure you are signed in (Sign in button in step 2).`
          : "";
        reject(new Error(`${def.label} failed (exit ${code}). ${msg || "No output."}${authHint}`));
      });
      if (stdinFile) {
        fs.readFile(stdinFile).then((buf) => p.stdin.end(buf), reject);
      } else {
        p.stdin.end();
      }
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
