// ---------- Signals v1: a copy of Shorts v5 (everything in it, Graphic video included) with its own
// projects (workspace/signals1), defaults and code (signals1.js, signals1-graphic.js, …); v5 is untouched.
import { lineThumb } from "./line-thumbs.js";
import { streamChat, chatProviders } from "./project-chat.js";
import { makeShort } from "./make-short.js";
import { answerReview } from "./clip-clean.js";
import { saveChapters } from "./project-chapters.js";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import { createShortsStore, syncTranscript, draftShort, findTopics, fillGraphics, renderShort, previewCard, previewStrap, previewStyle, frameAt, rewriteClipText, findClipSpeakers, polishClips, findMoment, checkSpeakers, proposeEdges, placeQuotes, tidyShort, musicLibrary, previewMusic, findFraming, readFraming, MUSIC_LIB, applyEvent, cachedSilence, silenceMap } from "./signals1.js";
import { createEventStore } from "./signals1-events.js";
import { graphicView, setGraphic, planScenes, addSessionScene, exportToConcat, openInConcat, loadGraphic, renderGraphic, removeGraphicRender, makeGraphic, LAYOUTS, SCENE_TYPES } from "./signals1-graphic.js";
const ENGINES_OF = { claude: "claude-cli", grok: "grok-cli" }; // Ask AI's provider → the CLI that plans
import { parseSrt } from "./srt.js";
import { sourcesOf, makeSource, setSources, videoRef, refExists, joinedSrt } from "./signals1-sources.js";
import { transcribeMovie } from "./transcribe.js";

