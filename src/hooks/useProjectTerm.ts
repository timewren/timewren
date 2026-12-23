"use client";

import { useModules } from "@/hooks/useModules";
import { isTradeIndustry, projectTermKey } from "@/lib/org/industry";

/**
 * Ordet for et projekt i organisationens branche: "sag" for håndværk,
 * ellers "projekt". `isTrade` styrer også, om sagsfelterne (materialer,
 * kørsel, billeder, timeseddel) vises åbne som standard. Kun standarder:
 * funktionerne findes for alle brancher.
 */
export function useProjectTerm(): {
  isTrade: boolean;
  term: "project" | "job";
} {
  const { industry } = useModules();
  return { isTrade: isTradeIndustry(industry), term: projectTermKey(industry) };
}
