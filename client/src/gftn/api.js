// GFTN data the studio reads, called from this browser with the signed-in user's token.
// Contract ported from the MyGFTN mobile app (events_api.dart, files_api.dart, signals_api.dart)
// and the web app (services/apiService/Events.ts, Files.ts, Signals.ts).
import { gftnFetch, getConfig } from "./session.js";
import { searchText, signalsPage } from "./signal.js";

const keyHeaders = () => ({ "x-api-key": getConfig().dataApiKey, "x-api-token": getConfig().dataApiKey });
const truthy = (v) => v === true || v === "true" || v === 1;
const today = () => new Date().toISOString().slice(0, 10);

// ---------- forums ----------

export function phaseOf(e, from) {
  if (e.isLive) return "live";
  const t = today();
  if (e.sdate && e.edate && e.sdate.slice(0, 10) <= t && t <= e.edate.slice(0, 10)) return "live";
  if (from === "past") return "past";
  if (from === "upcoming") return "upcoming";
  return e.isUpcoming ? "upcoming" : "past";
}

// Past and ongoing forums (never the ones still to come), newest first.
export async function listForums() {
  const body = await gftnFetch(`${getConfig().liveApi}/api/events/?upcoming=true&past=true&my_events=true`, { headers: keyHeaders() });
  const d = body?.data || {};
  const seen = new Map();
  for (const [from, list] of [["past", d.past_events], ["upcoming", d.upcoming_events], ["mine", d.my_events]]) {
    for (const e of list || []) if (e?.id && !seen.has(e.id)) seen.set(e.id, { ...e, phase: phaseOf(e, from) });
  }
  return [...seen.values()]
    .filter((e) => e.phase !== "upcoming")
    .sort((a, b) => (b.phase === "live") - (a.phase === "live") || String(b.edate || b.sdate).localeCompare(String(a.edate || a.sdate)));
}

// ---------- agenda ----------

export const hasReplay = (s) => (s.has_video != null && s.has_video !== "" ? truthy(s.has_video) : !!(s.video?.id || s.link));
export const canFetchReplay = (s) => !!s.video?.id;

const agendaCache = new Map();
const agendaSeen = new Map(); // the last agenda that arrived, to show while a fresh one loads
export const lastAgenda = (eventId) => agendaSeen.get(eventId) || null;
export async function forumAgenda(eventId, { fresh = false } = {}) {
  if (!fresh && agendaCache.has(eventId)) return agendaCache.get(eventId);
  const p = gftnFetch(`${getConfig().liveApi}/api/events/${encodeURIComponent(eventId)}/sessions/?include_speakers=true&include_moderators=true`, { headers: keyHeaders() }).then((body) => {
    const d = body?.data || {};
    const sessions = (Array.isArray(d.sessions) ? d.sessions : []).map((s) => ({ ...s, id: s.id || s._id, speakers: s.speakers || [], moderators: s.moderators || [] }));
    sessions.sort((a, b) => String(a.session_date).localeCompare(String(b.session_date)) || String(a.stime).localeCompare(String(b.stime)));
    const agenda = { event: d.event || {}, sessions };
    agendaSeen.set(eventId, agenda);
    return agenda;
  });
  agendaCache.set(eventId, p);
  p.catch(() => agendaCache.get(eventId) === p && agendaCache.delete(eventId));
  return p;
}

// ---------- replay ----------

// Signed mp4 (about an hour) and its WebVTT subtitles.
export async function replayLinks(videoId) {
  const body = await gftnFetch(`${getConfig().filesBase}/generate-url`, { method: "POST", body: { id: videoId, type: "video" } });
  return { fileUrl: body?.data?.fileUrl || "", subtitleUrl: body?.data?.subtitleUrl || "", expiresAt: body?.data?.expiresAt || null };
}

// ---------- Signals ----------

// Every page of a Signals list, as parseSignal reads them.
async function signalPages(path, query) {
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const q = new URLSearchParams({ ...query, page: String(page) });
    const body = await gftnFetch(`${getConfig().liveApi}/api/public/events/${path}?${q}`);
    const { items, hasMore } = signalsPage(body?.data);
    out.push(...items);
    if (!hasMore) break;
  }
  return out;
}

