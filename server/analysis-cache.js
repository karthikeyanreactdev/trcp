// Saved analysis: faces, voices and camera cuts are worked out once per video and question, then
// read back from disk (workspace/analysis/<kind>-<hash>.json). A render in two shapes, or a
// render again after a caption change, no longer looks at every face and voice again.
//
// The key holds the video (path, size, time), the exact question (clips, options) and the code
// that answers it (the script's own bytes), so a changed video or a changed finder never gets an
// old answer. Failures are not saved.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

const sha = (s) => crypto.createHash("sha1").update(s).digest("hex");

const fileStamp = (f) => {
  try {
    const st = fs.statSync(f);
    return `${f}|${st.size}|${Math.round(st.mtimeMs)}`;
  } catch {
    return `${f}|missing`;
  }
};
const codeStamps = new Map();
const codeStamp = (f) => {
  if (!codeStamps.has(f)) {
    try {
      codeStamps.set(f, sha(fs.readFileSync(f)));
    } catch {
      codeStamps.set(f, "none");
    }
  }
  return codeStamps.get(f);
};

export function cacheDir() {
  return path.join(process.env.WORKSPACE_DIR || path.join(path.dirname(new URL(import.meta.url).pathname), "..", "workspace"), "analysis");
}

// The answer to `question` about `video` by `code` (a script file, or "" for in-process work):
// from disk when it was worked out before, else fn() and saved.
export async function cached(kind, { video, question, code = "" }, fn) {
  const key = sha(JSON.stringify([kind, fileStamp(video), question, code ? codeStamp(code) : "", 1]));
  const file = path.join(cacheDir(), `${kind}-${key.slice(0, 20)}.json`);
  try {
    return { value: JSON.parse(await fsp.readFile(file, "utf8")), hit: true };
  } catch {}
  const value = await fn();
  if (value !== null && value !== undefined) {
    await fsp.mkdir(cacheDir(), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(value));
    await fsp.rename(tmp, file);
  }
  return { value, hit: false };
}
