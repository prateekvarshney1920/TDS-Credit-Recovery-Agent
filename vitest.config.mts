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
    /**
     * Teardown is heavier than any single test: a suite that ingested the revised
     * statement deletes ~1,580 credit rows plus the cases, links and events built
     * on top of them, all as sequential SQLite deletes. 60 seconds was enough
     * until the UI read-layer suite added a third pass over the same tables.
     */
    hookTimeout: 180_000,
    include: ["src/**/*.test.ts"],
    exclude: ["src/generated/**", "node_modules/**"],
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
});
