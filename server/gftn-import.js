// GFTN sessions → a Signals v1 project (one project for all the picked sessions, or more
// sessions added to one; see signals1-sources.js for how several videos are kept).
//
// The browser (signed in to GFTN) gathers what a session has: the forum and its agenda (speakers,
// moderators, stage, day), the replay's signed video and subtitle links, and the session's Signals.
// This side downloads the video once per GFTN video id, turns the WebVTT subtitles into SRT,
// creates the project, matches it to its session in the event data (exact names, titles,
// headshots), and turns the Signals into the Bold / Fresh / Insightful lines.
import fs from "node:fs";
import path from "node:path";
import { downloadMovie } from "./download.js";
import { createEventStore, slimEvent, rosterLine } from "./signals1-events.js";
import { parseSrt } from "./srt.js";
import { onStop } from "./jobctx.js";
import { sourcesOf, makeSource, setSources } from "./signals1-sources.js";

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

// A GFTN Signal → a Signals line (kind fresh / bold / insightful, the quote, who said it, and
// the project video it is from).
export function signalToQuote(sig, people = [], source = undefined) {
  const kind = TAGS.includes(sig?.kind) ? sig.kind : "insightful";
  const name = clean(sig?.speakerName, 80);
  const who = name ? people.find((x) => x.name.toLowerCase() === name.toLowerCase()) : null;
  return { kind, text: clean(sig?.text, 600), speaker: who ? rosterLine(who) : name, ...(source ? { source } : {}) };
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
        videoId: p.gftn.videoId || "",
        updatedAt: p.updatedAt,
        videos: (p.sources || []).length || 1,
        sessions: (p.gftn.sessions || []).map((x) => x.title),
        renders: (p.renders || []).map((r) => ({ id: r.id, title: r.title, duration: r.duration, aspect: r.aspect, createdAt: r.createdAt, url: `/signals1-files/${p.id}/${r.file}` })),
      }))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }));

  // { event, sessions: [all of the forum's sessions], items: [{ session, fileUrl, subtitleUrl, signals }],
  //   projectId? } → one project with every picked session as a video (or them added to projectId)
  app.post("/api/gftn/import", chapterRoute((req) => {
    const { event, sessions, items, projectId } = req.body || {};
    if (!event?.id) throw new Error("Which forum?");
    if (!Array.isArray(items) || !items.length) throw new Error("Pick at least one session.");
    if (items.length > 10) throw new Error("Pick at most 10 sessions at a time.");
    const into = projectId ? store.load(String(projectId)) : null; // 404 when it is gone
    // the very same sessions picked again: their project, as it is
    const want = items.map((x) => clean(x.session?.id, 40)).sort().join(",");
    const same = !into && store.list().map((x) => store.load(x.id)).find((p) => (p.gftn?.sessions || []).map((x) => x.sessionId).sort().join(",") === want && fs.existsSync(p.videoPath));
    if (same) return { jobId: startJob("gftn-import", async (update) => (update({ log: "These sessions are a project already: opened as it is." }), { projects: [same.id] })) };
    const all = Array.isArray(sessions) && sessions.length ? sessions : items.map((x) => x.session);
    return {
      jobId: startJob("gftn-import", async (update) => {
        const forum = saveForum(event, all.map((s) => ({ ...s, event_id: s.event_id || event.id })));
        const had = new Set(into ? sourcesOf(store.load(into.id)).map((x) => x.gftn?.sessionId).filter(Boolean) : []);
        const added = [];
        const quotes = [];
        for (let k = 0; k < items.length; k++) {
          const it = items[k];
          const s = it.session || {};
          const label = `${k + 1}/${items.length} · ${clean(s.title, 60)}`;
          const step = (u) => update({ ...u, step: u.step ? `${label}: ${u.step}` : undefined, progress: u.progress != null ? (k + u.progress) / items.length : undefined });
          if (had.has(clean(s.id, 40))) {
            update({ log: `${label}: in the project already.` });
            continue;
          }
          const file = await videoFor(it, step);
          let srt = null;
          if (it.subtitleUrl) {
            try {
              srt = vttToSrt(await fetchText(it.subtitleUrl));
              if (parseSrt(srt).length < 2) srt = null;
            } catch (e) {
              update({ log: `${label}: no subtitles (${e.message}). Transcribe it in the studio.` });
            }
          }
          const picked = events.pick(forum.id, clean(s.id, 40), "GFTN");
          const gftn = {
            sessionId: clean(s.id, 40),
            sessionTitle: clean(s.title, 200),
            videoId: clean(s.video?.id, 40),
            thumbnail: /^https:\/\//.test(String(s.video?.thumbnail_url || "")) ? String(s.video.thumbnail_url) : "",
            summary: clean(String(s.video?.summary || "").replace(/<[^>]+>/g, " "), 4000),
            insights: (s.video?.insights || []).map((x) => clean(x, 400)).slice(0, 10),
            topics: (s.video?.topics || []).map((x) => clean(x, 60)).slice(0, 12),
          };
          step({ step: "Reading the video" });
          const src = await makeSource(file, { title: clean(s.title, 200) || "Session", srtText: srt, subtitlesName: "gftn-subtitles.srt", agenda: picked, gftn });
          const mine = (Array.isArray(it.signals) ? it.signals : []).filter((x) => x?.text).slice(0, 30).map((x) => signalToQuote(x, picked.session.people, src.id));
          src.gftn.signals = mine.length;
          quotes.push(...mine);
          added.push(src);
          update({ log: `${label}: ready${srt ? "" : " (no subtitles)"}${mine.length ? `, ${mine.length} Signals` : ""}.` });
        }
        if (!added.length) return { projects: into ? [into.id] : [] };
        let p = into;
        if (!p) {
          const title = added.length === 1 ? added[0].title : `${forum.title} · ${added.length} sessions`;
          p = await store.create(added[0].path, title.slice(0, 120));
          const made = p.id;
          onStop(() => store.remove(made)); // cancelled before it was ready: no half-made project
        }
        const before = into ? sourcesOf(store.load(p.id)) : [];
        p = await setSources(store, p.id, [...before, ...added], { quotes, update });
        const g = store.load(p.id).gftn || {};
        const list = sourcesOf(store.load(p.id)).filter((x) => x.gftn?.sessionId);
        store.setGftn(p.id, {
          ...g,
          ...(list[0]?.gftn || {}),
          eventId: forum.id,
          eventTitle: forum.title,
          sessions: list.map((x) => ({ sessionId: x.gftn.sessionId, title: x.gftn.sessionTitle, videoId: x.gftn.videoId })),
          signals: list.reduce((a, x) => a + (x.gftn.signals || 0), 0),
          importedAt: g.importedAt || new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
        update({ log: `Project ready: ${list.length} session${list.length === 1 ? "" : "s"}, ${quotes.length} new Signals.` });
        return { projects: [p.id] };
      }),
    };
  }));
}
