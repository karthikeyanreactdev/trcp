// A GFTN session's picture. GFTN's own thumbnail links are refused by its storage (no public
// reads), so when one fails we show a frame of the session's video that our server takes and keeps
// (/api/gftn/thumbs/<videoId>). Pictures are fetched only as cards come into view (lazy), two at a time.
import { useEffect, useState } from "react";
import Icon from "./Icon.jsx";
import { api } from "./api.js";
import { replayLinks } from "./gftn/api.js";

const ours = (vid) => `/api/gftn/thumbs/${vid}`;
const made = new Map(); // videoId → our picture's address, or "" when none can be made

let running = 0;
const waiting = [];
function queued(fn) {
  return new Promise((resolve, reject) => {
    const next = () => {
      running++;
      fn().then(resolve, reject).finally(() => {
        running--;
        waiting.shift()?.();
      });
    };
    running < 2 ? next() : waiting.push(next);
  });
}
const pending = new Map();
function makePicture(vid) {
  if (!pending.has(vid)) {
    pending.set(vid, queued(async () => {
      try {
        return (await api.post(ours(vid), {})).url; // from the downloaded video, when there is one
      } catch {
        const { fileUrl } = await replayLinks(vid); // GFTN's signed replay link
        if (!fileUrl) throw new Error("no video");
        return (await api.post(ours(vid), { url: fileUrl })).url;
      }
    }).then((u) => (made.set(vid, u), u), () => (made.set(vid, ""), "")));
  }
  return pending.get(vid);
}

export default function SessionImage({ src, videoId, icon = "film", size = 26 }) {
  // GFTN's link first; then ours (kept from before); then ask for one to be made
  const [stage, setStage] = useState(() => (made.has(videoId) ? "made" : src ? "gftn" : videoId ? "ours" : "none"));
  const [url, setUrl] = useState(() => made.get(videoId) || "");
  useEffect(() => {
    if (stage !== "make") return;
    let live = true;
    makePicture(videoId).then((u) => live && (u ? (setUrl(u), setStage("made")) : setStage("none")));
    return () => (live = false);
  }, [stage, videoId]);

  if (stage === "gftn") return <img src={src} alt="" loading="lazy" onError={() => setStage(videoId ? "ours" : "none")} />;
  if (stage === "ours") return <img src={ours(videoId)} alt="" loading="lazy" onError={() => setStage("make")} />;
  if (stage === "made" && url) return <img src={url} alt="" loading="lazy" onError={() => setStage("none")} />;
  return <Icon name={stage === "make" ? "image" : icon} size={size} />;
}
