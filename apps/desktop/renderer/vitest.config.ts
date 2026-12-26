/*
 * Purpose: Configures isolated renderer tests and their DOM/setup environment.
 * Used by:
 *   Loaded by Vitest through apps/desktop/renderer/package.json scripts.
 */
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    setupFiles: "./src/test/setup.ts",
    clearMocks: true,
    restoreMocks: true,
    printConsoleTrace: false,
  },
});
