import { defineConfig } from "vite";

// The server (port 3100) serves the built files; `vite web` dev server proxies the API to it.
export default defineConfig({
  root: import.meta.dirname,
  build: { outDir: "dist", emptyOutDir: true },
  server: { proxy: { "/api": "http://127.0.0.1:3100" } },
});
