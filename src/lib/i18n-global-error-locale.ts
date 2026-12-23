/**
 * Sproget på global-error: cookien, når siden har en tekst på det; ellers
 * engelsk. Uden cookie er TimeTrack dansk og TimeWren engelsk.
 */
export function globalErrorLocale<T extends string>(
  cookie: string,
  brandId: "timetrack" | "timewren",
  available: readonly T[],
): T | "da" | "en" {
  const code = cookie.match(/(?:^|;\s*)locale=([a-z]{2})/)?.[1];
  if (!code) return brandId === "timetrack" ? "da" : "en";
  return (available as readonly string[]).includes(code) ? (code as T) : "en";
}
