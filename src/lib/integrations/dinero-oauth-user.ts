/**
 * Kontoen i Dineros OAuth-flow. Callbacken er en cross-site POST uden
 * sessions-cookie, så /start gemmer kontoens id i en cookie. Værdien signeres
 * sammen med flowets state: cookies kan sættes frit af den, der sender
 * requesten, så et bart id ville lade alle koble deres Dinero på en andens
 * konto.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { getSigningSecret } from "@/lib/security/signing-secret";

function sign(userId: string, state: string): string {
  return createHmac("sha256", getSigningSecret())
    .update(`dinero-oauth-user:${state}:${userId}`)
    .digest("base64url");
}

export function signDineroOAuthUser(userId: string, state: string): string {
  return `${userId}.${sign(userId, state)}`;
}

/** Kontoens id, eller null hvis værdien ikke er signeret til denne state. */
export function verifyDineroOAuthUser(
  value: string | undefined,
  state: string,
): string | null {
  const dot = value?.lastIndexOf(".") ?? -1;
  if (!value || dot < 1) return null;
  const userId = value.slice(0, dot);
  const given = Buffer.from(value.slice(dot + 1));
  const expected = Buffer.from(sign(userId, state));
  return given.length === expected.length && timingSafeEqual(given, expected)
    ? userId
    : null;
}
