// Sign-in status for the AI command-line tools, and a way to start their sign-in from the app.
// Sign-in itself always happens in the tool's own browser page or Terminal window: the app
// never sees passwords or tokens.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cleanEnv, which } from "./cli.js";

function run(bin, args, timeout = 15000) {
  return new Promise((resolve) => {
    execFile(bin, args, { env: cleanEnv(), timeout }, (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || stderr || "") }));
  });
}

// API keys pasted in the app (only Gemini for now). Saved in the app's own workspace folder,
// which git ignores, readable only by this Mac user, and never sent back to the browser.
const KEY_NAMES = { "gemini-cli": "GEMINI_API_KEY" };
let keyFile = null;

export function initKeys(workspaceDir) {
  keyFile = path.join(workspaceDir, "keys.json");
  for (const [name, value] of Object.entries(readKeys())) {
    if (!process.env[name] && value) process.env[name] = value;
  }
}

function readKeys() {
  try {
    return JSON.parse(fs.readFileSync(keyFile, "utf8"));
  } catch {
    return {};
  }
}

export function saveKey(engine, key) {
  const name = KEY_NAMES[engine];
  if (!name) throw new Error("This tool doesn't use an API key.");
  const value = String(key || "").trim();
  const keys = readKeys();
  if (value) {
    if (!/^[\w.-]{20,200}$/.test(value)) throw new Error("That doesn't look like an API key.");
    keys[name] = value;
    process.env[name] = value;
  } else {
    delete keys[name];
    delete process.env[name];
  }
  fs.mkdirSync(path.dirname(keyFile), { recursive: true });
  fs.writeFileSync(keyFile, JSON.stringify(keys, null, 2), { mode: 0o600 });
  fs.chmodSync(keyFile, 0o600);
}

export async function aiStatus() {
  const claudeBin = which("claude");
  let claude = { installed: !!claudeBin, signedIn: false };
  if (claudeBin) {
    const r = await run(claudeBin, ["auth", "status", "--json"]);
    try {
      const j = JSON.parse(r.out);
      claude = { installed: true, signedIn: !!j.loggedIn, detail: j.loggedIn ? j.authMethod : "Not signed in" };
    } catch {
      claude.detail = "Could not read status (update with: claude update)";
    }
  }

  const grokBin = which("grok");
  const grokAuth = path.join(process.env.GROK_HOME || path.join(os.homedir(), ".grok"), "auth.json");
  let grokSigned = false;
  try {
    // Only checks that a sign-in is saved; the token itself is never read into the app.
    grokSigned = Object.keys(JSON.parse(fs.readFileSync(grokAuth, "utf8"))).length > 0;
  } catch {
    grokSigned = false;
  }
  const grok = { installed: !!grokBin, signedIn: grokSigned, detail: grokSigned ? "Signed in" : "Not signed in" };

  const gemini = {
    installed: !!which("gemini"),
    signedIn: !!process.env.GEMINI_API_KEY,
    detail: process.env.GEMINI_API_KEY
      ? readKeys().GEMINI_API_KEY === process.env.GEMINI_API_KEY ? "API key saved" : "Using GEMINI_API_KEY"
      : "Google ended free personal sign-in for Gemini CLI; it needs a GEMINI_API_KEY",
    noLogin: true,
    keyEntry: true,
    savedKey: !!readKeys().GEMINI_API_KEY,
  };
  const codexBin = which("codex");
  let codex = { installed: !!codexBin, signedIn: false, detail: "Not signed in" };
  if (codexBin) {
    // "codex login status" prints e.g. "Logged in using ChatGPT" or "Not logged in".
    const r = await run(codexBin, ["login", "status"]);
    const line = r.out.trim().split("\n").pop() || "";
    codex = { installed: true, signedIn: r.ok && /logged in/i.test(line) && !/not logged in/i.test(line), detail: line || "Not signed in" };
  }

  return { "claude-cli": claude, "grok-cli": grok, "codex-cli": codex, "gemini-cli": gemini };
}

const LOGIN = {
  "codex-cli": { bin: "codex", args: "login", title: "Codex (ChatGPT) sign-in" },
  "claude-cli": { bin: "claude", args: "auth login", title: "Claude sign-in" },
  "grok-cli": { bin: "grok", args: "login", title: "Grok sign-in" },
};

// Opens a Terminal window running the tool's own sign-in command (it opens the browser).
export function startLogin(engine) {
  const def = LOGIN[engine];
  if (!def) throw new Error("This tool has no sign-in from the app.");
  const bin = which(def.bin);
  if (!bin) throw new Error(`${def.bin} is not installed.`);
  if (process.platform !== "darwin") throw new Error(`Run "${def.bin} ${def.args}" in a terminal.`);
  const file = path.join(os.tmpdir(), `tamil-recap-${def.bin}-login.command`);
  fs.writeFileSync(
    file,
    `#!/bin/zsh
clear
echo "${def.title} for Tamil Recap Studio"
echo "Finish the sign-in in the browser page that opens."
echo
unset CLAUDECODE CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_SSE_PORT
"${bin}" ${def.args}
echo
echo "Done. Close this window and go back to the app."
`,
    { mode: 0o755 }
  );
  spawn("open", [file], { detached: true, stdio: "ignore" }).unref();
}
