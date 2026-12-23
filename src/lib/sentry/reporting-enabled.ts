/** Sendes browserfejl til fejlsporingen? Selvhostede installationer gør det ikke som standard. */
export function isBrowserReportingEnabled(): boolean {
  return (
    process.env.NEXT_PUBLIC_SENTRY_BROWSER_ENABLED !== "false" &&
    Boolean(process.env.NEXT_PUBLIC_SENTRY_DSN)
  );
}
