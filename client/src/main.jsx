import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import Portal from "./Portal.jsx";
import "./styles.css";
import { initStore } from "./store.js";
import { SignIn } from "./SignIn.jsx";
import { keepFresh, loadConfig, onSignOut, restore } from "./gftn/session.js";

const root = createRoot(document.getElementById("root"));

// "#/…" (or nothing) is the forums portal; anything else (#shorts5/<id>, …) is the studio.
const inPortal = () => !location.hash || location.hash === "#" || location.hash.startsWith("#/");

let storeReady = null;
let shown = null;
let config = null;
let signedIn = false;

async function show() {
  if (config.required && !signedIn) {
    shown = "signin";
    return root.render(
      <SignIn
        config={config}
        onSignedIn={() => {
          signedIn = true;
          keepFresh();
          if (!location.hash.startsWith("#shorts")) location.hash = "#/";
          show();
        }}
      />,
    );
  }
  const want = inPortal() ? "portal" : "studio";
  if (want === shown) return;
  shown = want;
  if (want === "portal") return root.render(<Portal />);
  // Load what was open last time from the Mac before showing the studio.
  await (storeReady ||= initStore());
  root.render(<App key={Date.now()} />);
}

// A request this app's server turns away (token gone or refused): back to sign-in.
const plainFetch = window.fetch.bind(window);
window.fetch = async (...args) => {
  const r = await plainFetch(...args);
  if (r.status === 401 && signedIn && String(args[0]?.url ?? args[0]).startsWith("/")) {
    const body = await r.clone().json().catch(() => ({}));
    if (body.signedOut && !(await restore())) {
      signedIn = false;
      show();
    }
  }
  return r;
};

onSignOut(() => {
  signedIn = false;
  shown = null;
  show();
});
window.addEventListener("hashchange", () => show());

loadConfig()
  .then(async (c) => {
    config = c;
    signedIn = !c.required || (await restore());
    if (signedIn) keepFresh();
    show();
  })
  .catch((e) => root.render(<p style={{ padding: 24 }}>{e.message}</p>));
