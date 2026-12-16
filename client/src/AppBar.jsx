// The bar across the top of every page after sign-in: the two places (Events, Studio), the
// colour theme, and who is signed in (name, picture, Sign out).
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Icon from "./Icon.jsx";
import { SignIn } from "./SignIn.jsx";
import { inStudio, onRoute } from "./route.js";
import { getConfig, getUser, signOut } from "./gftn/session.js";

// System / Light / Dark. Kept in this browser, because the sign-in page needs it before anyone is
// signed in (client/index.html applies it before the page draws). Dark until changed.
const THEMES = [
  { id: "system", icon: "monitor", label: "Match system" },
  { id: "light", icon: "sun", label: "Light mode" },
  { id: "dark", icon: "moon", label: "Dark mode" },
];
const THEME_KEY = "clipforge.theme";
function savedTheme() {
  try {
    const t = localStorage.getItem(THEME_KEY);
    return THEMES.some((x) => x.id === t) ? t : "dark";
  } catch {
    return "dark";
  }
}

function ThemeSwitch() {
  const [theme, setTheme] = useState(savedTheme);
  function choose(id) {
    setTheme(id);
    if (id === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = id;
    try {
      localStorage.setItem(THEME_KEY, id);
    } catch {
      /* no localStorage */
    }
  }
  return (
    <div className="themeseg" role="radiogroup" aria-label="Colour theme">
      {THEMES.map((t) => (
        <button key={t.id} role="radio" aria-checked={theme === t.id} aria-label={t.label} title={t.label} className={theme === t.id ? "on" : ""} onClick={() => choose(t.id)}>
          <Icon name={t.icon} size={14} />
        </button>
      ))}
    </div>
  );
}

const initials = (name) => {
  const w = String(name || "").split("@")[0].split(/[\s._+-]+/).filter(Boolean);
  return ((w[0]?.[0] || "?") + (w.length > 1 ? w[w.length - 1][0] : "")).toUpperCase();
};

// The GFTN profile picture, or the person's initials when there is none (or it does not load).
function Avatar({ user }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="avatar" aria-hidden="true">
      {user.avatarUrl && !failed ? <img src={user.avatarUrl} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} /> : initials(user.name || user.email)}
    </span>
  );
}

function Account() {
  const user = getUser();
  const [open, setOpen] = useState(false);
  const [login, setLogin] = useState(false);
  const box = useRef(null);
  const button = useRef(null);
  useEffect(() => {
    if (!open) return;
    const away = (e) => !box.current?.contains(e.target) && setOpen(false);
    const esc = (e) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  // Sign-in is not required (AUTH=off): the studio works as it is; signing in opens the events.
  if (!user) {
    return (
      <>
        <button className="sm" onClick={() => setLogin(true)}>Log in</button>
        {login && createPortal(<SignIn config={getConfig()} onSignedIn={() => location.reload()} onClose={() => setLogin(false)} />, document.body)}
      </>
    );
  }
  const name = user.name || user.email || "Signed in";
  return (
    <div className="account" ref={box}>
      <button ref={button} className="accountbtn" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-label={`Account: ${name}`}>
        <span className="accountname">{name}</span>
        <Avatar user={user} />
      </button>
      {open && (
        <div className="accountmenu">
          <b>{name}</b>
          {user.email && user.email !== name && <span>{user.email}</span>}
          <button className="ghost" onClick={signOut}>Sign out</button>
        </div>
      )}
    </div>
  );
}

export function AppBar() {
  const [studio, setStudio] = useState(inStudio);
  useEffect(() => onRoute(() => setStudio(inStudio())), []);
  return (
    <header className="appbar">
      <a className="brand" href="/forums" aria-label="ClipForge Studio">
        <div className="logo" aria-hidden="true">C</div>
        <div className="brandname">
          <b>ClipForge</b>
          <span>Studio</span>
        </div>
      </a>
      <nav aria-label="Main">
        <a href="/forums" className={studio ? "" : "on"} aria-current={studio ? undefined : "page"}>Events</a>
        <a href="/signals" className={studio ? "on" : ""} aria-current={studio ? "page" : undefined}>Studio</a>
      </nav>
      <div className="appbarend">
        <ThemeSwitch />
        <Account />
      </div>
    </header>
  );
}
