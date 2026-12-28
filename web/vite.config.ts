import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  // Find the packages of lazily loaded parts at the start; finding one later reloads the page.
  optimizeDeps: { entries: ["index.html", "src/**/*.{ts,tsx}"] },
  clearScreen: false,
  // The app reads its files from disk, so download size is no concern; mermaid and elk (1.5 MB) load only for a diagram.
  build: { target: "es2022", cssMinify: "lightningcss", chunkSizeWarningLimit: 1600 },
});
