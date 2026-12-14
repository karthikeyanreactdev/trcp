// Rendered pieces kept between renders (workspace/piece-cache/): a clip cut, framed and mixed the
// same way as before is read back instead of cut again, so a render after a caption, card or
// music change only cuts what changed. The key holds every input of the piece (the video's
// stamp, times, track, gains, voice-over bytes, the render code), so a changed input never gets
// an old piece. The oldest pieces go when the folder passes its size limit.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

const sha = (s) => crypto.createHash("sha1").update(s).digest("hex");

export function pieceDir() {
  return path.join(process.env.WORKSPACE_DIR || path.join(path.dirname(new URL(import.meta.url).pathname), "..", "workspace"), "piece-cache");
}

export function fileStamp(f) {
  try {
    const st = fs.statSync(f);
    return `${f}|${st.size}|${Math.round(st.mtimeMs)}`;
  } catch {
    return `${f}|missing`;
  }
}

// a file's bytes (voice-overs are made again in each render's own folder: same words, same bytes)
export async function fileHash(f) {
  try {
    return sha(await fsp.readFile(f));
  } catch {
    return "missing";
  }
}

const codeStamps = new Map();
export function codeStamp(...files) {
  const k = files.join("|");
  if (!codeStamps.has(k)) codeStamps.set(k, sha(files.map((f) => (fs.existsSync(f) ? fs.readFileSync(f) : "")).join("\0")));
  return codeStamps.get(k);
}

// The piece for `key` (any JSON): from the cache when made before, else made by make(out).
export async function cachedPiece(kind, key, make, ext = ".mkv") {
  const file = path.join(pieceDir(), `${kind}-${sha(JSON.stringify([kind, key, 1])).slice(0, 24)}${ext}`);
  if (fs.existsSync(file)) {
    const now = new Date();
    await fsp.utimes(file, now, now).catch(() => {});
    return { file, hit: true };
  }
  await fsp.mkdir(pieceDir(), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}${ext}`;
  try {
    await make(tmp);
    await fsp.rename(tmp, file);
  } finally {
    await fsp.rm(tmp, { force: true });
  }
  return { file, hit: false };
}

// Oldest pieces out until the folder is under `maxBytes` (default 4 GB, env PIECE_CACHE_GB).
export async function prunePieces(maxBytes = (Number(process.env.PIECE_CACHE_GB) || 4) * 1e9, keep = new Set()) {
  let list;
  try {
    list = await Promise.all((await fsp.readdir(pieceDir())).map(async (n) => {
      const f = path.join(pieceDir(), n);
      const st = await fsp.stat(f);
      return { f, size: st.size, t: st.mtimeMs };
    }));
  } catch {
    return 0;
  }
  let total = list.reduce((a, x) => a + x.size, 0);
  let gone = 0;
  for (const x of list.sort((a, b) => a.t - b.t)) {
    if (total <= maxBytes) break;
    if (keep.has(x.f)) continue;
    await fsp.rm(x.f, { force: true });
    total -= x.size;
    gone += 1;
  }
  return gone;
}
