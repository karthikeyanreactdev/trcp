// GFTN sessions → Shorts v5 projects.
//
// The browser (signed in to GFTN) gathers what a session has: the forum and its agenda (speakers,
// moderators, stage, day), the replay's signed video and subtitle links, and the session's Signals.
// This side downloads the video once per GFTN video id, turns the WebVTT subtitles into SRT,
// creates the project, matches it to its session in the event data (exact names, titles,
// headshots), and turns the Signals into the Bold / Fresh / Insightful lines.
import fs from "node:fs";
import path from "node:path";
import { downloadMovie } from "./download.js";
import { createEventStore, slimEvent, rosterLine } from "./events5.js";
import { parseSrt } from "./srt.js";

const TAGS = ["bold", "fresh", "insightful"];
const clean = (v, n = 400) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const safeId = (v) => String(v || "").replace(/[^\w-]/g, "").slice(0, 40);

// WebVTT → SRT (cue settings, NOTE/STYLE blocks and voice tags dropped; numbered from 1).
export function vttToSrt(vtt) {
  const blocks = String(vtt || "").replace(/\r/g, "").split(/\n{2,}/);
  const time = (t) => {
    const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/.exec(t.trim());
    if (!m) return null;
    const [, h = "0", mi, s, ms] = m;
    return `${h.padStart(2, "0")}:${mi.padStart(2, "0")}:${s},${ms.padEnd(3, "0")}`;
  };
  const out = [];
  for (const b of blocks) {
    const lines = b.split("\n").filter((l) => l.trim() !== "");
    const i = lines.findIndex((l) => l.includes("-->"));
    if (i < 0) continue;
    const [a, rest] = lines[i].split("-->");
    const start = time(a);
    const end = time(String(rest).trim().split(/\s+/)[0]);
    const text = lines
      .slice(i + 1)
      .map((l) => l.replace(/<[^>]+>/g, "").trim())
      .filter(Boolean)
      .join("\n");
    if (!start || !end || !text) continue;
    out.push(`${out.length + 1}\n${start} --> ${end}\n${text}\n`);
  }
  return out.join("\n");
}

// A GFTN Signal → a Shorts v5 line (kind fresh / bold / insightful, the quote, who said it).
export function signalToQuote(sig, people = []) {
  const kind = TAGS.includes(sig?.kind) ? sig.kind : "insightful";
  const name = clean(sig?.speakerName, 80);
  const who = name ? people.find((x) => x.name.toLowerCase() === name.toLowerCase()) : null;
  return { kind, text: clean(sig?.text, 600), speaker: who ? rosterLine(who) : name };
}

async function fetchText(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`Subtitles answered ${r.status}`);
  return r.text();
}

