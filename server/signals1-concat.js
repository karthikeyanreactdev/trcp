// ---------- Signals v1 · Concat (the free, open-source video editor) ----------
// Concat runs headless as an MCP server over stdio (`concat --mcp headless`, newline-delimited
// JSON-RPC 2.0): no window, no token, no settings. The app uses it to build an editable Concat
// project from a Graphic video (graphics, the speaker's video, captions on their own lanes), then
// opens that project in the Concat window (`concat --project <folder>`). Everything stays offline.
import fs from "node:fs";
import { spawn } from "node:child_process";
import { track } from "./jobctx.js";

const CANDIDATES = [process.env.CONCAT_BIN, "/Applications/Concat.app/Contents/MacOS/concat", `${process.env.HOME}/Applications/Concat.app/Contents/MacOS/concat`].filter(Boolean);
export const concatBin = () => CANDIDATES.find((f) => fs.existsSync(f)) || "";

// One headless Concat; call(tool, args) → the tool's result (parsed JSON when it is JSON).
export async function concatSession({ log = () => {} } = {}) {
  const bin = concatBin();
  if (!bin) throw new Error("Concat isn't installed. Get it from concatapp.com (free), put it in Applications, then try again.");
  const pr = track(spawn(bin, ["--mcp", "headless"], { stdio: ["pipe", "pipe", "pipe"] }));
  let buf = "", next = 1, err = "";
  const waiting = new Map();
  pr.stdout.on("data", (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      const w = waiting.get(m.id);
      if (w) { waiting.delete(m.id); w(m); }
    }
  });
  pr.stderr.on("data", (d) => (err = (err + d.toString()).slice(-4000)));
  const dead = new Promise((_, reject) => pr.on("close", (code) => reject(new Error(`Concat stopped (${code}). ${err.trim().split("\n").slice(-2).join(" ")}`))));
  dead.catch(() => {});
  const rpc = (method, params = {}) => {
    const id = next++;
    const got = new Promise((resolve) => waiting.set(id, resolve));
    pr.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    return Promise.race([got, dead]);
  };
  const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "tamil-recap-studio", version: "1" } });
  if (init.error) throw new Error(`Concat: ${init.error.message}`);
  pr.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  async function call(name, args = {}) {
    const m = await rpc("tools/call", { name, arguments: args });
    if (m.error) throw new Error(`Concat ${name}: ${m.error.message}`);
    const r = m.result || {};
    const text = (r.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
    if (r.isError) throw new Error(`Concat ${name}: ${text.slice(0, 300)}`);
    if (r.structuredContent) return { ...r.structuredContent, content: r.content };
    try { return JSON.parse(text); } catch { return { text, content: r.content }; }
  }
  const close = () => { try { pr.stdin.end(); } catch {} setTimeout(() => pr.kill(), 3000).unref?.(); };
  return { call, close };
}
