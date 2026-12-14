import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { startServer, makeTestVideo } from "./helpers.mjs";
import { tidyRenderConfig } from "../server/render.js";
import { dtwPreset } from "../server/transcribe.js";

let s;
before(async () => (s = await startServer()));
after(() => s?.stop());

// a raw request, so the Host header can be set
function raw(port, headers) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port, path: "/api/voices", headers }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    r.on("error", reject);
    r.end();
  });
}

test("the API answers this app and refuses other sites", async () => {
  const port = Number(new URL(s.base).port);
  assert.equal(await raw(port, {}), 200);
  assert.equal(await raw(port, { Origin: "http://localhost:5173" }), 200);
  assert.equal(await raw(port, { Origin: "https://evil.example" }), 403);
  assert.equal(await raw(port, { Host: "evil.example:80" }), 403);
});

test("a Shorts v5 project can be made, given a transcript and a short", async () => {
  const video = makeTestVideo(path.join(s.workspace, "talk.mp4"), 4);
  const { data: p } = await s.api("POST", "/api/shorts5", { path: video, name: "t" });
  assert.ok(p.id);
  const srt = "1\n00:00:00,500 --> 00:00:02,000\nHello there.\n\n2\n00:00:02,000 --> 00:00:03,500\nGood to see you.\n";
  assert.equal((await s.api("PUT", `/api/shorts5/${p.id}/transcript`, { name: "t.srt", text: srt })).status, 200);
  const r = await s.api("PUT", `/api/shorts5/${p.id}/short`, { short: { segments: [{ start: 0.5, end: 3.5 }], look: { eventLogo: "../../../etc/passwd", musicFile: "/etc/hosts" } } });
  assert.equal(r.status, 200);
  const look = r.data.short.look;
  assert.equal(look.eventLogo, "etc/passwd");
  assert.equal(look.musicFile, "etc/hosts");
});

test("render settings from a request are kept safe", () => {
  const c = tidyRenderConfig({ aspect: "9:16", resolution: "720", fit: "speaker", bgVolume: "0.2,volume=9", narrationGain: 99, loudness: "off" });
  assert.equal(c.aspect, "9:16");
  assert.equal(c.resolution, 720);
  assert.equal(c.bgVolume, 0.12);
  assert.equal(c.narrationGain, 4);
  assert.equal(c.loudness, 0);
  const d = tidyRenderConfig({ aspect: "1:1", resolution: 4000, fit: "x" });
  assert.deepEqual([d.aspect, d.resolution, d.fit, d.loudness], ["16:9", 1080, "pad", -14]);
});

test("whisper.cpp DTW preset from the model file", () => {
  assert.equal(dtwPreset("/x/ggml-large-v3-turbo-q5_0.bin"), "large.v3.turbo");
  assert.equal(dtwPreset("ggml-small.en.bin"), "small.en");
  assert.equal(dtwPreset("ggml-medium-q8_0.bin"), "medium");
  assert.equal(dtwPreset("ggml-distil-large-v3.bin"), "");
  assert.equal(dtwPreset(""), "");
});
