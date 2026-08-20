import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* No overrides needed: Prisma 6 talks to SQLite through its own precompiled
     query engine, so there is no native addon to keep out of the server bundle. */
};

export default nextConfig;
