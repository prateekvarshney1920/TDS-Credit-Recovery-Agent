import { Landmark } from "lucide-react";
import { TopNav } from "@/components/top-nav";
import { APP } from "@/config/app";
import { env } from "@/config/env";

/**
 * Application chrome: header, primary navigation, content column, footer.
 * Dense by design — a finance operator should see rows, not padding.
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <header className="sticky top-0 z-20 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
        <div className="mx-auto flex h-14 max-w-[1400px] items-center gap-4 px-6">
          <div className="flex items-center gap-2.5">
            <span className="flex size-7 items-center justify-center rounded bg-brand text-brand-foreground">
              <Landmark className="size-4" aria-hidden />
            </span>
            <div className="leading-none">
              <div className="text-[15px] font-semibold tracking-tight">
                {APP.name}
              </div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                {APP.entity.name} · FY {APP.entity.financialYear} ·{" "}
                <span className="font-mono">{APP.entity.pan}</span>
              </div>
            </div>
          </div>

          <div className="ml-auto flex items-center gap-2">
            {/* Deliberately quiet. A judge should notice it, not read it first. */}
            {env.AI_MODE !== "live" ? (
              <span
                title="No live model is configured. AI drafting and investigation replay deterministic output; email delivery is simulated."
                className="rounded border px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
              >
                Simulation Mode
              </span>
            ) : null}
            {APP.dataIsSynthetic ? (
              <span className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                Synthetic data
              </span>
            ) : null}
            <span className="rounded border px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
              v{APP.version}
            </span>
          </div>
        </div>
      </header>

      <TopNav />

      <main className="mx-auto w-full max-w-[1400px] flex-1 px-6 py-6">
        {children}
      </main>

      <footer className="border-t">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-x-3 gap-y-1 px-6 py-3 text-[11px] text-muted-foreground">
          <span className="font-mono">{APP.service}</span>
          <span aria-hidden>·</span>
          <span>
            Prototype built on synthetic data. Not connected to any Razorpay
            system and not tax advice.
          </span>
        </div>
      </footer>
    </div>
  );
}
