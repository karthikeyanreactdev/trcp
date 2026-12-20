import test from "node:test";
import assert from "node:assert/strict";
import { canvasOf, quoteHtml } from "../server/signals1-hyperframes.js";

test("canvas matches the Python renderer's design canvas", () => {
  assert.deepEqual(canvasOf({ mode: "full" }), { w: 1080, h: 1920, chip: 212, bottom: 1500 });
  assert.deepEqual(canvasOf({ mode: "panel", width: 960, height: 1080, logo: false, captions: [] }), { w: 1200, h: 1350, chip: 90, bottom: 1135 });
  const land = canvasOf({ mode: "panel", width: 1920, height: 1080, logo: true, captions: [[0, 1, "x"]] });
  assert.equal(land.w / land.h, 1920 / 1080);
  assert.equal(land.chip, 200);
});

test("quote page: one paused timeline, words escaped and timed from the quote's start", () => {
  const sc = { type: "slide", layout: "quote", start: 10, end: 16, kicker: "a <b>", _i: 2, _n: 3, items: [{ text: "Tom & Jerry's <script>", at: 11.5 }], speaker: { name: "Asha Raman", org: "MAS" } };
  const html = quoteHtml(sc, { canvas: canvasOf({ mode: "full" }), fps: 30, straps: [], avoid: null, photo: "" });
  assert.match(html, /data-duration="6\.000"/);
  assert.match(html, /data-fps="30"/);
  assert.match(html, /window\.__timelines\["main"\] = tl/);
  assert.match(html, /const t0 = 1\.500/);
  assert.match(html, /A &lt;B&gt;/);
  assert.match(html, /Tom <\/span><span class="w">&amp; <\/span>/);
  assert.match(html, /&lt;script&gt; <\/span>/);
  assert.match(html, /02 \/ 03/);
  assert.match(html, /<span>AR<\/span>/); // initials when there is no photo
  assert.doesNotMatch(html, /Math\.random|Date\.now|https?:\/\//);
});

test("the speaker comes from the name strap running at the slide's start", () => {
  const sc = { type: "slide", layout: "quote", start: 5, end: 9, items: [{ text: "hi" }], speaker: { name: "Old Name" } };
  const html = quoteHtml(sc, { canvas: canvasOf({ mode: "full" }), fps: 30, straps: [{ t0: 4, t1: 8, name: "Strap Person", org: "Org" }], avoid: null, photo: "" });
  assert.match(html, /Strap Person/);
  assert.doesNotMatch(html, /Old Name/);
});
