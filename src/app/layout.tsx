import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { AppShell } from "@/components/app-shell";
import { APP } from "@/config/app";
import "./globals.css";

const sans = Geist({
  variable: "--font-sans",
  subsets: ["latin"],
});

const mono = Geist_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: {
    default: APP.name,
    template: `%s · ${APP.shortName}`,
  },
  description:
    "Reconcile a TDS receivable ledger against Form 26AS, investigate mismatches, prioritise recovery, and chase deductors until the credit is recovered.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    // The font variables must sit on <html>: globals.css applies `font-sans` at the
    // html level, so declaring them on <body> would leave it resolving to nothing.
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body className="antialiased">
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
