import { MobileNav, Sidebar } from "@/components/sidebar";
import { TopBar } from "@/components/top-bar";
import { APP } from "@/config/app";
import { env } from "@/config/env";
import { navCounts } from "@/db/views";

/**
 * Application chrome: a compact left rail, a top bar that says where you are,
 * and a generous content column on a light neutral canvas.
 *
 * Spacious without wasting space — the whitespace is in the gutters and between
 * sections, not inside the data.
 */
export async function AppShell({ children }: { children: React.ReactNode }) {
  const simulationMode = env.AI_MODE !== "live";
  const counts = await navCounts();

  return (
    <div className="flex min-h-screen bg-background text-foreground">
      <Sidebar counts={counts} />

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar simulationMode={simulationMode} />
        <MobileNav />

        <main className="mx-auto w-full max-w-[1400px] flex-1 px-5 py-7 lg:px-8">
          {children}
        </main>

        <footer className="mt-4 border-t border-border">
          <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-x-3 gap-y-1 px-5 py-4 text-[11px] text-muted-foreground lg:px-8">
            <span className="font-mono">{APP.service}</span>
            <span aria-hidden>·</span>
            <span>
              Prototype built on synthetic data. Not connected to any Razorpay
              system and not tax advice.
            </span>
            {APP.dataIsSynthetic ? (
              <span className="ml-auto rounded-md border border-warning-border bg-warning-subtle px-2 py-0.5 text-[10.5px] font-medium text-warning">
                Synthetic data
              </span>
            ) : null}
          </div>
        </footer>
      </div>
    </div>
  );
}
