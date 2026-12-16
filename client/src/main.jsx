import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import "./styles.css";
import { initStore } from "./store.js";
import { SignIn, loadSession } from "./SignIn.jsx";

const root = createRoot(document.getElementById("root"));

// Load what was open last time from the Mac before showing the app.
const start = () => initStore().then(() => root.render(<App />));

// A signed-out session (expired, or signed out in another tab) answers 401: back to sign-in.
const plainFetch = window.fetch.bind(window);
window.fetch = async (...args) => {
  const r = await plainFetch(...args);
  if (r.status === 401 && !String(args[0]?.url ?? args[0]).includes("/api/auth/")) {
    const body = await r.clone().json().catch(() => ({}));
    if (body.signedOut) location.reload();
  }
  return r;
};

loadSession()
  .then((s) => {
    if (!s.required || s.signedIn) return start();
    root.render(
      <SignIn
        config={s}
        onSignedIn={async () => {
          await loadSession();
          start();
        }}
      />,
    );
  })
  .catch((e) => root.render(<p style={{ padding: 24 }}>{e.message}</p>));
