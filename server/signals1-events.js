// ---------- Signals v1: event data (an agenda export: the event, its sessions, speakers) ----------
// The export is loaded once and kept slim in workspace/signals1-events/<event id>.json. A project
// is matched to its session (by the video id in the file name, else by the title); the session's
// people then give exact names, titles, organisations and headshots.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

const MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const clean = (v, n = 200) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const words = (s) => clean(s, 400).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter((w) => w.length > 1);
const HEX = /(?:^|[^0-9a-f])([0-9a-f]{24})(?=[^0-9a-f]|$)/gi;
const idsIn = (s) => [...String(s || "").matchAll(HEX)].map((m) => m[1].toLowerCase());

function person(x, role) {
  return {
    name: clean(x.name, 80),
    title: clean(x.job_title, 120),
    org: clean(x.organization, 120),
    image: /^https:\/\//.test(String(x.image || "")) ? String(x.image).slice(0, 400) : "",
    role,
  };
}

// "Name, Title, Organisation" (what the name strap shows)
export const rosterLine = (x) => [x.name, x.title, x.org].filter(Boolean).join(", ").slice(0, 160);

// the export as pasted (the API answer, its data, or { event, sessions }) → the slim copy
export function slimEvent(raw) {
  const d = raw?.data?.sessions ? raw.data : raw?.sessions ? raw : null;
  if (!d || !Array.isArray(d.sessions)) throw new Error("That isn't an event export: it needs a list of sessions.");
  const e = d.event || {};
  const eid = clean(e.id || d.sessions[0]?.event_id, 40);
  if (!eid) throw new Error("The export has no event id.");
  const sessions = d.sessions.map((s) => {
    const v = s.video || {};
    const keys = new Set([...idsIn(v.azure_blob_name), ...idsIn(v.filename), ...idsIn(v.clip_url), ...idsIn(v.migration_videos), clean(v.id, 40).toLowerCase(), clean(s.id, 40).toLowerCase()].filter((k) => /^[0-9a-f]{24}$/.test(k)));
    return {
      id: clean(s.id, 40),
      title: clean(s.title, 200),
      date: clean(s.session_date, 10),
      start: clean(s.stime, 8),
      end: clean(s.etime, 8),
      stage: clean(s.stage, 60),
      hall: clean(s.hall, 80),
      category: clean(s.category, 60),
      topics: (v.topics || []).map((t) => clean(t, 60)).slice(0, 12),
      hashtags: [...new Set((s.hashtags || []).map((h) => clean(h.tag, 60)).filter((t) => t.startsWith("#")))].slice(0, 40),
      video: clean(v.azure_blob_name || v.filename, 200),
      keys: [...keys],
      people: [...(s.moderators || []).map((x) => person(x, "moderator")), ...(s.speakers || []).map((x) => person(x, "speaker"))].filter((x) => x.name),
    };
  });
  return {
    id: eid,
    title: clean(e.title, 120) || "Event",
    dates: clean(e.displaydate, 60),
    city: clean(e.city || e.venue, 60),
    from: clean(e.sdate, 10),
    to: clean(e.edate, 10),
    site: clean(e.official_site, 200),
    loadedAt: new Date().toISOString(),
    sessions,
  };
}

