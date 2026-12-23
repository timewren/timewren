/**
 * Gemte modelnavne, som udbyderen har lukket (eller lukker), oversættes når
 * kaldet laves. Den gemte indstilling ændres aldrig. Gælder kun på udbyderens
 * egen adresse: på andre endpoints bestemmer serveren selv, hvad navnet betyder.
 *
 * Delt mellem serveren og indstillingssiden, så ingen server-imports her.
 * Kilder: developers.openai.com/api/docs/deprecations og
 * platform.claude.com/docs/en/about-claude/model-deprecations (december 2026).
 */
import { DEFAULT_OPENAI_MODEL } from "./openai-models";

/** Lille, billig model til de korte tolkningskald; tænkning kan slås fra. */
export const DEFAULT_ANTHROPIC_MODEL = "claude-haiku-5-5";

/**
 * Afløser for alle lukkede Sonnet-modeller og Anthropic-presettets model.
 * Tænkning kan ikke slås fra på den, se provider.ts.
 */
export const ANTHROPIC_SONNET_MODEL = "claude-sonnet-5-6";

export type AIVendor = "openai" | "anthropic";

export const VENDOR_BASE_URLS: Record<AIVendor, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
};

const RETIRED: Record<AIVendor, Record<string, string>> = {
  openai: Object.fromEntries(
    [
      "gpt-4o",
      "gpt-4o-2024-08-06",
      "gpt-4o-2024-11-20",
      "gpt-4o-mini",
      "gpt-4o-mini-2024-07-18",
      "gpt-4.1",
      "gpt-4.1-2025-04-14",
      "gpt-4.1-mini",
      "gpt-4.1-mini-2025-04-14",
      "gpt-4.1-nano",
      "gpt-4.1-nano-2025-04-14",
      "gpt-4o-2024-05-13",
      "gpt-4",
      "gpt-4-0613",
      "gpt-4-0125-preview",
      "gpt-4-turbo",
      "gpt-4-turbo-2024-04-09",
      "gpt-4-turbo-preview",
      "gpt-3.5-turbo",
      "gpt-3.5-turbo-0125",
      "gpt-3.5-turbo-1106",
    ].map((model) => [model, DEFAULT_OPENAI_MODEL]),
  ),
  anthropic: {
    ...Object.fromEntries(
      [
        "claude-sonnet-4-5",
        "claude-sonnet-4-5-20250929",
        "claude-sonnet-4-0",
        "claude-sonnet-4-20250514",
        "claude-3-7-sonnet-latest",
        "claude-3-7-sonnet-20250219",
        "claude-3-5-sonnet-latest",
        "claude-3-5-sonnet-20240620",
        "claude-3-5-sonnet-20241022",
        "claude-3-sonnet-20240229",
      ].map((model) => [model, ANTHROPIC_SONNET_MODEL]),
    ),
    ...Object.fromEntries(
      [
        "claude-3-5-haiku-latest",
        "claude-3-5-haiku-20241022",
        "claude-3-haiku-20240307",
      ].map((model) => [model, DEFAULT_ANTHROPIC_MODEL]),
    ),
    "claude-opus-4-0": "claude-opus-4-8",
    "claude-opus-4-20250514": "claude-opus-4-8",
    "claude-opus-4-1": "claude-opus-4-8",
    "claude-opus-4-1-20250805": "claude-opus-4-8",
    // Anthropic anbefaler Opus 5.6/5.5 efter 4.5, men på dem kan tænkning
    // ikke slås fra, og den ville æde de små tokenlofter i appens kald
    "claude-opus-4-5": "claude-opus-4-8",
    "claude-opus-4-5-20251101": "claude-opus-4-8",
    "claude-3-opus-20240229": "claude-opus-4-8",
  },
};

/**
 * Går kaldet til OpenAI eller Anthropic selv? En udfyldt adresse afgør det;
 * uden adresse gør udbyderen.
 */
export function aiVendor(
  provider: string,
  baseUrl: string | null | undefined,
): AIVendor | null {
  if (provider === "mistral") return null;
  if (!baseUrl) {
    return provider === "openai" || provider === "anthropic" ? provider : null;
  }
  try {
    const { protocol, host } = new URL(baseUrl);
    if (protocol !== "https:") return null;
    if (host === "api.openai.com") return "openai";
    if (host === "api.anthropic.com") return "anthropic";
    return null;
  } catch {
    return null;
  }
}

/** Modellen, der kaldes i stedet for den gemte, eller null uden udskiftning */
export function modelReplacement(
  provider: string,
  baseUrl: string | null | undefined,
  model: string | null | undefined,
): string | null {
  const vendor = aiVendor(provider, baseUrl);
  if (!vendor || !model || !Object.hasOwn(RETIRED[vendor], model)) return null;
  return RETIRED[vendor][model];
}
