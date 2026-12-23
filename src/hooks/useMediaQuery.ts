"use client";

import { useCallback, useSyncExternalStore } from "react";

/**
 * Om mediequeryen passer lige nu; følger ændringer af vinduet. Til når kun ét
 * af to layouts skal tegnes, og `hidden md:block` ville tegne begge.
 */
export function useMediaQuery(query: string, serverValue = false): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => serverValue,
  );
}
