import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import "./styles.css";
import { initStore } from "./store.js";

// Load what was open last time from the Mac before showing the app.
initStore().then(() => createRoot(document.getElementById("root")).render(<App />));