export function mountSignals1(app, { root, jobs, startJob, chapterRoute, cardTemplates }) {
  const store = createShortsStore(root);
  const running = new Map();
  const jobOf = (id) => {
    const j = running.get(id);
    return j && jobs.get(j)?.status === "running" ? j : null;
  };
  const start = (id, kind, fn) => {
    const busy = jobOf(id);
    if (busy) {
      // the same step again: follow the one already running
      if (jobs.get(busy)?.kind === kind) return { jobId: busy };
      // another step is running on this project: say so (handing back its job made the page wait
      // for the wrong thing, e.g. a render request "finished" when the draft did)
      const e = new Error(`Busy: "${String(jobs.get(busy)?.kind || "a step").replace(/^shorts-/, "")}" is still running on this project. Wait for it or stop it first.`);
      e.status = 409;
      throw e;
    }
    const jobId = startJob(kind, fn);
    running.set(id, jobId);
    return { jobId };
  };
  const B = "/api/signals1";
  // v4: event data (an agenda export), kept next to the projects
  // (Signals v1 starts with a copy of the event data loaded in v5, once)
  const eventsDir = path.join(path.dirname(root), "signals1-events");
  const v5Events = path.join(path.dirname(root), "shorts5-events");
  if (!fs.existsSync(eventsDir) && fs.existsSync(v5Events)) fs.cpSync(v5Events, eventsDir, { recursive: true });
  const events = createEventStore(eventsDir);
  const autoMatch = (p) => {
    if (p.agenda !== undefined) return p; // matched, chosen or cleared before
    const m = events.match(p.videoPath, p.title);
    return m ? store.setAgenda(p.id, events.pick(m.eventId, m.sessionId, m.how)) : p;
  };
  app.get("/api/signals1-events", chapterRoute(() => events.list()));
  app.post("/api/signals1-events", chapterRoute((req) => events.load(req.body.data)));
  app.delete("/api/signals1-events/:eid", chapterRoute((req) => (events.remove(req.params.eid), { ok: true })));
  app.get("/api/signals1-events/:eid/sessions", chapterRoute((req) => events.get(req.params.eid).sessions.map((s) => ({ id: s.id, title: s.title, date: s.date, start: s.start, stage: s.stage, people: s.people.length }))));
  app.put(`${B}/:id/agenda`, chapterRoute((req) => {
    const { eventId, sessionId } = req.body || {};
    return store.setAgenda(req.params.id, eventId && sessionId ? events.pick(eventId, sessionId) : null);
  }));
  app.post(`${B}/:id/agenda/match`, chapterRoute((req) => {
    const p = store.load(req.params.id);
    const m = events.match(p.videoPath, p.title);
    if (!m) throw new Error("No session in the event data matches this video. Pick it from the list.");
    return store.setAgenda(p.id, events.pick(m.eventId, m.sessionId, m.how));
  }));
  app.post(`${B}/:id/agenda/apply`, chapterRoute((req) => {
    const p = store.load(req.params.id);
    return start(p.id, "shorts-event", async (update) => {
      const r = await applyEvent(p, store.dirOf(p.id), { photos: req.body?.photos !== false, update });
      update({ log: `Used the event data: ${r.renamed} name(s) corrected, ${r.got} photo(s).` });
      return store.setApplied(p.id, r.short, r.photos);
    });
  }));
  app.get(B, chapterRoute(() => store.list()));
  app.post(B, chapterRoute(async (req) => {
    const p = await store.create(req.body.path, req.body.name);
    return autoMatch(p);
  }));
  // several videos in one project (signals1-sources.js): add files, remove, reorder, rename
  const sourcesJob = (id, fn) => start(id, "shorts-sources", async (update) => {
    const p = store.load(id);
    const next = await fn(sourcesOf(p), p, update);
    const r = await setSources(store, id, next, { update });
    update({ log: `${r.sources.length} video${r.sources.length === 1 ? "" : "s"} in the project (${Math.round(r.duration / 60)} min). Nothing was re-encoded: each clip is cut from its own video when you make the Short.` });
    return r;
  });
  app.post(`${B}/:id/sources`, chapterRoute((req) => {
    const add = (Array.isArray(req.body?.add) ? req.body.add : []).filter((x) => x?.path).slice(0, 10);
    if (!add.length) throw new Error("Which video?");
    return sourcesJob(store.load(req.params.id).id, async (list, p, update) => {
      const known = new Set(list.map((s) => s.path));
      const more = [];
      for (const x of add) {
        update({ step: `Reading ${x.name || x.path}` });
        const s = await makeSource(x.path, { title: x.name });
        if (known.has(s.path)) update({ log: `${s.title} is in the project already.` });
        else more.push(s), known.add(s.path);
      }
      return [...list, ...more];
    });
  }));
  app.delete(`${B}/:id/sources/:sid`, chapterRoute((req) => sourcesJob(store.load(req.params.id).id, async (list) => {
    if (!list.some((s) => s.id === req.params.sid)) throw new Error("That video isn't in the project.");
    if (list.length < 2) throw new Error("It's the project's only video: delete the project instead.");
    return list.filter((s) => s.id !== req.params.sid);
  })));
  app.put(`${B}/:id/sources/order`, chapterRoute((req) => sourcesJob(store.load(req.params.id).id, async (list) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
    const byId = new Map(list.map((s) => [s.id, s]));
    if (ids.length !== list.length || !ids.every((x) => byId.has(x))) throw new Error("The order must name every video once.");
    return ids.map((x) => byId.get(x));
  })));
  app.patch(`${B}/:id/sources/:sid`, chapterRoute((req) => store.replace(req.params.id, (p) => {
    const title = String(req.body?.title || "").replace(/\s+/g, " ").trim().slice(0, 200);
    p.sources = sourcesOf(p).map((s) => (s.id === req.params.sid && title ? { ...s, title } : s));
    return p;
  })));
  app.get(`${B}/:id/cues`, chapterRoute((req) => store.cues(req.params.id)));
  app.get(`${B}/:id`, chapterRoute((req) => {
    const p = autoMatch(store.get(req.params.id));
    const jobId = jobOf(p.id);
    return { ...p, job: jobId ? { id: jobId, kind: jobs.get(jobId)?.kind } : null };
  }));
  app.get(`${B}/:id/transcript`, chapterRoute((req) => ({ text: store.load(req.params.id).srtText || "" })));
  app.patch(`${B}/:id`, chapterRoute((req) => store.rename(req.params.id, req.body.title)));
  app.delete(`${B}/:id`, chapterRoute((req) => (store.remove(req.params.id), { ok: true })));
  app.put(`${B}/:id/transcript`, chapterRoute((req) => store.setTranscript(req.params.id, req.body.name, String(req.body.text || ""))));
  // v4: what you change by hand also becomes the default for new projects
  app.put(`${B}/:id/short`, chapterRoute((req) => store.setShort(req.params.id, req.body.short, { asDefault: true })));
  app.post(`${B}/:id/asset`, chapterRoute((req) => store.addAsset(req.params.id, req.body.name, req.body.data)));
  // saving a card design from a v3 project (the list of designs is shared with v2)
  app.post("/api/signals1-templates", chapterRoute((req) => cardTemplates.save(store.dirOf(store.load(req.body.projectId).id), req.body)));
  app.post(`${B}/:id/apply-template`, chapterRoute((req) => cardTemplates.copyIntoProject(req.body.card || {}, store.dirOf(store.load(req.params.id).id))));
  app.get(`${B}/:id/frame`, async (req, res) => {
    try {
      const p = store.load(req.params.id);
      res.sendFile(await frameAt(p, store.dirOf(p.id), req.query.t));
    } catch {
      res.status(404).end();
    }
  });
  // "Create Short" from an Ask AI plan: plan the moments, then make each shape (server/make-short.js)
  app.post(`${B}/:id/make-short`, chapterRoute((req) => {
    const p = store.load(req.params.id);
    return start(p.id, "shorts-make", (update) => makeShort(store, inStep, p.id, req.body || {}, update));
  }));
  // the user's answer to the clean-up review of a Short being made: the changes they approve
  app.post(`${B}/:id/review`, express.json({ limit: "256kb" }), chapterRoute((req) => {
    if (!answerReview(req.params.id, req.body?.accept)) {
      const e = new Error("Nothing is waiting for a review on this project.");
      e.status = 409;
      throw e;
    }
    return { ok: true };
  }));
  // the Shorts made for a project, newest first, with where to watch each
  // the project's chapters, as Ask AI proposes them and the user saves them (an empty list removes them)
  app.put(`${B}/:id/chapters`, express.json({ limit: "256kb" }), chapterRoute((req) => saveChapters(store, req.params.id, req.body || {})));
  app.get(`${B}/:id/shorts`, chapterRoute((req) => {
    const p = store.load(req.params.id);
    const dir = store.dirOf(p.id);
    return {
      shorts: (p.renders || []).filter((r) => fs.existsSync(path.join(dir, r.file))).map((r) => ({ id: r.id, title: r.title, duration: r.duration, aspect: r.aspect, createdAt: r.createdAt, made: r.made || null, url: `/signals1-files/${p.id}/${r.file}`, captions: r.captions ? `/signals1-files/${p.id}/${r.captions}` : "" })),
    };
  }));
  // the AIs the chat can use here, with their models
  app.get("/api/ai-chat/providers", async (req, res) => res.json({ providers: await chatProviders() }));
  // the AI chat beside the project: answers stream back as plain text
  app.post(`${B}/:id/chat`, express.json({ limit: "1mb" }), async (req, res) => {
    let p;
    try {
      p = store.load(req.params.id);
    } catch {
      return res.status(404).json({ error: "No such project." });
    }
    try {
      await streamChat(p, req.body, res);
    } catch (e) {
      if (!res.headersSent) res.status(500).json({ error: e.message });
      else res.end();
    }
  });
  // a small picture of one video of the project at ?t (seconds), for the transcript
  app.get(`${B}/:id/thumb`, async (req, res) => {
    try {
      const p = store.load(req.params.id);
      const src = sourcesOf(p).find((s) => s.id === req.query.src) || sourcesOf(p)[0];
      if (!src?.path || !fs.existsSync(src.path)) return res.status(404).end();
      const t = Math.min(Number(req.query.t) || 0, Math.max(0, (src.duration || 0) - 0.2));
      res.set("Cache-Control", "private, max-age=604800");
      res.sendFile(await lineThumb(src.path, store.dirOf(p.id), src.id, t));
    } catch {
      res.status(404).end();
    }
  });
  app.post(`${B}/:id/style-preview`, chapterRoute(async (req) => {
    const dir = store.dirOf(req.params.id);
    const pv = path.join(dir, "previews");
    for (const f of (fs.existsSync(pv) ? fs.readdirSync(pv, { withFileTypes: true }) : []).filter((d) => d.isDirectory() && d.name.startsWith("style-"))) fs.rmSync(path.join(pv, f.name), { recursive: true, force: true });
    return previewStyle(store.load(req.params.id), dir, req.body.look || {});
  }));
  app.post(`${B}/:id/strap-preview`, chapterRoute((req) => previewStrap(store.load(req.params.id), store.dirOf(req.params.id), req.body.look || {})));
  app.post(`${B}/:id/card-preview`, chapterRoute((req) => previewCard(store.load(req.params.id), store.dirOf(req.params.id), req.body.card || {}, req.body.look || {})));
  app.delete(`${B}/:id/renders/:rid`, chapterRoute((req) => store.removeRender(req.params.id, req.params.rid)));
  app.post(`${B}/:id/transcribe`, chapterRoute((req) => {
    const p = store.load(req.params.id);
    if (!refExists(videoRef(p))) throw new Error("A video file of this project is missing.");
    return start(p.id, "shorts-transcribe", async (update) => {
      const list = sourcesOf(p);
      if (list.length < 2) {
        const r = await transcribeMovie(p.videoPath, { language: req.body.language || "", update });
        return store.setTranscript(p.id, `Whisper (${r.language})`, r.srtText);
      }
      // several videos: each heard on its own, the lines put on the timeline
      const done = [];
      let lang = "";
      for (const [i, s] of list.entries()) {
        const tag = `Video ${i + 1} of ${list.length}: `;
        const r = await transcribeMovie(s.path, { language: req.body.language || "", update: (u) => update({ ...u, ...(u.step ? { step: tag + u.step } : {}), ...(Number.isFinite(u.progress) ? { progress: (i + u.progress) / list.length } : {}) }) });
        lang ||= r.language;
        done.push({ ...s, srtText: r.srtText });
      }
      return store.setTranscript(p.id, `Whisper (${lang})`, joinedSrt(done));
    });
  }));
  // subtitles from a file are checked once against the sound (and moved into step when they are
  // clearly off) before the AI picks times from them
  const inStep = async (p, update) => {
    if (p.syncCheck) return p;
    const r = await syncTranscript(p, update).catch((e) => (update({ log: `Couldn't check the subtitles' timing (${e.message}).` }), null));
    if (!r) return p;
    if (r.text) store.setTranscript(p.id, p.subtitlesName, r.text);
    store.setSync(p.id, r.info);
    return store.load(p.id);
  };
  app.post(`${B}/:id/draft`, chapterRoute((req) => {
    const p = store.load(req.params.id);
    return start(p.id, "shorts-draft", async (update) => store.setShort(p.id, await draftShort(await inStep(p, update), req.body, update)));
  }));
  app.post(`${B}/:id/topics`, chapterRoute((req) => {
    const p = store.load(req.params.id);
    return start(p.id, "shorts-topics", async (update) => store.setTopics(p.id, await findTopics(await inStep(p, update), req.body, update)));
  }));
  // the timing check on its own (also re-runs it): { syncCheck } after
  app.post(`${B}/:id/check-sync`, chapterRoute((req) => {
    const p = store.load(req.params.id);
    return start(p.id, "shorts-sync", async (update) => (await inStep({ ...p, syncCheck: null }, update)).syncCheck || null);
  }));
  app.post(`${B}/:id/fill-graphics`, chapterRoute((req) => {
    const p = store.load(req.params.id);
    return start(p.id, "shorts-graphics", async (update) => store.setShort(p.id, await fillGraphics(p, req.body, update)));
  }));
  // v4: the AI's suggested scene starts and ends by meaning (nothing is saved: the clip editor
  // shows them for the creator to apply or skip)
  app.post(`${B}/:id/fix-edges`, chapterRoute((req) => {
    const p = store.load(req.params.id);
    return start(p.id, "shorts-edges", (update) => proposeEdges(p, req.body, update));
  }));
  app.post(`${B}/:id/clip-ai`, chapterRoute((req) => rewriteClipText(store.load(req.params.id), req.body)));
  for (const [route, kind, fn] of [["find-speakers", "shorts-speakers", findClipSpeakers], ["polish", "shorts-polish", polishClips], ["find-moment", "shorts-moment", findMoment], ["check-speakers", "shorts-check", checkSpeakers]]) {
    app.post(`${B}/:id/${route}`, chapterRoute((req) => {
      const p = store.load(req.params.id);
      return start(p.id, kind, async (update) => store.setShort(p.id, await fn(p, req.body, update)));
    }));
  }
  // v4: where the speaker is in each piece, for the Preview (found ahead of Make)
  app.get(`${B}/:id/framing`, chapterRoute((req) => {
    const p = store.load(req.params.id);
    return { framing: readFraming(p, store.dirOf(p.id)) };
  }));
  app.post(`${B}/:id/find-framing`, chapterRoute((req) => {
    const p = store.load(req.params.id);
    return start(p.id, "shorts-framing", (update) => findFraming(store.load(p.id), store.dirOf(p.id), update));
  }));
  app.post(`${B}/:id/render`, chapterRoute((req) => {
    const p = store.load(req.params.id);
    // v4: one video per shape picked in Make (9:16, 16:9…), one after another in the same job
    return start(p.id, "shorts-render", async (update) => {
      const ai = req.body?.engine ? { engine: req.body.engine, ollamaModel: req.body.ollamaModel } : null;
      const cur = store.load(p.id);
      const look = tidyShort(cur.short, cur.duration).look;
      const shapes = look.makeAspects.length ? look.makeAspects : [look.aspect];
      let last = null;
      for (const [i, aspect] of shapes.entries()) {
        const q = store.load(p.id);
        const one = { ...q, short: { ...q.short, look: { ...q.short.look, aspect } } };
        const tag = shapes.length > 1 ? `${aspect} (${i + 1} of ${shapes.length}): ` : "";
        if (tag) update({ log: `Making the ${aspect} video (${i + 1} of ${shapes.length})` });
        const up = (u) => update({ ...u, ...(u.step && tag ? { step: tag + u.step } : {}), ...(Number.isFinite(u.progress) ? { progress: (i + u.progress) / shapes.length } : {}) });
        last = store.addRender(p.id, await renderShort(one, store.dirOf(p.id), up, { ai }));
      }
      return last;
    });
  }));
  // the player's video: ?src=<id> picks one of the project's videos (default: the first)
  app.get(`${B}/:id/video`, (req, res) => {
    try {
      const p = store.load(req.params.id);
      const list = sourcesOf(p);
      const file = (list.find((s) => s.id === req.query.src) || list[0])?.path;
      if (!file || !fs.existsSync(file)) return res.status(404).end();
      res.sendFile(file);
    } catch {
      res.status(404).end();
    }
  });
  app.use("/signals1-files", express.static(store.root));
  // v5: Graphic video. The talk as animated scenes (the AI plans them from the transcript), laid
  // out with the speaker: graphics only, a corner inset or a split screen. Kept in <project>/graphic/.
  app.get(`${B}/:id/graphic`, chapterRoute((req) => {
    const p = store.load(req.params.id);
    { const v = graphicView(p, store.dirOf(p.id)); return { ...v, layouts: LAYOUTS, types: SCENE_TYPES, duration: v.source.duration }; }
  }));
  app.put(`${B}/:id/graphic`, chapterRoute((req) => {
    const p = store.load(req.params.id);
    return setGraphic(p, store.dirOf(p.id), req.body || {});
  }));
  app.post(`${B}/:id/graphic/concat`, chapterRoute((req) => {
    const p = store.load(req.params.id);
    return start(p.id, "graphic-concat", (update) => exportToConcat(p, store.dirOf(p.id), update));
  }));
  app.post(`${B}/:id/graphic/concat/:cid/open`, chapterRoute((req) => {
    const p = store.load(req.params.id);
    const c = (loadGraphic(store.dirOf(p.id)).concat || []).find((x) => x.id === req.params.cid);
    if (!c) throw new Error("That Concat project isn't in this project.");
    return openInConcat(c.folder);
  }));
  app.post(`${B}/:id/graphic/session`, chapterRoute((req) => { const p = store.load(req.params.id); return addSessionScene(p, store.dirOf(p.id)); }));
  app.post(`${B}/:id/graphic/plan`, chapterRoute((req) => {
    const p = store.load(req.params.id);
    return start(p.id, "graphic-plan", (update) => planScenes(p, store.dirOf(p.id), { engine: req.body?.engine, ollamaModel: req.body?.ollamaModel }, update));
  }));
  // Ask AI: a graphic video from a Short made here, planned and made in one job
  app.post(`${B}/:id/make-graphic`, express.json(), chapterRoute((req) => {
    const p = store.load(req.params.id);
    return start(p.id, "graphic-make", (update) => makeGraphic(p, store.dirOf(p.id), { shortId: String(req.body?.shortId || ""), layout: req.body?.layout, pip: req.body?.pip, cut: req.body?.cut, show: req.body?.show, bookends: req.body?.bookends, brief: req.body?.brief, stage: ["plan", "render"].includes(req.body?.stage) ? req.body.stage : "all", engine: ENGINES_OF[req.body?.provider] || "claude-cli" }, update));
  }));
  app.post(`${B}/:id/graphic/render`, chapterRoute((req) => {
    const p = store.load(req.params.id);
    return start(p.id, "graphic-render", (update) => renderGraphic(p, store.dirOf(p.id), { layout: req.body?.layout, preview: !!req.body?.preview }, update));
  }));
  app.delete(`${B}/:id/graphic/renders/:rid`, chapterRoute((req) => {
    const p = store.load(req.params.id);
    return removeGraphicRender(p, store.dirOf(p.id), req.params.rid);
  }));
  // where each Bold / Fresh / Insightful line is said, and which ones fit (nothing is saved)
  app.post(`${B}/:id/match-quotes`, chapterRoute((req) => {
    const p = store.load(req.params.id);
    const short = tidyShort({ ...(p.short || {}), quotes: req.body.quotes || [], look: { ...(p.short?.look || {}), quoteMax: req.body.max } }, p.duration);
    // v4: lengths with the pauses out, once the video's pauses are known (found in the background
    // the first time: the answer says so, and the page asks again)
    let sil = null;
    let scanning = false;
    if ((short.look.tighten || short.look.wholeSentences) && refExists(videoRef(p))) {
      sil = cachedSilence(p);
      if (!sil) (scanning = true), silenceMap(p, short.look).catch(() => {});
    }
    return { ...placeQuotes(short.quotes, p.srtText ? parseSrt(p.srtText) : [], short.look.quoteMax, short.look, sil, sourcesOf(p)), scanning };
  }));
  // the music library (workspace/music-library)
  app.get("/api/signals1-music", chapterRoute(() => musicLibrary()));
  app.use("/music-library", express.static(MUSIC_LIB));
  // the app's own music for a mood, for the Preview
  app.get("/api/signals1-music-preview/:mood", async (req, res) => {
    try {
      res.sendFile(await previewMusic(root, String(req.params.mood)));
    } catch (e) {
      res.status(e.status || 500).json({ error: e.message });
    }
  });
  return store;
}
