// Sign-in with a GFTN account. The browser signs in against GFTN's auth service itself and keeps
// the token pair (see client/src/gftn/session.js, ported from the MyGFTN mobile app). This server
// holds no tokens: it only checks the one each request carries.
//
// The browser mirrors its current access token into the `gftn_at` cookie, so every request
// (fetch, <video src>, <img src>) carries it without code at each call site. A token is accepted
// once GFTN's /users/profile answers it; that answer is remembered until the token's own `exp`
// (re-checked every 10 min at most), so GFTN is not asked on every request.
//
// Settings (environment, or .env.local in the project folder):
//   GFTN_ENV             dev (default) or live: which GFTN servers to use (SERVERS below). Live also
//                        needs its own GFTN_DATA_API_KEY, and TURNSTILE_PAGE_URL for email sign-in
//   GFTN_AUTH_URL        auth service origin: sign-in and profile (live-api has no sign-in)
//   GFTN_LIVE_API_URL    live-api origin: events, agenda, Signals
//   GFTN_API_URL         files origin: replay videos and subtitles
//   GFTN_DATA_API_KEY    the events API key (dev's is built in; live refuses it)
//   TURNSTILE_PAGE_URL   hosted Turnstile page the sign-in form embeds (default dev web app's)
//   TURNSTILE_SITE_KEY   optional; the hosted page has the GFTN key built in
//   AUTH=off             no sign-in at all (the tests use this)
import crypto from "node:crypto";

export const TOKEN_COOKIE = "gftn_at";
const RECHECK_MS = 10 * 60 * 1000;

const origin = (v, def) => String(v || def).replace(/\/+$/, "");

const SERVERS = {
  dev: {
    auth: "https://devauth.gftn.ai",
    live: "https://devliveapi.gftn.ai",
    api: "https://devapi.gftn.ai",
    key: "ASDfghLKJASDfghLKJ", // public client config (the web app ships it in its bundle as well)
    turnstile: "https://devmy.gftn.ai/turnstile.html",
    direct: true, // accepts browser calls from localhost (CORS); live refuses them
  },
  live: { auth: "https://auth.gftn.ai", live: "https://liveapi.gftn.ai", api: "https://api.gftn.ai", key: "", turnstile: "" },
};

export function authConfig(env = process.env) {
  const name = String(env.GFTN_ENV || "dev").toLowerCase();
  const def = SERVERS[name];
  if (!def) throw new Error(`GFTN_ENV must be dev or live, not "${env.GFTN_ENV}".`);
  const auth = origin(env.GFTN_AUTH_URL, def.auth);
  return {
    env: name,
    required: String(env.AUTH || "").toLowerCase() !== "off",
    // GFTN's own hosts. The browser calls them itself when `direct`, else through /gftn/<name>/…
    direct: !!def.direct,
    hosts: {
      auth,
      live: origin(env.GFTN_LIVE_API_URL, def.live),
      api: origin(env.GFTN_API_URL, def.api),
    },
    usersBase: `${auth}/api/users`,
    dataApiKey: env.GFTN_DATA_API_KEY || def.key,
    source: "mygftn",
    turnstilePageUrl: env.TURNSTILE_PAGE_URL ?? def.turnstile,
    turnstileSiteKey: env.TURNSTILE_SITE_KEY || "",
  };
}

// What the browser is told. On dev it calls GFTN's own addresses. GFTN's live servers refuse
// browser calls from localhost (CORS), so there it goes through this server's /gftn/<name>/
// pass-through. Either way with its own token.
export function publicConfig(cfg) {
  const base = (name) => (cfg.direct ? cfg.hosts[name] : `/gftn/${name}`);
  return {
    env: cfg.env,
    required: cfg.required,
    authBase: `${base("auth")}/api/auth`,
    usersBase: `${base("auth")}/api/users`,
    liveApi: base("live"),
    filesBase: `${base("api")}/api/files`,
    dataApiKey: cfg.dataApiKey,
    source: cfg.source,
    turnstilePageUrl: cfg.turnstilePageUrl,
    turnstileSiteKey: cfg.turnstileSiteKey,
  };
}

