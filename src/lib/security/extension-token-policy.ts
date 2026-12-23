/**
 * Levetid for extension-tokens uden refresh-token (#1303). Ingen server-
 * imports, så web-UI'et kan vise tallet. Reglerne står i extension-token.ts.
 */
export const EXTENSION_TOKEN_IDLE_DAYS = 90;
export const EXTENSION_TOKEN_IDLE_MS =
  EXTENSION_TOKEN_IDLE_DAYS * 24 * 60 * 60 * 1000;
