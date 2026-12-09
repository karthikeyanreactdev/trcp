// Fetches a movie's plot section from English Wikipedia (free, no key).
// Used when the script writer can't search the web itself (local models).
const API = "https://en.wikipedia.org/w/api.php";
const HEADERS = { "User-Agent": "TamilMovieRecap/1.0 (local desktop app)" };

async function api(params) {
  const url = `${API}?${new URLSearchParams({ format: "json", formatversion: "2", origin: "*", ...params })}`;
  let lastErr;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`Wikipedia error ${r.status}`);
      return await r.json();
    } catch (e) {
      lastErr = e;
      await new Promise((res) => setTimeout(res, 1500 * (i + 1)));
    }
  }
  throw new Error(`Couldn't reach Wikipedia (${lastErr.message}).`);
}

const PLOT_HEADINGS = /^(plot|synopsis|story|plot summary|premise|summary)$/i;

function plotSection(text) {
  // Plain-text extracts mark headings as "== Plot ==".
  const parts = text.split(/\n(?===[^=])/);
  for (const p of parts) {
    const m = p.match(/^==\s*([^=]+?)\s*==\s*\n([\s\S]*)$/);
    if (m && PLOT_HEADINGS.test(m[1].trim())) {
      return m[2].replace(/\n===[^=]+===\n/g, "\n").trim();
    }
  }
  return "";
}

export async function fetchWikipediaPlot({ title, year, language }, log = () => {}) {
  const queries = [
    `${title} ${year || ""} ${language || ""} film`.replace(/\s+/g, " ").trim(),
    `${title} film`,
    title,
  ];
  const want = title.trim().toLowerCase();
  // Rank page titles: same name, right year/language, film article; penalise other years (remakes).
  const score = (t) => {
    const l = t.toLowerCase();
    let s = 0;
    if (l === want || l.startsWith(`${want} (`)) s += 3;
    if (year && l.includes(year)) s += 3;
    const otherYear = (l.match(/\b(19|20)\d\d\b/) || [])[0];
    if (year && otherYear && otherYear !== year) s -= 4;
    if (language && l.includes(language.toLowerCase())) s += 2;
    if (/film\)/.test(l)) s += 1;
    return s;
  };
  // A page whose intro mentions the year and language is most likely the right movie.
  const introMatches = (text) => {
    const intro = text.slice(0, 600).toLowerCase();
    return (!year || intro.includes(year)) && (!language || intro.includes(language.toLowerCase()));
  };

  const seen = new Set();
  let fallback = null;
  for (const q of queries) {
    const s = await api({ action: "query", list: "search", srsearch: q, srlimit: "6" });
    const hits = (s.query?.search || []).map((h) => h.title).filter((t) => !seen.has(t));
    hits.sort((a, b) => score(b) - score(a));
    for (const page of hits.slice(0, 4)) {
      seen.add(page);
      const e = await api({ action: "query", prop: "extracts", explaintext: "1", redirects: "1", titles: page });
      const text = e.query?.pages?.[0]?.extract || "";
      const plot = plotSection(text);
      if (plot.length < 300) continue;
      const url = `https://en.wikipedia.org/wiki/${encodeURIComponent(page.replace(/ /g, "_"))}`;
      const found = { page, url, plot };
      if (introMatches(text)) {
        log(`Found plot on Wikipedia: "${page}" (${plot.split(/\s+/).length} words)`);
        return { ...found, confirmed: true };
      }
      fallback ??= found;
    }
  }
  if (fallback) {
    log(`Using Wikipedia page "${fallback.page}" (year/language not confirmed - check it's the right movie).`);
    return fallback;
  }
  throw new Error(`No Wikipedia plot found for "${title}". Add an SRT, or check the title and year.`);
}
