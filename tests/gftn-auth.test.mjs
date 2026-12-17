import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { startServer, makeTestVideo } from "./helpers.mjs";
import { authConfig, publicConfig, jwtExp, requestToken } from "../server/gftn-auth.js";
import { vttToSrt, signalToQuote } from "../server/gftn-import.js";

const jwt = (claims) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;
const now = () => Math.floor(Date.now() / 1000);
const GOOD = jwt({ iat: now(), exp: now() + 86400, sub: "good" });
const REVOKED = jwt({ iat: now(), exp: now() + 86400, sub: "revoked" });
const EXPIRED = jwt({ iat: now() - 7200, exp: now() - 60, sub: "good" });

// A stand-in for GFTN: the profile call, a replay video and its subtitles.
let upstream;
let videoFile;
let profileCalls = 0;
before(async () => {
  videoFile = makeTestVideo(path.join(fs.mkdtempSync(path.join(process.env.TMPDIR || "/tmp", "gftn-")), "replay.mp4"), 3);
  upstream = http.createServer((req, res) => {
    const send = (status, data, type = "application/json") => res.writeHead(status, { "content-type": type }).end(typeof data === "string" ? data : JSON.stringify(data));
    if (req.url === "/api/users/profile") {
      profileCalls++;
      return req.headers.authorization === `Bearer ${GOOD}` ? send(200, { data: { email: "a@b.co" } }) : send(401, { message: "Unauthorized" });
    }
    if (req.url === "/replay.mp4") return res.writeHead(200, { "content-type": "video/mp4" }).end(fs.readFileSync(videoFile));
    if (req.url === "/subs.vtt") return send(200, "WEBVTT\n\n00:00:00.200 --> 00:00:01.400\nHello there.\n\n00:00:01.400 --> 00:00:02.800\nGood to see you.\n", "text/vtt");
    send(404, {});
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
});
after(() => upstream?.close());
const up = () => `http://127.0.0.1:${upstream.address().port}`;

test("helpers: token from header or cookie, VTT to SRT, Signal to line", () => {
  assert.equal(requestToken({ headers: { authorization: "Bearer abc" } }), "abc");
  assert.equal(requestToken({ headers: { cookie: "x=1; gftn_at=def" } }), "def");
  assert.equal(jwtExp(GOOD) > now(), true);
  assert.equal(jwtExp("nope"), null);
  assert.equal(vttToSrt("WEBVTT\n\n00:01.000 --> 00:02.500 align:start\n<v Bob>Hi</v>\n"), "1\n00:00:01,000 --> 00:00:02,500\nHi\n");
  const people = [{ name: "Asha Rao", title: "CEO", org: "Acme" }];
  assert.deepEqual(signalToQuote({ kind: "fresh", text: " New  idea ", speakerName: "asha rao" }, people), { kind: "fresh", text: "New idea", speaker: "Asha Rao, CEO, Acme" });
  assert.equal(signalToQuote({ kind: "weird", text: "x" }).kind, "insightful");
});

test("GFTN_ENV picks every GFTN server together; dev is the default", () => {
  const hosts = (env) => Object.values(authConfig(env).hosts);
  assert.ok(hosts({}).every((h) => h.startsWith("https://dev")));
  assert.deepEqual(hosts({ GFTN_ENV: "live" }), ["https://auth.gftn.ai", "https://liveapi.gftn.ai", "https://api.gftn.ai"]);
  assert.equal(authConfig({ GFTN_ENV: "live" }).dataApiKey, ""); // dev's key never goes to live
  assert.equal(authConfig({ GFTN_ENV: "live", GFTN_DATA_API_KEY: "k" }).dataApiKey, "k");
  // the browser calls dev itself; live refuses localhost, so it goes through this server
  assert.equal(publicConfig(authConfig({})).liveApi, "https://devliveapi.gftn.ai");
  assert.equal(publicConfig(authConfig({})).usersBase, "https://devauth.gftn.ai/api/users");
  assert.equal(publicConfig(authConfig({ GFTN_ENV: "live" })).liveApi, "/gftn/live");
  assert.throws(() => authConfig({ GFTN_ENV: "prod" }), /dev or live/);
});

test("the server lets in only a token GFTN accepts", async () => {
  const s = await startServer({ env: { AUTH: "on", GFTN_AUTH_URL: up() } });
  try {
    const cfg = await s.api("GET", "/api/auth/config");
    assert.equal(cfg.status, 200);
    assert.equal(cfg.data.required, true);
    assert.equal(cfg.data.source, "mygftn");
    assert.match(cfg.data.authBase, /\/api\/auth$/);

    assert.equal((await s.api("GET", "/api/voices")).status, 401);
    for (const f of ["shorts5", "signals1"]) assert.equal((await s.api("GET", `/${f}-files/x/short.mp4`)).status, 401);
    assert.equal((await s.api("GET", "/api/voices", undefined, { authorization: `Bearer ${REVOKED}` })).status, 401);
    assert.equal((await s.api("GET", "/api/voices", undefined, { authorization: `Bearer ${EXPIRED}` })).status, 401);
    const calls = profileCalls;
    assert.equal((await s.api("GET", "/api/voices", undefined, { cookie: `gftn_at=${GOOD}` })).status, 200);
    assert.equal((await s.api("GET", "/api/voices", undefined, { authorization: `Bearer ${GOOD}` })).status, 200);
    assert.equal(profileCalls - calls, 1, "a token is checked with GFTN once, then remembered");

    // on live the browser reaches GFTN through this server, with its own token
    const pass = await s.api("GET", "/gftn/auth/api/users/profile", undefined, { authorization: `Bearer ${GOOD}` });
    assert.equal(pass.status, 200);
    assert.equal(pass.data.data.email, "a@b.co");
    assert.equal((await s.api("GET", "/gftn/auth/api/users/profile")).status, 401);
    assert.equal((await s.api("GET", "/gftn/elsewhere/x")).status, 404);
  } finally {
    s.stop();
  }
});

test("GFTN sessions become one Signals v1 project: subtitles, people and Signals of each, more sessions added later", async () => {
  const s = await startServer();
  try {
    const event = { id: "6a9e5c7c173e458f0ab39061", title: "Black Swan Summit India 2026", city: "Bhubaneswar", sdate: "2026-02-05", edate: "2026-02-06" };
    const session = {
      id: "6a9e5c7d173e458f0ab3907e",
      event_id: event.id,
      title: "Opening Remarks",
      session_date: "2026-02-05",
      stime: "10:10:00",
      etime: "10:20:00",
      stage: "Main",
      has_video: true,
      video: { id: "69a0fa1b438372056aa3f106", thumbnail_url: "https://example.com/t.jpg", insights: ["One"], topics: ["AI"], summary: "<p>Sum</p>" },
      speakers: [{ name: "Asha Rao", job_title: "CEO", organization: "Acme" }],
      moderators: [],
    };
    const second = { ...session, id: "6a9e5c7d173e458f0ab3907f", title: "Closing Panel", video: { ...session.video, id: "69a0fa1b438372056aa3f107" }, speakers: [{ name: "Asha Rao", job_title: "CEO", organization: "Acme" }, { name: "Li Wei", job_title: "CTO", organization: "Beta" }] };
    const items = [{ session, fileUrl: `${up()}/replay.mp4`, subtitleUrl: `${up()}/subs.vtt`, signals: [{ kind: "bold", text: "Hello there.", speakerName: "Asha Rao" }] }];
    const { data } = await s.api("POST", "/api/gftn/import", { event, sessions: [session, second], items });
    assert.ok(data.jobId, JSON.stringify(data));
    const job = await s.waitJob(data.jobId, 60000);
    assert.equal(job.status, "done", job.error);
    const pid = job.result.projects[0];
    const p = (await s.api("GET", `/api/signals1/${pid}`)).data;
    assert.equal(p.title, "Opening Remarks");
    assert.equal(p.transcript.lines, 2);
    assert.equal(p.sources.length, 1);
    assert.equal(p.agenda.session.id, session.id);
    assert.equal(p.agenda.session.people[0].name, "Asha Rao");
    assert.equal(p.short.quotes[0].kind, "bold");
    assert.equal(p.short.quotes[0].speaker, "Asha Rao, CEO, Acme");
    assert.equal(p.short.quotes[0].source, p.sources[0].id);
    assert.equal(p.gftn.eventId, event.id);
    assert.deepEqual(p.gftn.insights, ["One"]);

    // the forum page lists it; importing the same session again reuses the project
    const list = (await s.api("GET", `/api/gftn/events/${event.id}/projects`)).data;
    assert.equal(list.length, 1);
    assert.equal(list[0].sessionId, session.id);
    const again = await s.waitJob((await s.api("POST", "/api/gftn/import", { event, items })).data.jobId, 60000);
    assert.deepEqual(again.result.projects, [pid]);

    // a second session added to the project: joined after the first, its Signals listed too
    const more = [{ session: second, fileUrl: `${up()}/replay.mp4`, subtitleUrl: `${up()}/subs.vtt`, signals: [{ kind: "fresh", text: "Good to see you.", speakerName: "Li Wei" }] }];
    const added = await s.waitJob((await s.api("POST", "/api/gftn/import", { event, items: more, projectId: pid })).data.jobId, 120000);
    assert.equal(added.status, "done", added.error);
    const q = (await s.api("GET", `/api/signals1/${pid}`)).data;
    assert.equal(q.sources.length, 2);
    assert.ok(Math.abs(q.sources[1].offset - q.sources[0].duration) < 0.01);
    assert.ok(Math.abs(q.duration - q.sources[0].duration * 2) < 0.05, q.duration);
    assert.equal(q.transcript.lines, 4);
    assert.equal(q.videoPath, q.sources[0].path); // nothing joined: each video stays its own file
    assert.equal(fs.readdirSync(path.dirname(q.sources[1].path)).filter((f) => /joined/.test(f)).length, 0);
    assert.deepEqual(q.short.quotes.map((x) => [x.kind, x.source]), [["bold", q.sources[0].id], ["fresh", q.sources[1].id]]);
    assert.deepEqual(q.agenda.session.people.map((x) => x.name), ["Asha Rao", "Li Wei"]);
    assert.equal(q.gftn.sessions.length, 2);
    // each Signal is found in its own video
    const m = (await s.api("POST", `/api/signals1/${pid}/match-quotes`, { quotes: q.short.quotes, max: 30 })).data;
    assert.ok(m.quotes[0].start < q.sources[1].offset && m.quotes[1].start >= q.sources[1].offset, JSON.stringify(m.quotes.map((x) => x.start)));

    // removing the first video moves the second to the start
    const gone = await s.waitJob((await s.api("DELETE", `/api/signals1/${pid}/sources/${q.sources[0].id}`)).data.jobId, 60000);
    assert.equal(gone.status, "done", gone.error);
    const r = (await s.api("GET", `/api/signals1/${pid}`)).data;
    assert.equal(r.sources.length, 1);
    assert.equal(r.short.quotes.length, 1);
    assert.equal(r.transcript.lines, 2);
    assert.equal(r.videoPath, r.sources[0].path);
  } finally {
    s.stop();
  }
});
