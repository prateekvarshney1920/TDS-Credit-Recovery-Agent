import { MobileNav, Sidebar } from "@/components/sidebar";
import { TopBar } from "@/components/top-bar";
import { APP } from "@/config/app";
import { env } from "@/config/env";

/**
 * Application chrome: a compact left rail, a top bar that says where you are,
 * and a content column on a light neutral canvas.
 *
 * Dense by design — a finance operator should see rows, not padding.
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const simulationMode = env.AI_MODE !== "live";

  return (
    <div className="flex min-h-screen bg-background text-foreground">
      <Sidebar />

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar simulationMode={simulationMode} />
        <MobileNav />

        <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-5 lg:px-6">
          {children}
        </main>

        <footer className="border-t border-border">
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-[11px] text-muted-foreground lg:px-6">
            <span className="font-mono">{APP.service}</span>
            <span aria-hidden>·</span>
            <span>
              Prototype built on synthetic data. Not connected to any Razorpay
              system and not tax advice.
            </span>
            {APP.dataIsSynthetic ? (
              <span className="ml-auto rounded border border-warning-border bg-warning-subtle px-2 py-0.5 text-[10.5px] font-medium text-warning">
                Synthetic data
              </span>
            ) : null}
          </div>
        </footer>
      </div>
    </div>
  );
}
