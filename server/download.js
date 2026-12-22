// Download a movie from a link into the app's uploads folder, with progress.
// Works with direct links to a video file, and with Google Drive and Dropbox share links
// (rewritten to their download form). Web pages (YouTube, streaming sites) are refused.
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { probe } from "./ffmpeg.js";
import { STOPPED, stopSignal } from "./jobctx.js";

const VIDEO_EXT = /\.(mp4|mkv|mov|avi|webm|m4v|ts|mpg|mpeg|wmv|flv)$/i;
const TYPE_EXT = { "video/mp4": ".mp4", "video/x-matroska": ".mkv", "video/quicktime": ".mov", "video/webm": ".webm", "video/x-msvideo": ".avi", "video/mp2t": ".ts" };

export function directLink(raw) {
  let u;
  try {
    u = new URL(String(raw).trim());
  } catch {
    throw new Error("That isn't a web link. Paste a link starting with http:// or https://.");
  }
  if (!/^https?:$/.test(u.protocol)) throw new Error("Only http:// and https:// links can be downloaded.");
  // Google Drive: /file/d/<id>/view or ?id=<id> → the direct download URL (confirm=t skips the virus-scan page).
  const drive = u.hostname.endsWith("drive.google.com") && (u.pathname.match(/\/file\/d\/([^/]+)/)?.[1] || u.searchParams.get("id"));
  if (drive) return `https://drive.usercontent.google.com/download?id=${drive}&export=download&confirm=t`;
  // Dropbox: dl=0 shows a page, dl=1 sends the file.
  if (/(^|\.)dropbox\.com$/.test(u.hostname)) {
    u.searchParams.set("dl", "1");
    return u.toString();
  }
  return u.toString();
}

function fileName(res, url) {
  const cd = res.headers.get("content-disposition") || "";
  let name = decodeURIComponent(cd.match(/filename\*=UTF-8''([^;]+)/i)?.[1] || cd.match(/filename="?([^";]+)"?/i)?.[1] || "");
  if (!name) name = decodeURIComponent(path.basename(new URL(url).pathname)) || "movie";
  const type = (res.headers.get("content-type") || "").split(";")[0].trim();
  if (!VIDEO_EXT.test(name)) name += TYPE_EXT[type] || ".mp4";
  return name.replace(/[^\w.\-]+/g, "_").slice(-120);
}

const mb = (n) => `${(n / 1048576).toFixed(n > 1073741824 ? 0 : 1)} MB`;

export async function downloadMovie(link, uploadsDir, update) {
  const url = directLink(link);
  // The same link downloaded before? Use that copy.
  const index = path.join(uploadsDir, ".links.json");
  let links = {};
  try {
    links = JSON.parse(fs.readFileSync(index, "utf8"));
  } catch {}
  const known = links[link] && path.join(uploadsDir, links[link]);
  if (known && fs.existsSync(known)) {
    update({ step: "Already downloaded, using that copy", progress: 1 });
    return { path: known, name: links[link].replace(/^\d+_/, ""), ...(await probe(known)) };
  }

  update({ step: "Connecting…", progress: 0 });
  const signal = stopSignal(); // Stop cuts the download off at once
  const res = await fetch(url, { signal, redirect: "follow", headers: { "User-Agent": "Mozilla/5.0 (Macintosh) TamilRecapStudio" } });
  if (!res.ok) throw new Error(`The link answered ${res.status} ${res.statusText}. Check it opens in a browser without signing in.`);
  const type = (res.headers.get("content-type") || "").toLowerCase();
  if (type.startsWith("text/html")) {
    res.body?.cancel();
    throw new Error(
      "That link opens a web page, not a video file. Use a direct link to the file (often ending in .mp4 or .mkv), a Google Drive or Dropbox share link set to \"anyone with the link\", or download it first and choose the file. YouTube and streaming-site pages aren't supported.",
    );
  }
  const total = Number(res.headers.get("content-length")) || 0;
  const name = fileName(res, url);
  const out = path.join(uploadsDir, `${Date.now()}_${name}`);
  const part = `${out}.part`;

  let got = 0;
  let last = 0;
  const t0 = Date.now();
  const body = Readable.fromWeb(res.body);
  body.on("data", (c) => {
    got += c.length;
    const now = Date.now();
    if (now - last < 700) return;
    last = now;
    const speed = got / ((now - t0) / 1000);
    const left = total && speed ? (total - got) / speed : 0;
    const eta = left ? ` · ${left >= 90 ? `${Math.round(left / 60)} min` : `${Math.round(left)} s`} left` : "";
    try {
      update({ step: `Downloading ${mb(got)}${total ? ` of ${mb(total)}` : ""} · ${mb(speed)}/s${eta}`, progress: total ? got / total : 0, quiet: true });
    } catch (e) {
      body.destroy(e); // the job was stopped
    }
  });
  try {
    await pipeline(body, fs.createWriteStream(part), ...(signal ? [{ signal }] : []));
  } catch (e) {
    fs.rmSync(part, { force: true }); // nothing half downloaded is kept
    if (signal?.aborted) throw new Error(STOPPED);
    throw new Error(`The download stopped: ${e.message}`);
  }
  fs.renameSync(part, out);

  update({ step: "Checking the video", progress: 1 });
  let info;
  try {
    info = await probe(out);
  } catch {
    fs.rmSync(out, { force: true });
    throw new Error("The download finished but isn't a video the app can read. Make sure the link points to the movie file itself.");
  }
  links[link] = path.basename(out);
  fs.writeFileSync(index, JSON.stringify(links, null, 2));
  return { path: out, name, ...info };
}
