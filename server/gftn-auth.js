// Sign-in with a GFTN account (email + password), ported from the MyGFTN mobile app
// (`lib/features/auth/data/auth_api.dart`, `lib/core/network/token_manager.dart`).
//
// The browser never holds a GFTN token. It sends email, password and a Cloudflare Turnstile token
// here; this server calls GFTN's auth service, keeps the token pair, and gives the browser an
// httpOnly session cookie. Every /api call and every media file then needs that session.
//
// Rules carried over from the app:
//   * every auth body carries `source: "mygftn"`;
//   * an unauthenticated auth call carries the Turnstile token as `x-api-token`;
//   * the access token is refreshed once it is within 30 min of `exp` (clamped to half its life),
//     one refresh at a time per session (the refresh token rotates on every use);
//   * a refresh the server turns down ends the session; a network failure does not.
//
// Settings (environment):
//   GFTN_AUTH_URL        auth service origin (default dev: https://devauth.gftn.ai)
//   TURNSTILE_PAGE_URL   hosted Turnstile page the sign-in form embeds (default dev web app's)
//   TURNSTILE_SITE_KEY   optional; the hosted page has the GFTN key built in
//   AUTH=off             no sign-in at all (the tests use this)
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const SOURCE = "mygftn";
const COOKIE = "clipforge_sid";
const SESSION_DAYS = 30;
const REFRESH_BUFFER_MS = 30 * 60 * 1000;
const NETWORK_MESSAGE = "Network error. Please check your connection.";
const GENERIC_MESSAGE = "An unexpected error occurred.";

export function authConfig(env = process.env) {
  const base = String(env.GFTN_AUTH_URL || "https://devauth.gftn.ai").replace(/\/+$/, "");
  return {
    required: String(env.AUTH || "").toLowerCase() !== "off",
    authBase: `${base}/api/auth`,
    usersBase: `${base}/api/users`,
    turnstilePageUrl: env.TURNSTILE_PAGE_URL ?? "https://devmy.gftn.ai/turnstile.html",
    turnstileSiteKey: env.TURNSTILE_SITE_KEY || "",
  };
}

// Seconds-since-epoch `exp` of a JWT, or null.
export function jwtExp(token) {
  try {
    const payload = JSON.parse(Buffer.from(String(token).split(".")[1], "base64url").toString("utf8"));
    return typeof payload.exp === "number" ? payload.exp : null;
  } catch {
    return null;
  }
}

// True while the token does not need a refresh yet: `exp` minus 30 min, but never more than half
// of the token's lifetime (a 20-minute token would otherwise always look stale).
export function isTokenFresh(token, now = Date.now()) {
  const exp = jwtExp(token);
  if (exp == null) return false;
  const expMs = exp * 1000;
  let buffer = REFRESH_BUFFER_MS;
  try {
    const iat = JSON.parse(Buffer.from(String(token).split(".")[1], "base64url").toString("utf8")).iat;
    if (typeof iat === "number") buffer = Math.min(buffer, (expMs - iat * 1000) / 2);
  } catch {}
  return now < expMs - buffer;
}

// The user fields the app shows, from GFTN's profile body.
export function userFromProfile(u = {}) {
  const first = String(u.first_name || "");
  const last = String(u.last_name || "");
  return {
    id: String(u._id || u.id || ""),
    email: String(u.email || ""),
    firstName: first,
    lastName: last,
    name: String(u.display_name || `${first} ${last}`.trim() || u.email || ""),
    avatarUrl: u.profile_image_url || null,
  };
}

function readCookie(req, name) {
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return "";
}

class GftnError extends Error {
  constructor(message, status, network = false) {
    super(message);
    this.status = status;
    this.network = network;
  }
}

