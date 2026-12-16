// Sign in with a GFTN account: email + password, behind a Cloudflare Turnstile check.
// Ported from the MyGFTN mobile app's login screen (email/password only; sign-up is left out on
// purpose: who may use the studio will be restricted).
//
// The Turnstile widget runs in GFTN's hosted page (its origin is the one whitelisted for the site
// key), shown in an iframe; the page posts {type: token|error|expired} back to this window.
import { useEffect, useRef, useState } from "react";
import { signIn, useToken as signInWithToken } from "./gftn/session.js";

function pageTheme() {
  const t = document.documentElement.dataset.theme;
  if (t === "light" || t === "dark") return t;
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function Turnstile({ pageUrl, siteKey, onToken, resetKey }) {
  const [error, setError] = useState("");
  const origin = new URL(pageUrl).origin;
  const src = new URL(pageUrl);
  if (siteKey) src.searchParams.set("sitekey", siteKey);
  src.searchParams.set("theme", pageTheme());
  src.searchParams.set("size", "normal");
  const frame = useRef(null);

  useEffect(() => {
    const onMessage = (e) => {
      if (e.origin !== origin || e.source !== frame.current?.contentWindow) return;
      let msg;
      try {
        msg = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
      } catch {
        return;
      }
      if (msg?.type === "token" && msg.token) {
        setError("");
        onToken(msg.token);
      } else if (msg?.type === "expired") {
        onToken("");
      } else if (msg?.type === "error") {
        onToken("");
        setError("Verification failed. Reload it and try again.");
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [origin, onToken]);

  return (
    <div className="turnstile">
      <iframe key={resetKey} ref={frame} title="Verification" src={src.toString()} />
      {error && <p className="authmsg err">{error}</p>}
    </div>
  );
}

// For local development (npm run dev) only: the form can open filled in, from
// client/.env.development.local (git-ignored): VITE_LOGIN_EMAIL=… and VITE_LOGIN_PASSWORD=…
// A built app never has these.
const DEFAULT_EMAIL = import.meta.env.DEV ? import.meta.env.VITE_LOGIN_EMAIL || "" : "";
const DEFAULT_PASSWORD = import.meta.env.DEV ? import.meta.env.VITE_LOGIN_PASSWORD || "" : "";

// Paste a GFTN token instead of signing in with email and password.
function TokenForm({ onDone, onCancel, title = "Use a token" }) {
  const [token, setToken] = useState("");
  const [renew, setRenew] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(e) {
    e.preventDefault();
    if (!token.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      onDone(await signInWithToken(token, renew));
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }
  return (
    <form className="authcard" onSubmit={submit} noValidate>
      <h1>{title}</h1>
      <p className="authsub">Paste your GFTN access token. It stays in this browser.</p>
      <div className="field">
        <label htmlFor="auth-token">Access token</label>
        <input id="auth-token" type="password" autoComplete="off" spellCheck={false} autoFocus value={token} onChange={(e) => setToken(e.target.value)} disabled={busy} />
      </div>
      <div className="field">
        <label htmlFor="auth-refresh">Refresh token (optional)</label>
        <input id="auth-refresh" type="password" autoComplete="off" spellCheck={false} value={renew} onChange={(e) => setRenew(e.target.value)} disabled={busy} />
        <span className="authsub tokenhint">With it the app renews your sign-in by itself. Without it you paste a new token when this one ends.</span>
      </div>
      {error && <p className="authmsg err" role="alert">{error}</p>}
      <button type="submit" className="big" disabled={!token.trim() || busy}>{busy ? "Checking…" : "Use this token"}</button>
      <button type="button" className="ghost" onClick={onCancel} disabled={busy}>Cancel</button>
    </form>
  );
}

// The sign-in page; with `onClose` it opens over the page instead (when signing in is optional).
export function SignIn({ config, onSignedIn, onClose }) {
  const page = `authpage${onClose ? " tokenback" : ""}`;
  const [email, setEmail] = useState(DEFAULT_EMAIL);
  const [password, setPassword] = useState(DEFAULT_PASSWORD);
  const [show, setShow] = useState(false);
  const [captcha, setCaptcha] = useState("");
  const [resetKey, setResetKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [paste, setPaste] = useState(false);

  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const ready = emailOk && password.length > 0 && !!captcha && !busy;

  async function submit(e) {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError("");
    try {
      onSignedIn(await signIn({ email, password, captchaToken: captcha }));
    } catch (err) {
      setError(err.message);
      // a Turnstile token is single use: get a fresh one for the next try
      setCaptcha("");
      setResetKey((k) => k + 1);
      setBusy(false);
    }
  }

  if (paste) return <div className={page}><TokenForm onDone={onSignedIn} onCancel={() => setPaste(false)} /></div>;
  return (
    <div className={page}>
      <form className="authcard" onSubmit={submit} noValidate>
        <div className="brand">
          <div className="logo" aria-hidden="true">C</div>
          <div>
            <b>ClipForge</b>
            <span>Studio</span>
          </div>
        </div>
        <h1>Sign in</h1>
        <p className="authsub">Use your GFTN account.</p>

        <div className="field">
          <label htmlFor="auth-email">Email</label>
          <input id="auth-email" type="text" inputMode="email" autoComplete="username" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} disabled={busy} />
          {email && !emailOk && <span className="authhint">Enter a valid email address.</span>}
        </div>
        <div className="field">
          <label htmlFor="auth-password">Password</label>
          <div className="pwrow">
            <input id="auth-password" type={show ? "text" : "password"} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} disabled={busy} />
            <button type="button" className="ghost sm" onClick={() => setShow((v) => !v)} aria-pressed={show}>
              {show ? "Hide" : "Show"}
            </button>
          </div>
        </div>

        {config.turnstilePageUrl ? (
          <Turnstile pageUrl={config.turnstilePageUrl} siteKey={config.turnstileSiteKey} onToken={setCaptcha} resetKey={resetKey} />
        ) : (
          <p className="authmsg err">Verification is not set up (TURNSTILE_PAGE_URL is empty).</p>
        )}

        {error && (
          <p className="authmsg err" role="alert">
            {error}
          </p>
        )}

        <button type="submit" className="big" disabled={!ready}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
        <button type="button" className="ghost" onClick={() => setPaste(true)} disabled={busy}>Paste a token instead</button>
        {onClose && <button type="button" className="ghost" onClick={onClose} disabled={busy}>Cancel</button>}
      </form>
    </div>
  );
}