function claims(token) {
  try {
    return JSON.parse(Buffer.from(String(token).split(".")[1], "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

// Seconds-since-epoch `exp` of a JWT, or null.
export const jwtExp = (token) => (typeof claims(token)?.exp === "number" ? claims(token).exp : null);

export function readCookie(req, name) {
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return "";
}

// The token a request carries: `Authorization: Bearer …`, else the cookie.
export function requestToken(req) {
  const h = String(req.headers.authorization || "");
  if (/^Bearer\s+\S+/i.test(h)) return h.replace(/^Bearer\s+/i, "").trim();
  return readCookie(req, TOKEN_COOKIE);
}

export function createGftnAuth({ env = process.env, fetchImpl = fetch } = {}) {
  const cfg = authConfig(env);
  const checked = new Map(); // sha256(token) → { ok, until, user }

  async function verify(token) {
    if (!token) return null;
    const exp = jwtExp(token);
    if (exp == null || exp * 1000 <= Date.now()) return null;
    const key = crypto.createHash("sha256").update(token).digest("hex");
    const hit = checked.get(key);
    if (hit && hit.until > Date.now()) return hit.ok ? hit : null;
    let res;
    try {
      res = await fetchImpl(`${cfg.usersBase}/profile`, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      // GFTN unreachable: a token it accepted before stays good until its own expiry
      return hit?.ok ? hit : null;
    }
    const ok = res.ok;
    const body = ok ? await res.json().catch(() => ({})) : null;
    const entry = { ok, until: Math.min(exp * 1000, Date.now() + RECHECK_MS), user: body?.data?.email || "" };
    checked.set(key, entry);
    if (checked.size > 500) for (const [k, v] of checked) if (v.until <= Date.now()) checked.delete(k);
    return ok ? entry : null;
  }

  // Paths that need a signed-in user (the client page and its assets stay public).
  const PROTECTED = /^\/(api|files|chapter-files|shorts-files|shorts-tpl|shorts\d-files|signals\d-files|music-library)(\/|$)/;
  const OPEN = /^\/api\/auth\/config$/;

  async function guard(req, res, next) {
    if (!cfg.required || OPEN.test(req.path) || !PROTECTED.test(req.path)) return next();
    const ok = await verify(requestToken(req)).catch(() => null);
    if (!ok) return res.status(401).json({ error: "Sign in to continue.", signedOut: true });
    req.gftnUser = ok.user;
    next();
  }

  // Pass-through to GFTN for the browser (used on live, see publicConfig): only GFTN's own hosts, only the headers its calls use.
  // The token stays the browser's: it is forwarded, never kept.
  const FORWARD = ["authorization", "x-api-key", "x-api-token", "content-type", "accept"];
  async function passThrough(req, res) {
    const host = cfg.hosts[req.params.name];
    if (!host) return res.status(404).json({ error: "Unknown GFTN service." });
    const url = host + req.originalUrl.replace(/^\/gftn\/[a-z]+/, "");
    const headers = Object.fromEntries(FORWARD.filter((h) => req.headers[h]).map((h) => [h, req.headers[h]]));
    const hasBody = !["GET", "HEAD"].includes(req.method);
    let r;
    try {
      r = await fetchImpl(url, {
        method: req.method,
        headers,
        body: hasBody ? (typeof req.body === "object" ? JSON.stringify(req.body) : req.body) : undefined,
        signal: AbortSignal.timeout(60000),
      });
    } catch {
      return res.status(502).json({ message: "Network error. Please check your connection." });
    }
    res.status(r.status);
    res.setHeader("Cache-Control", "no-store"); // GFTN answers are never kept
    const type = r.headers.get("content-type");
    if (type) res.setHeader("content-type", type);
    res.send(Buffer.from(await r.arrayBuffer()));
  }

  function mount(app) {
    // What the browser needs to sign in and to call GFTN itself. Public client config only.
    app.get("/api/auth/config", (_req, res) => res.json(publicConfig(cfg)));
    app.all("/gftn/:name/*rest", passThrough);
  }

  return { config: cfg, guard, mount, verify };
}
