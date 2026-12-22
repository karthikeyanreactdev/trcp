// The app's addresses (plain paths; the server answers each with the same page):
//   /programs   /programs/<id>[/projects|/settings]   new UI: GFTN programs; one program's tabs
//   /programs/<id>/p/<project>                 new UI: a session's project (player, transcript, speakers, Signals)
//   /forums   /forums/<id>   /forums/<id>/new      GFTN forums
//   /signals  /signals/<id>                        Signals v1 and one of its projects
//   /settings                                     AI, models, storage and appearance, for every tool
//   /shorts5/<id> (and /shorts4, /shorts3, /shorts, /chapters, /recap)   the other tools
import { useEffect, useState } from "react";
import { PROGRAMS_ONLY } from "./ui.js";

const TOOLS = { settings: "settings", signals: "signals1", shorts5: "shorts5", shorts4: "shorts4", shorts3: "shorts3", shorts: "shorts", chapters: "chapters", recap: "recap" };
// /programs: the new UI's name for the forums list
const PAGE = new RegExp(`^/(programs|forums|${Object.keys(TOOLS).join("|")})(/|$)`);
const CHANGED = "app:route";

export const inStudio = () => !PROGRAMS_ONLY && PAGE.test(location.pathname) && !/^\/(forums|programs)(\/|$)/.test(location.pathname);
// Which top-bar section the address belongs to: Events, Studio or Settings.
export const sectionOf = () => (!inStudio() ? "events" : location.pathname.startsWith("/settings") ? "settings" : "studio");
export const toolOf = () => TOOLS[location.pathname.split("/")[1]] || "signals1";
export const toolPath = (mode) => `/${Object.keys(TOOLS).find((k) => TOOLS[k] === mode) || "signals"}`;

export function go(path, { replace = false } = {}) {
  if (path === location.pathname && !location.hash) return;
  history[replace ? "replaceState" : "pushState"](null, "", path);
  window.dispatchEvent(new Event(CHANGED));
}

export function onRoute(fn) {
  window.addEventListener("popstate", fn);
  window.addEventListener(CHANGED, fn);
  return () => {
    window.removeEventListener("popstate", fn);
    window.removeEventListener(CHANGED, fn);
  };
}

// Old "#…" links and "/" go to their plain address.
function tidy() {
  const h = location.hash;
  const m = /^#\/forum\/([\w-]+)(\/new)?$/.exec(h) || /^#(signals1|shorts[345]?)(\/[\w-]+)?$/.exec(h);
  if (h.startsWith("#/forum/") && m) return go(`/forums/${m[1]}${m[2] || ""}`, { replace: true });
  if (m) return go(toolPath(m[1]) + (m[2] || ""), { replace: true });
  // new UI, step 1: every other page is hidden, so every address shows Programs
  if (PROGRAMS_ONLY && !/^\/programs(\/[\w-]+(\/(projects|settings|p\/[\w-]+(\/(settings|shorts|graphic|gshorts))?))?)?$/.test(location.pathname)) return go("/programs", { replace: true });
  if (h === "#/" || !PAGE.test(location.pathname)) go("/forums", { replace: true });
}

// Links to the app's own pages change the page without loading it again. Files (videos,
// downloads) and links opened in a new tab are left to the browser.
export function startRouter() {
  tidy();
  window.addEventListener("hashchange", tidy);
  if (PROGRAMS_ONLY) window.addEventListener("popstate", tidy);
  document.addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest?.("a[href]");
    if (!a || a.target || a.hasAttribute("download") || a.origin !== location.origin || !PAGE.test(a.pathname)) return;
    e.preventDefault();
    go(a.pathname);
  });
}

// A studio's open project, from and to the address: opening one adds a step for Back.
export function useOpenId(mode) {
  const base = toolPath(mode);
  const read = () => (location.pathname.startsWith(`${base}/`) && /^[\w-]+$/.exec(location.pathname.slice(base.length + 1))?.[0]) || null;
  const [id, setId] = useState(read);
  useEffect(() => onRoute(() => setId(read())), [base]);
  return [id, (next) => go(next ? `${base}/${next}` : base)];
}
