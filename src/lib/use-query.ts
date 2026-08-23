"use client";

import { usePathname } from "next/navigation";

/**
 * The current query string, read in a way that is safe inside a **layout**.
 *
 * `useSearchParams()` cannot be used here: layouts are not given search params,
 * so the hook suspends and its Suspense boundary never resolves — the fallback
 * stays on screen forever. `usePathname()` does work in a layout and re-renders
 * on every navigation, which is the signal we need; the query itself is then read
 * straight off `window.location`.
 *
 * Server-render returns an empty value, so active state is a progressive
 * enhancement that appears on hydration rather than a hydration mismatch.
 */
export function useQueryParam(key: string): string | null {
  // Subscribes this component to navigation.
  usePathname();
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get(key);
}
