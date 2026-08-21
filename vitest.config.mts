import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    setupFiles: ["./vitest.setup.mts"],
    /**
     * SQLite allows a single writer. The persistence and API suites both write to
     * the same database file, and running test files in parallel workers makes
     * them fight over the write lock. Serialising files costs a few seconds and
     * removes a whole class of flake.
     */
    fileParallelism: false,
    /**
     * A persisting reconciliation writes roughly 4,000 cases, events and links,
     * which takes a few seconds against SQLite. The 5 second default is not
     * enough for the persistence and API suites.
     */
    testTimeout: 60_000,
    hookTimeout: 60_000,
    include: ["src/**/*.test.ts"],
    exclude: ["src/generated/**", "node_modules/**"],
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
});
