import type { Locale } from "../config";

/** Navneområder, som synkrone hjælpere (`syncT`, `sharedT`) læser. */
export const TEXT_NAMESPACES = [
  "enterpriseReports",
  "serverSync",
  "sharedExport",
  "sharedFormat",
  "sharedLabels",
  "sharedReports",
] as const;

export type TextNamespace = (typeof TEXT_NAMESPACES)[number];

export interface TextMessages {
  /** Sproget, teksterne er på (i browseren altid sidens). */
  locale: Locale;
  messages: Record<string, unknown>;
}