export function createGftnAuth({ workspace, env = process.env, fetchImpl = fetch }) {
  const cfg = authConfig(env);
  const file = path.join(workspace, "auth", "sessions.json");
  const sessions = new Map(); // sid → { token, refreshToken, user, expires }
  const refreshing = new Map(); // sid → Promise

  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const [sid, s] of Object.entries(saved)) if (s.expires > Date.now()) sessions.set(sid, s);
  } catch {}

  function persist() {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify(Object.fromEntries(sessions)), { mode: 0o600 });
    fs.chmodSync(file, 0o600);
  }

  async function call(method, url, { body, headers = {} } = {}) {
    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers: { "Content-Type": "application/json", Accept: "application/json", ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      throw new GftnError(NETWORK_MESSAGE, 502, true);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data.message || data.error_message || data.error;
      throw new GftnError(typeof msg === "string" && msg ? msg : GENERIC_MESSAGE, res.status);
    }
    return data;
  }

  async function profile(token) {
    const data = await call("GET", `${cfg.usersBase}/profile`, { headers: { Authorization: `Bearer ${token}` } });
    return userFromProfile(data.data || {});
  }

  async function signIn({ email, password, captchaToken }) {
    email = String(email || "").trim().toLowerCase();
    password = String(password || "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new GftnError("Enter a valid email address.", 400);
    if (!password) throw new GftnError("Enter your password.", 400);
    if (!captchaToken) throw new GftnError("Complete the verification first.", 400);
    const data = await call("POST", `${cfg.authBase}/signin`, {
      body: { email, password, source: SOURCE },
      headers: { "x-api-token": String(captchaToken) },
    });
    const token = data?.data?.token;
    const refreshToken = data?.data?.refresh_token;
    if (!token || !refreshToken) throw new GftnError(GENERIC_MESSAGE, 502);
    let user;
    try {
      user = await profile(token);
    } catch {
      user = userFromProfile({ email });
    }
    const sid = crypto.randomBytes(32).toString("base64url");
    sessions.set(sid, { token, refreshToken, user, expires: Date.now() + SESSION_DAYS * 864e5 });
    persist();
    return { sid, user };
  }

  function destroy(sid) {
    if (sessions.delete(sid)) persist();
  }

  // Single-flight refresh. Resolves to the live session or null when it was ended.
  function refresh(sid) {
    if (refreshing.has(sid)) return refreshing.get(sid);
    const p = (async () => {
      const s = sessions.get(sid);
      if (!s) return null;
      if (isTokenFresh(s.token)) return s;
      try {
        const data = await call("POST", `${cfg.authBase}/refresh-token`, { body: { refresh_token: s.refreshToken } });
        const token = data?.data?.token;
        const refreshToken = data?.data?.refresh_token;
        if (!token || !refreshToken) {
          destroy(sid);
          return null;
        }
        Object.assign(s, { token, refreshToken });
        persist();
        return s;
      } catch (e) {
        if (!e.network) {
          destroy(sid);
          return null;
        }
        return s; // offline: keep the session, try again next time
      }
    })().finally(() => refreshing.delete(sid));
    refreshing.set(sid, p);
    return p;
  }

  function current(req) {
    const sid = readCookie(req, COOKIE);
    const s = sid && sessions.get(sid);
    if (!s) return null;
    if (s.expires <= Date.now()) {
      destroy(sid);
      return null;
    }
    return { sid, session: s };
  }

  const cookieHeader = (sid, maxAge) =>
    `${COOKIE}=${encodeURIComponent(sid)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`;

  // Paths that need a signed-in session (the client page and its assets stay public).
  const PROTECTED = /^\/(api|files|chapter-files|shorts-files|shorts-tpl|shorts\d-files|music-library)(\/|$)/;
  const OPEN = /^\/api\/auth(\/|$)/;

  function guard(req, res, next) {
    if (!cfg.required || OPEN.test(req.path) || !PROTECTED.test(req.path)) return next();
    const c = current(req);
    if (!c) return res.status(401).json({ error: "Sign in to continue.", signedOut: true });
    if (!isTokenFresh(c.session.token)) refresh(c.sid).catch(() => {}); // in the background
    next();
  }

  function mount(app) {
    app.get("/api/auth/session", async (req, res) => {
      const base = { required: cfg.required, turnstilePageUrl: cfg.turnstilePageUrl, turnstileSiteKey: cfg.turnstileSiteKey };
      const c = current(req);
      if (!c) return res.json({ ...base, signedIn: false });
      const s = await refresh(c.sid);
      if (!s) {
        res.setHeader("Set-Cookie", cookieHeader("", 0));
        return res.json({ ...base, signedIn: false });
      }
      res.json({ ...base, signedIn: true, user: s.user });
    });

    app.post("/api/auth/signin", async (req, res) => {
      try {
        const { sid, user } = await signIn(req.body || {});
        res.setHeader("Set-Cookie", cookieHeader(sid, SESSION_DAYS * 86400));
        res.json({ signedIn: true, user });
      } catch (e) {
        const status = e.status === 401 || e.status === 403 ? 401 : e.status >= 400 && e.status < 500 ? e.status : 502;
        res.status(status).json({ error: e.message || GENERIC_MESSAGE, network: !!e.network });
      }
    });

    app.post("/api/auth/signout", async (req, res) => {
      const c = current(req);
      if (c) {
        destroy(c.sid);
        // best effort, like the app
        call("POST", `${cfg.authBase}/signout`, {
          body: { refresh_token: c.session.refreshToken },
          headers: { Authorization: `Bearer ${c.session.token}` },
        }).catch(() => {});
      }
      res.setHeader("Set-Cookie", cookieHeader("", 0));
      res.json({ signedIn: false });
    });
  }

  return { config: cfg, guard, mount, sessions };
}
