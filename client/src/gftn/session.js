// The GFTN session, kept in this browser. Ported from the MyGFTN mobile app
// (auth_api.dart, token_manager.dart, api_client.dart):
//   * every auth body carries `source: "mygftn"`; signed-out calls carry the Turnstile token as
//     `x-api-token`;
//   * the access token is refreshed once it is within 30 min of `exp` (clamped to half its
//     lifetime), one refresh at a time (the refresh token rotates on every use);
//   * a 401 refreshes once and replays the call;
//   * a refresh the server turns down signs out; a network failure does not.
// The access token is mirrored into the `gftn_at` cookie so this app's own server (and its
// <video>/<img> files) can check who is asking.

const TOKEN = "gftn.token";
const REFRESH = "gftn.refresh";
const USER = "gftn.user";
const COOKIE = "gftn_at";
const BUFFER_MS = 30 * 60 * 1000;
export const NETWORK_MESSAGE = "Network error. Please check your connection.";
const GENERIC_MESSAGE = "An unexpected error occurred.";

let config = null;
const listeners = new Set();

export class ApiError extends Error {
  constructor(message, status = 0, network = false) {
    super(message);
    this.status = status;
    this.network = network;
  }
}

export const getConfig = () => config;
export const getToken = () => localStorage.getItem(TOKEN) || "";
export const getUser = () => {
  try {
    return JSON.parse(localStorage.getItem(USER) || "null");
  } catch {
    return null;
  }
};
export const onSignOut = (fn) => (listeners.add(fn), () => listeners.delete(fn));

function claims(token) {
  try {
    const b64 = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), "=")));
  } catch {
    return null;
  }
}

export function isTokenFresh(token, now = Date.now()) {
  const c = token && claims(token);
  if (!c || typeof c.exp !== "number") return false;
  const exp = c.exp * 1000;
  const buffer = typeof c.iat === "number" ? Math.min(BUFFER_MS, (exp - c.iat * 1000) / 2) : BUFFER_MS;
  return now < exp - buffer;
}

function setCookie(token) {
  const exp = claims(token)?.exp;
  document.cookie = token
    ? `${COOKIE}=${encodeURIComponent(token)}; Path=/; SameSite=Strict${exp ? `; Expires=${new Date(exp * 1000).toUTCString()}` : ""}`
    : `${COOKIE}=; Path=/; SameSite=Strict; Max-Age=0`;
}

function save(token, refresh) {
  localStorage.setItem(TOKEN, token);
  localStorage.setItem(REFRESH, refresh);
  setCookie(token);
}

function clear() {
  localStorage.removeItem(TOKEN);
  localStorage.removeItem(REFRESH);
  localStorage.removeItem(USER);
  setCookie("");
}

async function readError(res) {
  const body = await res.json().catch(() => ({}));
  const msg = body.message || body.error_message || body.error;
  return new ApiError(typeof msg === "string" && msg ? msg : GENERIC_MESSAGE, res.status);
}

async function send(url, { method = "GET", body, headers = {}, signal } = {}) {
  try {
    return await fetch(url, {
      method,
      headers: { Accept: "application/json", ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
      cache: "no-store", // GFTN answers are never kept by the browser
    });
  } catch (e) {
    if (e?.name === "AbortError") throw e;
    throw new ApiError(NETWORK_MESSAGE, 0, true);
  }
}

export async function loadConfig() {
  for (let i = 0; i < 20; i++) {
    try {
      const r = await fetch("/api/auth/config");
      if (r.ok) {
        config = await r.json();
        // keep the cookie in step with storage (another tab may have refreshed)
        setCookie(getToken());
        return config;
      }
    } catch {
      /* server restarting */
    }
    await new Promise((res) => setTimeout(res, 500));
  }
  throw new Error("The server is not answering.");
}

let refreshing = null;

// Single-flight. Resolves true when a usable token is stored afterwards.
export function refresh(staleToken = getToken()) {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const current = getToken();
    if (current && current !== staleToken && isTokenFresh(current)) return true; // another tab did it
    const rt = localStorage.getItem(REFRESH);
    if (!rt) {
      // a pasted token can't be renewed: it is used until it really ends
      if ((claims(current)?.exp || 0) * 1000 > Date.now()) return true;
      signOutLocal();
      return false;
    }
    let res;
    try {
      res = await send(`${config.authBase}/refresh-token`, { method: "POST", body: { refresh_token: rt } });
    } catch {
      return !!current; // offline: keep the session
    }
    if (!res.ok) {
      signOutLocal();
      return false;
    }
    const data = (await res.json().catch(() => ({})))?.data;
    if (!data?.token || !data?.refresh_token) {
      signOutLocal();
      return false;
    }
    save(data.token, data.refresh_token);
    return true;
  })().finally(() => (refreshing = null));
  return refreshing;
}

