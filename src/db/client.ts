import { PrismaClient } from "@prisma/client";
import { env } from "@/config/env";

/**
 * Single Prisma client, memoised on `globalThis` so Next.js hot reloads in
 * development do not open a new SQLite handle on every recompile.
 *
 * Prisma reaches SQLite through its own precompiled query engine — there is no
 * native npm addon here, which is what keeps `npm install` working on a clean
 * clone without a C++ toolchain.
 */
const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

export const prisma: PrismaClient =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

if (env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
