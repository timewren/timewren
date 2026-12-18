export function turnstileSiteKey(): string | null {
  return process.env.TURNSTILE_SECRET_KEY?.trim()
    ? process.env.TURNSTILE_SITE_KEY?.trim() || null
    : null;
}
