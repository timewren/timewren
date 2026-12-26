/**
 * Generisk OpenID Connect-login (Authelia, Keycloak, Authentik, Zitadel, …)
 * til selvhostede instanser. Rene funktioner uden db-import, så de kan testes
 * uden database og bruges af både auth-instanserne, /api/auth/providers og
 * kontoindstillingerne.
 *
 * Udbyderen registreres via better-auths genericOAuth-plugin (1.7), der gør
 * den til en almindelig social provider: login går via `signIn.social`,
 * kobling via `linkSocial`, og callbacken er `/api/auth/callback/oidc`.
 *
 * Env-navne følger brandet som de andre udbydere (social-providers.ts):
 * OIDC_DISCOVERY_URL for TimeTrack/selvhost, TIMEWREN_OIDC_DISCOVERY_URL for
 * TimeWren. Udbyderen er kun registreret, når discovery-URL, client id og
 * client secret alle er sat og URL'en er gyldig.
 */

import { APIError, createAuthMiddleware } from "better-auth/api";
import {
  type GenericOAuthConfig,
  genericOAuth,
} from "better-auth/plugins/generic-oauth";
import { decodeJwt } from "jose";
import type { BrandKey } from "@/lib/brands/registry";
import { brandEnvPrefix } from "./brand-env";

/** Provider-id i better-auth og i accounts.provider_id. */
export const OIDC_PROVIDER_ID = "oidc";

/** Knaptekst når OIDC_PROVIDER_NAME ikke er sat. */
export const OIDC_DEFAULT_NAME = "SSO";

export const OIDC_DEFAULT_SCOPES = ["openid", "profile", "email"] as const;

type OidcEnvSuffix =
  | "DISCOVERY_URL"
  | "CLIENT_ID"
  | "CLIENT_SECRET"
  | "PROVIDER_NAME"
  | "SCOPES";

/** Env-navnet for en OIDC-nøgle, fx TIMEWREN_OIDC_CLIENT_ID. */
export function oidcEnvName(brand: BrandKey, suffix: OidcEnvSuffix): string {
  return `${brandEnvPrefix(brand)}OIDC_${suffix}`;
}

/** process.env eller et udsnit af det (tests). */
type OidcEnv = Readonly<Record<string, string | undefined>>;

export interface OidcSettings {
  discoveryUrl: string;
  clientId: string;
  clientSecret: string;
  /** Vises på login-knappen ("Fortsæt med <name>"). */
  name: string;
  scopes: string[];
}

export type OidcSettingsResult =
  | { status: "off" }
  | { status: "invalid"; reason: string }
  | { status: "ok"; settings: OidcSettings };

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Discovery-URL'en skal være https. http accepteres kun mod localhost, så
 * en lokal udviklings-IdP kan bruges uden certifikat.
 */
function discoveryUrlError(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "is not a valid URL";
  }
  // better-auth logger adressen, når udbyderen ikke svarer.
  if (url.username || url.password) return "must not contain a password";
  if (url.protocol === "https:") return null;
  if (url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname)) return null;
  return "must use https (http is only allowed for localhost)";
}

/** Scopes adskilt af mellemrum eller komma; "openid" tilføjes altid. */
export function parseOidcScopes(value: string | undefined): string[] {
  const scopes = (value ?? "").split(/[\s,]+/).filter(Boolean);
  if (scopes.length === 0) return [...OIDC_DEFAULT_SCOPES];
  return scopes.includes("openid") ? scopes : ["openid", ...scopes];
}

/** Brandets OIDC-opsætning fra env. */
export function readOidcSettings(
  brand: BrandKey,
  env: OidcEnv = process.env,
): OidcSettingsResult {
  const read = (suffix: OidcEnvSuffix) =>
    (env[oidcEnvName(brand, suffix)] ?? "").trim();

  const discoveryUrl = read("DISCOVERY_URL");
  const clientId = read("CLIENT_ID");
  const clientSecret = read("CLIENT_SECRET");

  if (!discoveryUrl && !clientId && !clientSecret) return { status: "off" };

  const missing = (
    [
      ["DISCOVERY_URL", discoveryUrl],
      ["CLIENT_ID", clientId],
      ["CLIENT_SECRET", clientSecret],
    ] as const
  )
    .filter(([, value]) => !value)
    .map(([suffix]) => oidcEnvName(brand, suffix));
  if (missing.length > 0) {
    return { status: "invalid", reason: `${missing.join(", ")} not set` };
  }

  const urlError = discoveryUrlError(discoveryUrl);
  if (urlError) {
    return {
      status: "invalid",
      reason: `${oidcEnvName(brand, "DISCOVERY_URL")} ${urlError}`,
    };
  }

  return {
    status: "ok",
    settings: {
      discoveryUrl,
      clientId,
      clientSecret,
      name: read("PROVIDER_NAME") || OIDC_DEFAULT_NAME,
      scopes: parseOidcScopes(read("SCOPES")),
    },
  };
}

