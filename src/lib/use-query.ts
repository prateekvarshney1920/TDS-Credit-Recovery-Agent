"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

/**
 * The current query string, read in a way that is safe inside a **layout**.
 *
 * `useSearchParams()` cannot be used here: layouts are not given search params,
 * so the hook suspends and its Suspense boundary never resolves — the fallback
 * stays on screen forever. `usePathname()` does work in a layout and re-renders
 * on every navigation, which is the signal we need; the query itself is then read
 * off `window.location`.
 *
 * The read happens in an effect rather than during render. Reading it inline
 * would make the first client render disagree with the server HTML (which has no
 * query at all) and trip a hydration error. So the value starts null everywhere,
 * then settles after mount: active state is a progressive enhancement.
 */
export function useQueryParam(key: string): string | null {
  // Subscribes this component to navigation.
  const pathname = usePathname();
  const [value, setValue] = useState<string | null>(null);

  useEffect(() => {
    setValue(new URLSearchParams(window.location.search).get(key));
  }, [key, pathname]);

  return value;
}
