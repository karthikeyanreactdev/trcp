// ---------- Signals v1: a copy of Shorts v5 (everything in it, Graphic video included) with its own
// projects (workspace/signals1), defaults and code (signals1.js, signals1-graphic.js, …); v5 is untouched.
import fs from "node:fs";
import path from "node:path";
import express from "express";
import { createShortsStore, syncTranscript, draftShort, findTopics, fillGraphics, renderShort, previewCard, previewStrap, previewStyle, frameAt, rewriteClipText, findClipSpeakers, polishClips, findMoment, checkSpeakers, proposeEdges, placeQuotes, tidyShort, musicLibrary, MUSIC_LIB, applyEvent, cachedSilence, silenceMap } from "./signals1.js";
import { createEventStore } from "./signals1-events.js";
import { graphicView, setGraphic, planScenes, addSessionScene, exportToConcat, openInConcat, loadGraphic, renderGraphic, removeGraphicRender, LAYOUTS, SCENE_TYPES } from "./signals1-graphic.js";
import { parseSrt } from "./srt.js";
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
    if (!fs.existsSync(p.videoPath)) throw new Error("The video file is missing.");
    return start(p.id, "shorts-transcribe", async (update) => {
      const r = await transcribeMovie(p.videoPath, { language: req.body.language || "", update });
      return store.setTranscript(p.id, `Whisper (${r.language})`, r.srtText);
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
  app.get(`${B}/:id/video`, (req, res) => {
    try {
      const p = store.load(req.params.id);
      if (!fs.existsSync(p.videoPath)) return res.status(404).end();
      res.sendFile(p.videoPath);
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
    if ((short.look.tighten || short.look.wholeSentences) && fs.existsSync(p.videoPath)) {
      sil = cachedSilence(p);
      if (!sil) (scanning = true), silenceMap(p, short.look).catch(() => {});
    }
    return { ...placeQuotes(short.quotes, p.srtText ? parseSrt(p.srtText) : [], short.look.quoteMax, short.look, sil), scanning };
  }));
  // the music library (workspace/music-library)
  app.get("/api/signals1-music", chapterRoute(() => musicLibrary()));
  app.use("/music-library", express.static(MUSIC_LIB));
  return store;
}
