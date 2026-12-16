import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startServer } from "./helpers.mjs";
import { isTokenFresh, userFromProfile } from "../server/gftn-auth.js";

const jwt = (claims) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;
const now = () => Math.floor(Date.now() / 1000);

// A stand-in for GFTN's auth service.
let upstream;
const seen = [];
before(async () => {
  upstream = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : {};
      seen.push({ url: req.url, body, headers: req.headers });
      const send = (status, data) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
      if (req.url === "/api/auth/signin") {
        if (req.headers["x-api-token"] !== "captcha-ok") return send(401, { message: "Captcha failed" });
        if (body.password !== "right") return send(401, { message: "Invalid email or password" });
        return send(200, { data: { token: jwt({ iat: now(), exp: now() + 86400 }), refresh_token: "r1" } });
      }
      if (req.url === "/api/users/profile") return send(200, { data: { _id: "u1", email: "a@b.co", first_name: "Asha", last_name: "K" } });
      if (req.url === "/api/auth/signout") return send(200, {});
      send(404, {});
    });
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
});
after(() => upstream?.close());

test("token freshness follows the app's rule", () => {
  assert.equal(isTokenFresh(jwt({ iat: now(), exp: now() + 3600 })), true);
  assert.equal(isTokenFresh(jwt({ iat: now() - 7000, exp: now() + 600 })), false);
  // 20-minute token: buffer clamps to half its life, so it is fresh right after issue
  assert.equal(isTokenFresh(jwt({ iat: now(), exp: now() + 1200 })), true);
  assert.equal(isTokenFresh("garbage"), false);
  assert.equal(userFromProfile({ first_name: "A", last_name: "B" }).name, "A B");
});

test("sign in, use the API, sign out", async () => {
  const s = await startServer({ env: { AUTH: "on", GFTN_AUTH_URL: `http://127.0.0.1:${upstream.address().port}` } });
  try {
    assert.equal((await s.api("GET", "/api/voices")).status, 401);
    const sess = await s.api("GET", "/api/auth/session");
    assert.equal(sess.data.required, true);
    assert.equal(sess.data.signedIn, false);
    assert.ok(sess.data.turnstilePageUrl);

    assert.equal((await s.api("POST", "/api/auth/signin", { email: "a@b.co", password: "right" })).status, 400); // no captcha
    const bad = await s.api("POST", "/api/auth/signin", { email: "a@b.co", password: "wrong", captchaToken: "captcha-ok" });
    assert.equal(bad.status, 401);
    assert.equal(bad.data.error, "Invalid email or password");

    const r = await fetch(`${s.base}/api/auth/signin`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "A@B.co ", password: "right", captchaToken: "captcha-ok" }),
    });
    assert.equal(r.status, 200);
    const signin = seen.find((x) => x.url === "/api/auth/signin" && x.body.password === "right");
    assert.equal(signin.body.source, "mygftn");
    assert.equal(signin.body.email, "a@b.co");
    const cookie = r.headers.get("set-cookie");
    assert.match(cookie, /HttpOnly/);
    const auth = { cookie: cookie.split(";")[0] };
    assert.equal((await r.json()).user.name, "Asha K");

    assert.equal((await s.api("GET", "/api/voices", undefined, auth)).status, 200);
    assert.equal((await s.api("GET", "/api/auth/session", undefined, auth)).data.user.email, "a@b.co");

    await s.api("POST", "/api/auth/signout", {}, auth);
    assert.equal((await s.api("GET", "/api/voices", undefined, auth)).status, 401);
  } finally {
    s.stop();
  }
});
