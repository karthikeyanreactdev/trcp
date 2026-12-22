// The bar across the top of every page after sign-in: the three places (Events, Studio, Settings)
// and who is signed in (name, picture, Sign out). The colour theme is chosen in Settings.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Icon from "./Icon.jsx";
import { SignIn } from "./SignIn.jsx";
import { onRoute, sectionOf } from "./route.js";
import { PROGRAMS_ONLY } from "./ui.js";
import { getConfig, getUser, signOut } from "./gftn/session.js";

// System / Light / Dark. Kept in this browser, because the sign-in page needs it before anyone is
// signed in (client/index.html applies it before the page draws). Light until changed.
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
    return "light";
  }
}

export function ThemeSwitch() {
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
    <div className="themecards" role="radiogroup" aria-label="Colour theme">
      {THEMES.map((t) => (
        <button key={t.id} role="radio" aria-checked={theme === t.id} className={theme === t.id ? "on" : ""} onClick={() => choose(t.id)}>
          <span className={`themeswatch ${t.id}`} aria-hidden="true" />
          <span className="themelabel"><Icon name={t.icon} size={14} /> {t.label}</span>
        </button>
      ))}
    </div>
  );
}

// Dark / light, in the account menu (same saved choice as the Settings theme cards)
function ModeToggle() {
  const [mode, setMode] = useState(() => (document.documentElement.dataset.theme === "light" ? "light" : "dark"));
  function choose(id) {
    setMode(id);
    document.documentElement.dataset.theme = id;
    try {
      localStorage.setItem(THEME_KEY, id);
    } catch {
      /* no localStorage */
    }
  }
  return (
    <div className="modetoggle" role="radiogroup" aria-label="Appearance">
      {[["dark", "moon", "Dark"], ["light", "sun", "Light"]].map(([id, icon, label]) => (
        <button key={id} type="button" role="radio" aria-checked={mode === id} className={mode === id ? "on" : ""} onClick={() => choose(id)}>
          <Icon name={icon} size={14} /> {label}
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
          <ModeToggle />
          <button className="ghost" onClick={signOut}>Sign out</button>
        </div>
      )}
    </div>
  );
}

// new UI, step 1: only Programs (Studio and Settings are hidden, not removed)
const PROGRAMS = [{ id: "events", href: "/programs", icon: "calendar", label: "Programs" }];
const PLACES = PROGRAMS_ONLY ? PROGRAMS : [
  { id: "events", href: "/forums", icon: "calendar", label: "Events" },
  { id: "studio", href: "/signals", icon: "film", label: "Studio" },
  { id: "settings", href: "/settings", icon: "gear", label: "Settings" },
];

export function AppBar() {
  const [here, setHere] = useState(sectionOf);
  useEffect(() => onRoute(() => setHere(sectionOf())), []);
  return (
    <header className="appbar">
      <a className="brand" href={PROGRAMS_ONLY ? "/programs" : "/forums"} aria-label="ClipForge Studio">
        <div className="logo" aria-hidden="true">C</div>
        <div className="brandname">
          <b>ClipForge</b>
          <span>Studio</span>
        </div>
      </a>
      <nav aria-label="Main">
        {PLACES.map((p) => (
          <a key={p.id} href={p.href} className={here === p.id ? "on" : ""} aria-current={here === p.id ? "page" : undefined}>
            <Icon name={p.icon} size={15} /> {p.label}
          </a>
        ))}
      </nav>
      <div className="appbarend">
        <Account />
      </div>
    </header>
  );
}
