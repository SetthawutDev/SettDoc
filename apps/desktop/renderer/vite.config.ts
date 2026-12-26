/*
 * Purpose: Configures renderer compilation with relative asset URLs suitable for the packaged file-based renderer.
 * Used by:
 *   Loaded by Vite through apps/desktop/renderer/package.json scripts.
 */
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "./",
  plugins: [react()],
  build: {
    outDir: "dist",
  },
});
