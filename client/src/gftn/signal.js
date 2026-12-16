// A Signal: one line from a session that an approver published. Ported from my-gftn-web
// (app/(protected)/signals/model.ts: parseSignal, parseCounts and their labels).

export const CATEGORY_LABEL = { fresh: "Fresh", bold: "Bold", insightful: "Insightful" };
export const TOPIC_LABEL = { tech: "Tech", policy: "Policy", capital: "Capital", talent: "Talent", geo: "Geo" };
const REACTION_API = { heart: "heart", fire: "fire", bolt: "thunder" }; // the API names ⚡ `thunder`

const known = (labels, v) => typeof v === "string" && Object.hasOwn(labels, v);

function asInt(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function text(v) {
  if (typeof v !== "string" && typeof v !== "number") return null;
  return String(v).trim() || null;
}

// An ISO date as a UTC instant, or null.
function instant(v) {
  const s = text(v);
  if (!s || !/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function parseCounts(value) {
  const r = value && typeof value === "object" ? value : {};
  const raw = r.reactions && typeof r.reactions === "object" ? r.reactions : {};
  return {
    reactions: Object.fromEntries(Object.entries(REACTION_API).map(([k, api]) => [k, asInt(raw[api])])),
    shares: asInt(r.shareCount),
    saves: asInt(r.saveCount),
  };
}

// Null when the row can't be shown (no id, quote, known kind or date). Skipped, not a failed list.
export function parseSignal(value) {
  if (!value || typeof value !== "object") return null;
  const id = text(value._id ?? value.id);
  const quote = text(value.text);
  const publishedAt = instant(value.appPublishedAt) || instant(value.publishedAt);
  if (!id || !quote || !known(CATEGORY_LABEL, value.kind) || !publishedAt) return null;
  return {
    id,
    category: value.kind,
    topic: known(TOPIC_LABEL, value.topic) ? value.topic : null,
    quote, // word for word from the transcript
    publishedAt,
    // session and speaker are left out under Chatham House
    sessionId: text(value.sessionId),
    sessionTitle: text(value.sessionTitle),
    stage: text(value.stage),
    speakerName: text(value.speakerName),
    programmeName: text(value.programmeName),
    number: asInt(value.number) || null,
    counts: parseCounts(value),
  };
}

// The list and the search both answer { items, page, limit, total, hasMore }; a bare list is the
// whole answer.
export function signalsPage(data) {
  const rows = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [];
  return { items: rows.map(parseSignal).filter(Boolean), hasMore: !Array.isArray(data) && data?.hasMore === true };
}

// live-api takes at most 100 characters of search: a longer title is cut after a whole word.
export function searchText(title) {
  const t = String(title || "").trim();
  return t.length <= 100 ? t : t.slice(0, 101).replace(/\s+\S*$/, "").slice(0, 100).trim();
}
