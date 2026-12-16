import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 127.0.0.1, not localhost: the API listens on IPv4 only, and "localhost" may resolve to ::1 first.
const api = `http://127.0.0.1:${process.env.API_PORT || 5174}`;

export default defineConfig({
  root: "client",
  plugins: [react()],
  build: { outDir: "../dist", emptyOutDir: true },
  server: {
    port: 5173,
    proxy: {
      "/api": api,
      "/gftn": api,
      "/files": api,
      "/chapter-files": api,
      "/shorts-files": api,
      "/shorts-tpl": api,
      "/shorts3-files": api,
      "/shorts4-files": api,
      "/shorts5-files": api,
      "/signals1-files": api,
      "/music-library": api,
    },
  },
});