// The Signals of one session: GFTN's search with the session's name. When that finds none (or
// fails), the event's list for the session's id. A search hit must name this session; one that names
// none (Chatham House) comes with the list instead. Asked once per session (a failed try is asked again).
const signalCache = new Map();
export function sessionSignals(eventId, session) {
  const key = `${eventId}/${session.id}`;
  if (signalCache.has(key)) return signalCache.get(key);
  const ev = encodeURIComponent(eventId);
  const byId = () => signalPages(`${ev}/signals`, { limit: "100", sessionId: session.id }).then((all) => all.filter((x) => !x.sessionId || x.sessionId === session.id));
  const title = searchText(session.title);
  const p = !title
    ? byId()
    : signalPages(`${ev}/signals/search`, { q: title, limit: "20" }).then(
        (all) => {
          const found = all.filter((x) => x.sessionId === session.id);
          return found.length ? found : byId().catch(() => []);
        },
        (e) => byId().catch(() => { throw e; }),
      );
  signalCache.set(key, p);
  p.catch(() => signalCache.delete(key));
  return p;
}

// ---------- filters (agenda_filter.dart) ----------

export const DAY_ALL = "";

export function dayOptions(sessions) {
  const days = [...new Set(sessions.map((s) => s.session_date).filter(Boolean))].sort();
  return days.map((d, i) => {
    const dt = new Date(`${d.slice(0, 10)}T00:00:00`);
    return { value: d, label: `Day ${i + 1}`, sub: dt.toLocaleDateString(undefined, { day: "numeric", month: "short" }) };
  });
}

const sortedDistinct = (xs) => [...new Set(xs.map((x) => String(x || "").trim()).filter(Boolean))].sort((a, b) => (/^others?$/i.test(a) ? 1 : /^others?$/i.test(b) ? -1 : a.localeCompare(b)));
export const stageOptions = (sessions) => sortedDistinct(sessions.map((s) => s.stage));
export const topicOptions = (sessions) => sortedDistinct(sessions.map((s) => s.category));
// SFF calls its topics "rewirings", and the filter follows suit, as on MyGFTN.
export function topicWord(topics) {
  const named = topics.filter((t) => !/^others?$/i.test(t));
  return named.length && named.every((t) => /\brewiring\b/i.test(t)) ? "Rewiring" : "Topic";
}

// The badge MyGFTN shows: forum_type where it is sent, else session_access.
const ACCESS = { open: "Open", premium: "Premium", "invite only": "Invite only", "invite-only": "Invite only" };
export const accessOf = (s) => ACCESS[String(s.forum_type || "").trim().toLowerCase()] || (s.session_access === "PAID" ? "Premium" : "Open");
export const accessOptions = (sessions) => ["Open", "Premium", "Invite only"].filter((a) => sessions.some((s) => accessOf(s) === a));
export const hasSignals = (s) => truthy(s.signals);

export const people = (s) => [...(s.moderators || []).map((p) => ({ ...p, role: "Moderator" })), ...(s.speakers || []).map((p) => ({ ...p, role: "Speaker" }))];

// Lower case without accents, so "Jose" finds "José".
const fold = (v) => String(v || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

// Every word must be in the session's text, or in one person's name. Returns the people it
// matched through (for "With …"), or null when the session does not match.
export function matchSearch(s, query) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const text = fold([s.title, ...(s.session_additional_titles || []), s.stage, s.category].filter(Boolean).join(" "));
  const ppl = people(s);
  const via = [];
  for (const w of words) {
    if (text.includes(w)) continue;
    const p = ppl.find((x) => fold(x.name).includes(w));
    if (!p) return null;
    if (!via.includes(p.name)) via.push(p.name);
  }
  return via;
}

export function filterSessions(sessions, { day = DAY_ALL, stage = "", topic = "", access = "", signals = "", ready = false, query = "", replayOnly = true }) {
  const out = [];
  for (const s of sessions) {
    if (replayOnly && !hasReplay(s)) continue;
    if (day && s.session_date !== day) continue;
    if (stage && String(s.stage || "").trim() !== stage) continue;
    if (topic && String(s.category || "").trim() !== topic) continue;
    if (access && accessOf(s) !== access) continue;
    if (signals && hasSignals(s) !== (signals === "yes")) continue;
    if (ready && !canFetchReplay(s)) continue;
    const via = matchSearch(s, query);
    if (via === null) continue;
    out.push({ s, via });
  }
  return out;
}

export const hhmm = (t) => String(t || "").slice(0, 5);
