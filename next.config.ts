import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /**
   * better-sqlite3 is a native addon: bundling it breaks the runtime lookup of
   * better_sqlite3.node. Keep it (and the Prisma packages that load it) external
   * to the server bundle so Node resolves them from node_modules at runtime.
   */
  serverExternalPackages: [
    "better-sqlite3",
    "@prisma/client",
    "@prisma/adapter-better-sqlite3",
  ],
};

export default nextConfig;
