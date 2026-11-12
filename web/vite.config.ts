/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: { modulePreload: { polyfill: false }, rollupOptions: { output: { manualChunks: (id: string) => (id.includes("node_modules") ? "vendor" : undefined) } } },
  server: { fs: { allow: [".."] } },
  test: { environment: "jsdom", setupFiles: ["./src/setup.ts"], globals: true, css: false },
});
