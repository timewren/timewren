/** Er strengen en tidszone, `Intl` kender? Ellers kaster `Intl.DateTimeFormat`. */
export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