export function createEventStore(root) {
  fs.mkdirSync(root, { recursive: true });
  const file = (id) => path.join(root, `${path.basename(String(id)).replace(/[^\w-]/g, "")}.json`);
  const all = () =>
    fs
      .readdirSync(root)
      .filter((f) => f.endsWith(".json"))
      .map((f) => {
        try {
          return JSON.parse(fs.readFileSync(path.join(root, f), "utf8"));
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  const get = (id) => {
    try {
      return JSON.parse(fs.readFileSync(file(id), "utf8"));
    } catch {
      throw Object.assign(new Error("That event data is gone. Load it again."), { status: 404 });
    }
  };
  return {
    list: () => all().map((e) => ({ id: e.id, title: e.title, dates: e.dates, city: e.city, sessions: e.sessions.length, loadedAt: e.loadedAt })),
    get,
    load(raw) {
      const e = slimEvent(raw);
      fs.writeFileSync(file(e.id), JSON.stringify(e));
      return { id: e.id, title: e.title, dates: e.dates, sessions: e.sessions.length, people: new Set(e.sessions.flatMap((s) => s.people.map((x) => x.name))).size };
    },
    remove: (id) => fs.rmSync(file(id), { force: true }),
    // the session of a video: its id in the file name (exact), else the closest title
    match(videoPath, title) {
      const ids = new Set(idsIn(path.basename(String(videoPath || ""))).concat(idsIn(title)));
      let best = null;
      for (const e of all()) {
        for (const s of e.sessions) {
          if (s.keys.some((k) => ids.has(k))) return { eventId: e.id, sessionId: s.id, how: "video id" };
          const a = new Set(words(s.title));
          const b = new Set(words(title));
          const common = [...a].filter((w) => b.has(w)).length;
          const score = a.size ? common / Math.max(a.size, Math.min(b.size, a.size + 4)) : 0;
          if (score >= 0.6 && (!best || score > best.score)) best = { eventId: e.id, sessionId: s.id, how: "title", score };
        }
      }
      return best && { eventId: best.eventId, sessionId: best.sessionId, how: best.how };
    },
    // what a project keeps: the event in short, and its session with the people
    pick(eventId, sessionId, how = "chosen") {
      const e = get(eventId);
      const s = e.sessions.find((x) => x.id === sessionId);
      if (!s) throw new Error("That session isn't in the event data.");
      const { keys, ...session } = s;
      return { event: { id: e.id, title: e.title, dates: e.dates, city: e.city, site: e.site }, session, how };
    },
  };
}

// "SINGAPORE · 20 NOV 2026"
export function dateline(ev) {
  const [y, m, d] = String(ev.session?.date || "").split("-").map(Number);
  const date = y && m && d ? `${d} ${MON[m - 1]} ${y}` : "";
  return [String(ev.event?.city || "").toUpperCase(), date].filter(Boolean).join(" · ");
}

// A speaker as the app or the AI wrote it ("Jackson, Elliptic", "Prasanna Varadharajan, Pine Labs")
// → the roster's line for that person, when exactly one person fits; else "".
export function toRoster(sp, people) {
  const name = clean(String(sp || "").split(",")[0], 80).toLowerCase();
  if (!name || !people?.length) return "";
  const parts = name.split(" ").filter(Boolean);
  const exact = people.filter((x) => x.name.toLowerCase() === name);
  if (exact.length === 1) return rosterLine(exact[0]);
  // every word of what was written is a word of one person's name ("jackson", "jan morgenthal")
  const fit = people.filter((x) => {
    const n = x.name.toLowerCase().split(/\s+/);
    return parts.every((w) => n.includes(w));
  });
  if (fit.length === 1) return rosterLine(fit[0]);
  // only a company was written ("Bank of England"): the one person from that company
  const org = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const whole = org(sp);
  if (!whole) return "";
  const byOrg = people.filter((x) => x.org && (org(x.org) === whole || org(x.org) === org(String(sp).split(",").pop())));
  return byOrg.length === 1 ? rosterLine(byOrg[0]) : "";
}

// The person behind a speaker line, for their photo
export function rosterPerson(sp, people) {
  const line = toRoster(sp, people);
  return line ? people.find((x) => rosterLine(x) === line) : null;
}

// A headshot saved into the project (assets/speaker-<name>.<ext>); "" when it can't be fetched
export async function saveHeadshot(dir, x) {
  if (!x.image) return "";
  const base = `speaker-${x.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40)}`;
  const have = fs.existsSync(path.join(dir, "assets")) ? fs.readdirSync(path.join(dir, "assets")).find((f) => f.startsWith(base + ".")) : null;
  if (have) return `assets/${have}`;
  try {
    const r = await fetch(x.image, { signal: AbortSignal.timeout(20000) });
    const type = String(r.headers.get("content-type") || "");
    const ext = { "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/webp": "webp" }[type.split(";")[0].trim()];
    if (!r.ok || !ext) return "";
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 8 * 1024 * 1024) return "";
    await fsp.mkdir(path.join(dir, "assets"), { recursive: true });
    await fsp.writeFile(path.join(dir, "assets", `${base}.${ext}`), buf);
    return `assets/${base}.${ext}`;
  } catch {
    return "";
  }
}