/** Brandets OIDC-opsætning, eller null når den er slået fra eller ugyldig. */
export function oidcSettings(
  brand: BrandKey,
  env: OidcEnv = process.env,
): OidcSettings | null {
  const result = readOidcSettings(brand, env);
  return result.status === "ok" ? result.settings : null;
}

/**
 * Konfigurationen til better-auths genericOAuth-plugin.
 *
 * - `requireIdTokenVerification`: udbyderen registreres kun, når discovery
 *   leverer issuer og JWKS, så id_tokenet altid verificeres (signatur, iss,
 *   aud, nonce). En utilgængelig IdP kan ikke nedgradere til uverificeret
 *   afkodning.
 * - `accountSubject`: pluginet verificerer id_tokenet, når det er der, men
 *   falder tilbage til userinfo, hvis udbyderen slet ikke sender et. Uden
 *   id_token er kontonøglen derfor tom, og better-auth afviser loginnet.
 *   Udstederen er en del af nøglen: `sub` er kun entydig hos én udsteder, så
 *   et skift af udbyder må ikke give en fremmed en andens konto.
 * - `mapProfileToUser`: kun standardclaimet `email_verified` tæller. Pluginet
 *   ville ellers lade et claim ved navn `emailVerified` vinde over det.
 * - PKCE er slået til (better-auths default, men eksplicit her).
 * - Ingen automatisk RP-initieret logout: `signOut()` rydder kun TimeWren-
 *   sessionen, som ved de andre udbydere.
 * - Kontoen linkes kun automatisk til en eksisterende bruger, når IdP'en
 *   melder e-mailen verificeret (`email_verified`), fordi "oidc" ikke er i
 *   trustedProviders.
 */
export function oidcGenericOAuthConfig(
  settings: OidcSettings,
): GenericOAuthConfig {
  return {
    providerId: OIDC_PROVIDER_ID,
    name: settings.name,
    discoveryUrl: settings.discoveryUrl,
    requireIdTokenVerification: true,
    accountSubject: ({ tokens }) => {
      if (!tokens.idToken) return "";
      const { iss, sub } = decodeJwt(tokens.idToken);
      return iss && sub ? `${iss}|${sub}` : "";
    },
    mapProfileToUser: ({ email_verified }) => ({
      emailVerified: email_verified === true || email_verified === "true",
    }),
    clientId: settings.clientId,
    clientSecret: settings.clientSecret,
    scopes: settings.scopes,
    pkce: true,
    disableProviderLogout: true,
  };
}

/**
 * Pluginet, som auth-instansen bruger. To afvigelser fra genericOAuth:
 *
 * - Discovery hentes ved første login i stedet for ved opstart. Pluginets
 *   egen `init` venter uden tidsgrænse, og alle kald til auth venter på den,
 *   så en udbyder, der ikke svarer, ville spærre alt login. Hentningen går
 *   via pluginets eget genforsøg, som har en tidsgrænse på 10 sekunder.
 *   `genericOAuthPendingDiscovery` er pluginets interne felt; forsvinder det
 *   ved en opgradering, fejler hele oidc-flow.test.ts.
 * - Login og kobling med et id_token direkte fra klienten afvises. Den vej har
 *   hverken PKCE eller en nonce, der er bundet til browseren, og bruges ikke.
 */
export function oidcPlugin(settings: OidcSettings) {
  const config = oidcGenericOAuthConfig(settings);
  const plugin = genericOAuth({ config: [config] });
  return {
    ...plugin,
    init: async () => ({
      context: {
        genericOAuthPendingDiscovery: new Map([[config.providerId, config]]),
      },
    }),
    hooks: {
      before: [
        ...plugin.hooks.before,
        {
          matcher: (ctx: {
            body?: { provider?: unknown; idToken?: unknown };
          }) =>
            ctx.body?.provider === OIDC_PROVIDER_ID &&
            ctx.body.idToken !== undefined,
          handler: createAuthMiddleware(async () => {
            throw new APIError("BAD_REQUEST", {
              message: "Sign in through the identity provider's login page",
            });
          }),
        },
      ],
    },
  };
}
