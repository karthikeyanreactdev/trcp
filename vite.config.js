import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: "client",
  plugins: [react()],
  build: { outDir: "../dist", emptyOutDir: true },
  server: {
    port: 5173,
    proxy: {
      "/api": `http://localhost:${process.env.API_PORT || 5174}`,
      "/files": `http://localhost:${process.env.API_PORT || 5174}`,
      "/chapter-files": `http://localhost:${process.env.API_PORT || 5174}`,
      "/shorts-files": `http://localhost:${process.env.API_PORT || 5174}`,
      "/shorts-tpl": `http://localhost:${process.env.API_PORT || 5174}`,
      "/shorts3-files": `http://localhost:${process.env.API_PORT || 5174}`,
      "/shorts4-files": `http://localhost:${process.env.API_PORT || 5174}`,
      "/shorts5-files": `http://localhost:${process.env.API_PORT || 5174}`,
      "/music-library": `http://localhost:${process.env.API_PORT || 5174}`,
    },
  },
});
