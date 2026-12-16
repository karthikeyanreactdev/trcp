// Sign in with a GFTN account: email + password, behind a Cloudflare Turnstile check.
// Ported from the MyGFTN mobile app's login screen (email/password only for now).
//
// The Turnstile widget runs in GFTN's hosted page (its origin is the one whitelisted for the site
// key), shown in an iframe; the page posts {type: token|error|expired} back to this window.
import { useEffect, useRef, useState } from "react";

let session = { required: false, signedIn: false, user: null };

export async function loadSession() {
  for (let i = 0; i < 20; i++) {
    try {
      const r = await fetch("/api/auth/session");
      if (r.ok) return (session = await r.json());
    } catch {
      /* server restarting */
    }
    await new Promise((res) => setTimeout(res, 500));
  }
  throw new Error("The server is not answering.");
}

export const currentSession = () => session;

export async function signOut() {
  await fetch("/api/auth/signout", { method: "POST" }).catch(() => {});
  location.reload();
}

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

export function SignIn({ config, onSignedIn }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [captcha, setCaptcha] = useState("");
  const [resetKey, setResetKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const ready = emailOk && password.length > 0 && !!captcha && !busy;

  async function submit(e) {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/auth/signin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password, captchaToken: captcha }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || `Sign-in failed (${r.status})`);
      onSignedIn(body.user);
    } catch (err) {
      setError(err.message);
      // a Turnstile token is single use: get a fresh one for the next try
      setCaptcha("");
      setResetKey((k) => k + 1);
      setBusy(false);
    }
  }

  return (
    <div className="authpage">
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
      </form>
    </div>
  );
}

export function AccountRow() {
  const { required, user } = session;
  if (!required || !user) return null;
  return (
    <div className="accountrow">
      <span title={user.email}>{user.name || user.email}</span>
      <button className="ghost sm" onClick={signOut}>
        Sign out
      </button>
    </div>
  );
}
