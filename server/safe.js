// Small guards shared by the server: numbers and choices from a request, file names inside a
// project folder, and the JSON an AI writes (code fences, trailing commas).
import path from "node:path";

// A number from a request, kept inside [lo, hi]; `def` when it is missing or not a number.
export function num(v, def, lo = -Infinity, hi = Infinity) {
  const n = Number(v);
  if (v === null || v === undefined || v === "" || !Number.isFinite(n)) return def;
  return Math.max(lo, Math.min(hi, n));
}

// One of the allowed values, else the default.
export function oneOf(v, allowed, def) {
  return allowed.includes(v) ? v : def;
}

// A file name stored in a project ("assets/logo-ab12.png"): relative, no "..", no leading "/".
export function assetRef(v, max = 200) {
  const parts = String(v || "")
    .replace(/\\/g, "/")
    .split("/")
    .filter((s) => s && s !== "." && s !== "..");
  return parts.join("/").slice(0, max);
}

// The full path of `rel` inside `dir`, or "" when it would point outside it.
export function inside(dir, rel) {
  if (!rel) return "";
  const base = path.resolve(dir);
  const full = path.resolve(base, String(rel));
  return full === base || full.startsWith(base + path.sep) ? full : "";
}

// Drop commas right before } or ], but only outside strings (a comma inside a quoted text stays).
export function stripTrailingCommas(s) {
  let out = "";
  let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      out += c;
      if (c === "\\") {
        out += s[i + 1] ?? "";
        i++;
      } else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') {
      inStr = true;
      out += c;
      continue;
    }
    if (c === ",") {
      let j = i + 1;
      while (j < s.length && /\s/.test(s[j])) j++;
      if (s[j] === "}" || s[j] === "]") continue;
    }
    out += c;
  }
  return out;
}

// The JSON object in an AI's reply: code fences removed, from the first "{" to the last "}".
// Throws `emptyMessage` when there is no object at all.
export function parseLooseJson(text, emptyMessage = "The AI's reply had no JSON in it. Try again.") {
  const body = String(text || "").replace(/```(?:json)?/g, "");
  const a = body.indexOf("{");
  const b = body.lastIndexOf("}");
  if (a === -1 || b <= a) throw new Error(emptyMessage);
  const raw = body.slice(a, b + 1);
  try {
    return JSON.parse(raw);
  } catch {
    return JSON.parse(stripTrailingCommas(raw));
  }
}

// Requests from a web page on another site (or a DNS-rebound name) are refused: the API reads
// and writes local files, so only this app's own pages may call it.
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
export function isLocalHost(hostHeader) {
  if (!hostHeader) return true; // e.g. curl without a Host header
  const h = String(hostHeader).toLowerCase();
  const name = h.startsWith("[") ? h.slice(0, h.indexOf("]") + 1) : h.split(":")[0];
  return LOCAL_HOSTS.has(name) || name.endsWith(".localhost");
}
export function localOnly(req, res, next) {
  if (!isLocalHost(req.headers.host)) return res.status(403).json({ error: "This server only answers on localhost." });
  const origin = req.headers.origin;
  if (origin && origin !== "null") {
    let host = "";
    try {
      host = new URL(origin).host;
    } catch {}
    if (!isLocalHost(host)) return res.status(403).json({ error: "Requests from other sites are not allowed." });
  }
  next();
}

// JSON.parse, and on failure once more without trailing commas (outside strings).
export function parseJsonText(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return JSON.parse(stripTrailingCommas(raw));
  }
}
