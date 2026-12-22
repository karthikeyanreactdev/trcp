// Session thumbnails. GFTN keeps them in storage that refuses public reads, so the browser can't
// show its links. We take one frame of the session's own video instead (the downloaded copy when
// there is one, else GFTN's signed replay link the signed-in browser hands us) and keep it as
// workspace/gftn-thumbs/<videoId>.jpg.
import fs from "node:fs";
import path from "node:path";
import { run } from "./ffmpeg.js";

const safeId = (v) => String(v || "").replace(/[^\w-]/g, "").slice(0, 40);
// only GFTN's own storage, never any other address
const GFTN_FILE = /^https:\/\/[a-z0-9-]+\.blob\.core\.windows\.net\//i;

export function mountGftnThumbs(app, { root, uploads, chapterRoute }) {
  fs.mkdirSync(root, { recursive: true });
  const fileOf = (vid) => path.join(root, `${vid}.jpg`);
  const busy = new Map(); // videoId → the frame being taken

  app.get("/api/gftn/thumbs/:vid", (req, res) => {
    const f = fileOf(safeId(req.params.vid));
    if (!safeId(req.params.vid) || !fs.existsSync(f)) return res.status(404).end();
    res.set("Cache-Control", "private, max-age=604800");
    res.sendFile(f);
  });

  // { url? } → { url: "/api/gftn/thumbs/<vid>" }
  app.post("/api/gftn/thumbs/:vid", chapterRoute(async (req) => {
    const vid = safeId(req.params.vid);
    if (!vid) throw new Error("Which video?");
    const out = fileOf(vid);
    const done = { url: `/api/gftn/thumbs/${vid}` };
    if (fs.existsSync(out)) return done;
    const local = path.join(uploads, `gftn-${vid}.mp4`);
    const from = fs.existsSync(local) ? local : String(req.body?.url || "");
    if (from !== local && !GFTN_FILE.test(from)) throw new Error("No video to take the picture from.");
    if (!busy.has(vid)) {
      const tmp = `${out}.${process.pid}.tmp.jpg`;
      busy.set(vid, (async () => {
        // a little way in, past titles and black frames; seeking first keeps it to a few ranges
        for (const at of ["75", "20", "2"]) {
          try {
            await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-ss", at, "-i", from, "-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "4", tmp]);
            if (fs.existsSync(tmp) && fs.statSync(tmp).size > 2000) return fs.renameSync(tmp, out);
          } catch {}
        }
        fs.rmSync(tmp, { force: true });
        throw new Error("Couldn't take a picture from this video.");
      })().finally(() => busy.delete(vid)));
    }
    await busy.get(vid);
    return done;
  }));
}
