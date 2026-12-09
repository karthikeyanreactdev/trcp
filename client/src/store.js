// What the page has open (recap step, script, settings, theme…) is kept on the Mac in
// workspace/state.json, not in the browser. It is read once before the app starts; every
// change is written back (debounced per key).
const cache = {};
const timers = {};
// Keys older versions kept in the browser's localStorage: moved to disk once, then removed.
const OLD_KEYS = ["recap.cfg", "recap.script", "recap.step", "recap.meta", "recap.movie", "recap.theme", "app.mode", "chapters.open"];

export async function initStore() {
  let state = null;
  // The server may be restarting (it reloads when its code changes): retry for a while.
  for (let i = 0; i < 20 && !state; i++) {
    try {
      const r = await fetch("/api/state");
      if (r.ok) state = await r.json();
    } catch {
      /* not up yet */
    }
    if (!state) await new Promise((res) => setTimeout(res, 500));
  }
  Object.assign(cache, state || {});
  try {
    for (const k of OLD_KEYS) {
      const v = localStorage.getItem(k);
      if (v == null) continue;
      if (!(k in cache)) {
        try {
          setItem(k, JSON.parse(v));
        } catch {
          setItem(k, v);
        }
      }
      localStorage.removeItem(k);
    }
  } catch {
    /* no localStorage */
  }
}

export const getItem = (key) => cache[key];

export function setItem(key, value) {
  if (value === undefined) value = null;
  if (JSON.stringify(cache[key] ?? null) === JSON.stringify(value)) return;
  if (value === null) delete cache[key];
  else cache[key] = value;
  clearTimeout(timers[key]);
  timers[key] = setTimeout(() => {
    fetch(`/api/state/${encodeURIComponent(key)}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ value: cache[key] ?? null }),
    }).catch(() => {});
  }, 400);
}