export function mountGftnImport(app, { store, eventsRoot, uploads, startJob, chapterRoute }) {
  const events = createEventStore(eventsRoot);

  // The forum's agenda as event data, merged with what was loaded before (so sessions imported
  // earlier keep their people).
  function saveForum(event, sessions) {
    const slim = slimEvent({ event, sessions });
    let before = null;
    try {
      before = events.get(slim.id);
    } catch {}
    if (before) {
      const ids = new Set(slim.sessions.map((s) => s.id));
      slim.sessions.push(...before.sessions.filter((s) => !ids.has(s.id)));
    }
    fs.writeFileSync(path.join(eventsRoot, `${safeId(slim.id)}.json`), JSON.stringify(slim));
    return slim;
  }

  async function videoFor(item, update) {
    const vid = safeId(item.session?.video?.id || item.session?.id);
    const keep = path.join(uploads, `gftn-${vid}.mp4`);
    if (fs.existsSync(keep)) {
      update({ step: "Video already downloaded" });
      return keep;
    }
    if (!/^https?:\/\//.test(String(item.fileUrl || ""))) throw new Error("This session's replay has no video link.");
    const got = await downloadMovie(item.fileUrl, uploads, update);
    fs.renameSync(got.path, keep);
    return keep;
  }

  // what the forum page shows: our projects for this forum, with their finished videos
  app.get("/api/gftn/events/:eid/projects", chapterRoute((req) => {
    const eid = safeId(req.params.eid);
    return store
      .list()
      .map((x) => store.load(x.id))
      .filter((p) => p.gftn?.eventId === eid)
      .map((p) => ({
        id: p.id,
        title: p.title,
        sessionId: p.gftn.sessionId,
        sessionTitle: p.gftn.sessionTitle,
        duration: p.duration,
        thumbnail: p.gftn.thumbnail || "",
        updatedAt: p.updatedAt,
        renders: (p.renders || []).map((r) => ({ id: r.id, title: r.title, duration: r.duration, aspect: r.aspect, createdAt: r.createdAt, url: `/shorts5-files/${p.id}/${r.file}` })),
      }))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }));

  // { event, sessions: [all of the forum's sessions], items: [{ session, fileUrl, subtitleUrl, signals }] }
  app.post("/api/gftn/import", chapterRoute((req) => {
    const { event, sessions, items } = req.body || {};
    if (!event?.id) throw new Error("Which forum?");
    if (!Array.isArray(items) || !items.length) throw new Error("Pick at least one session.");
    if (items.length > 10) throw new Error("Pick at most 10 sessions at a time.");
    const all = Array.isArray(sessions) && sessions.length ? sessions : items.map((x) => x.session);
    return {
      jobId: startJob("gftn-import", async (update) => {
        const forum = saveForum(event, all.map((s) => ({ ...s, event_id: s.event_id || event.id })));
        const made = [];
        for (let k = 0; k < items.length; k++) {
          const it = items[k];
          const s = it.session || {};
          const label = `${k + 1}/${items.length} · ${clean(s.title, 60)}`;
          const step = (u) => update({ ...u, step: u.step ? `${label}: ${u.step}` : undefined, progress: u.progress != null ? (k + u.progress) / items.length : undefined });
          const existing = store.list().map((x) => store.load(x.id)).find((p) => p.gftn?.sessionId === s.id && fs.existsSync(p.videoPath));
          if (existing) {
            update({ log: `${label}: already a project, opened as it is.` });
            made.push(existing.id);
            continue;
          }
          const file = await videoFor(it, step);
          step({ step: "Creating the project" });
          let p = await store.create(file, clean(s.title, 120) || "Session");
          if (it.subtitleUrl) {
            try {
              const srt = vttToSrt(await fetchText(it.subtitleUrl));
              if (parseSrt(srt).length >= 2) p = store.setTranscript(p.id, "gftn-subtitles.srt", srt);
            } catch (e) {
              update({ log: `${label}: no subtitles (${e.message}). Transcribe it in the studio.` });
            }
          }
          const picked = events.pick(forum.id, clean(s.id, 40), "GFTN");
          p = store.setAgenda(p.id, picked);
          const quotes = (Array.isArray(it.signals) ? it.signals : []).filter((x) => x?.text).slice(0, 30).map((x) => signalToQuote(x, picked.session.people));
          if (quotes.length) p = store.setShort(p.id, { ...store.load(p.id).short, quotes });
          store.setGftn(p.id, {
            eventId: forum.id,
            eventTitle: forum.title,
            sessionId: clean(s.id, 40),
            sessionTitle: clean(s.title, 200),
            videoId: clean(s.video?.id, 40),
            thumbnail: /^https:\/\//.test(String(s.video?.thumbnail_url || "")) ? String(s.video.thumbnail_url) : "",
            summary: clean(String(s.video?.summary || "").replace(/<[^>]+>/g, " "), 4000),
            insights: (s.video?.insights || []).map((x) => clean(x, 400)).slice(0, 10),
            topics: (s.video?.topics || []).map((x) => clean(x, 60)).slice(0, 12),
            signals: quotes.length,
            importedAt: new Date().toISOString(),
          });
          update({ log: `${label}: project ready${p.transcript ? "" : " (no subtitles)"}${quotes.length ? `, ${quotes.length} Signals as lines` : ""}.` });
          made.push(p.id);
        }
        return { projects: made };
      }),
    };
  }));
}