// A token that is good for a while yet (refreshed first when it is near expiry).
export async function validToken() {
  const t = getToken();
  if (!t) return "";
  if (isTokenFresh(t)) return t;
  await refresh(t);
  return getToken();
}

// Authenticated JSON call to a GFTN API: bearer, one refresh + replay on 401.
export async function gftnFetch(url, opts = {}) {
  // The bearer is optional for some calls (the forum list and agenda answer signed out, with
  // less detail), so a missing token is sent as no header.
  const token = await validToken();
  const go = (t) => send(url, { ...opts, headers: { ...(opts.headers || {}), ...(t ? { Authorization: `Bearer ${t}` } : {}) } });
  let res = await go(token);
  if (res.status === 401 && token && (await refresh(token))) res = await go(getToken());
  if (res.status === 401) {
    if (token) signOutLocal();
    throw new ApiError(token ? "Your session has ended. Sign in again." : "Sign in to continue.", 401);
  }
  if (!res.ok) throw await readError(res);
  return res.json().catch(() => ({}));
}

export async function signIn({ email, password, captchaToken }) {
  const res = await send(`${config.authBase}/signin`, {
    method: "POST",
    body: { email: email.trim().toLowerCase(), password, source: config.source },
    headers: captchaToken ? { "x-api-token": captchaToken } : {},
  });
  if (!res.ok) throw await readError(res);
  const data = (await res.json().catch(() => ({})))?.data;
  if (!data?.token || !data?.refresh_token) throw new ApiError(GENERIC_MESSAGE, 502);
  save(data.token, data.refresh_token);
  try {
    const profile = await gftnFetch(`${config.usersBase}/profile`);
    localStorage.setItem(USER, JSON.stringify(userFromProfile(profile.data)));
  } catch {
    localStorage.setItem(USER, JSON.stringify(userFromProfile({ email })));
  }
  return getUser();
}

// Sign in with a token pasted by hand (an access token; with its refresh token it also renews
// itself). GFTN is asked first, so a wrong or ended token is never kept.
export async function useToken(raw, rawRefresh = "") {
  const tidy = (v) => String(v || "").trim().replace(/^["']|["']$/g, "").replace(/^Bearer\s+/i, "").trim();
  const token = tidy(raw);
  const c = claims(token);
  if (!c || typeof c.exp !== "number") throw new ApiError("That is not a GFTN access token. It is one long text with two dots in it.");
  if (c.exp * 1000 <= Date.now()) throw new ApiError("That token has expired. Copy a new one.");
  // dev and live have separate accounts: a token of one is never accepted by the other
  const from = { "gftn-kh-dev": "dev", "gftn-kh-production": "live" }[c.aud];
  if (from && config.env && from !== config.env) throw new ApiError(`That is a ${from} token, but the app uses GFTN's ${config.env} server. Copy one from ${config.env}.`);
  const res = await send(`${config.usersBase}/profile`, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 401 || res.status === 403) throw new ApiError("GFTN did not accept that token. Copy a new one.", res.status);
  if (!res.ok) throw await readError(res);
  const profile = await res.json().catch(() => ({}));
  save(token, tidy(rawRefresh));
  localStorage.setItem(USER, JSON.stringify(userFromProfile(profile.data || {})));
  return getUser();
}

export function userFromProfile(u = {}) {
  const first = String(u?.first_name || "");
  const last = String(u?.last_name || "");
  return {
    id: String(u?._id || u?.id || ""),
    email: String(u?.email || ""),
    name: String(u?.display_name || `${first} ${last}`.trim() || u?.email || ""),
    avatarUrl: u?.profile_image_url || null,
  };
}

function signOutLocal() {
  clear();
  for (const fn of listeners) fn();
}

export async function signOut() {
  const rt = localStorage.getItem(REFRESH);
  const t = getToken();
  clear();
  // best effort, like the app
  if (config && rt) send(`${config.authBase}/signout`, { method: "POST", body: { refresh_token: rt }, headers: t ? { Authorization: `Bearer ${t}` } : {} }).catch(() => {});
  for (const fn of listeners) fn();
}

// Signed in when a token is stored and it is usable (refreshed when near expiry).
export async function restore() {
  if (!getToken()) return false;
  return !!(await validToken());
}

// Keep the token fresh while the page is open: this app's own server checks it on every call.
let fresh = false;
export function keepFresh() {
  if (fresh) return;
  fresh = true;
  const tick = () => {
    const t = getToken();
    if (t && !isTokenFresh(t)) refresh(t);
  };
  setInterval(tick, 60 * 1000);
  window.addEventListener("focus", tick);
  // signed out in another tab
  window.addEventListener("storage", (e) => {
    if (e.key === TOKEN && !e.newValue) for (const fn of listeners) fn();
    if (e.key === TOKEN && e.newValue) setCookie(e.newValue);
  });
}
