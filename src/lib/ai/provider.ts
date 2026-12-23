/**
 * Det ene, udbyder-neutrale AI-lag (#1355). Alle AI-kald i appen går herigennem.
 *
 * - Udbydere: OpenAI, Anthropic, Mistral (EU) og enhver OpenAI-kompatibel
 *   server (Ollama, vLLM, LM Studio …) via Vercel AI SDK.
 * - Opslag: organisationens AI-indstilling → medlemmets egen nøgle (BYOK) →
 *   serverens AI (kun hvor funktionen tillader det, eller AI_SYSTEM_FOR_ALL).
 * - Samtykke: hører brugeren til en organisation, sendes ingen tekst til en
 *   model, før organisationen har slået "AI må behandle vores data" til.
 * - Kill switch: AI_ENGINE=openai-legacy kører OpenAI-kompatible udbydere
 *   gennem den gamle `openai`-klient i stedet for AI SDK.
 */
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateText, type LanguageModel, Output } from "ai";
import {
  ANTHROPIC_SONNET_MODEL,
  aiVendor,
  DEFAULT_ANTHROPIC_MODEL,
  modelReplacement,
  VENDOR_BASE_URLS,
} from "./model-replacements";
import { DEFAULT_OPENAI_MODEL } from "./openai-models";

export const AI_PROVIDERS = [
  "openai",
  "anthropic",
  "mistral",
  "openai-compatible",
] as const;
export type AIProviderKind = (typeof AI_PROVIDERS)[number];

export type AIConfigSource = "org" | "user" | "system";

export interface AIConfig {
  provider: AIProviderKind;
  model: string;
  apiKey: string | null;
  baseUrl: string | null;
  source: AIConfigSource;
}

export interface AIChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AIChatRequest {
  system?: string;
  messages: AIChatMessage[];
  /** Bed modellen om et JSON-objekt (OpenAIs json_object-tilstand o.l.) */
  json?: boolean;
  temperature?: number;
  maxTokens?: number;
}

export interface AIUsage {
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface AIChatResult {
  text: string;
  model: string;
  provider: AIProviderKind;
  usage: AIUsage;
  latencyMs: number;
}

export interface AIClient {
  provider: AIProviderKind;
  model: string;
  source: AIConfigSource;
  complete(request: AIChatRequest): Promise<AIChatResult>;
}

/** Konteksten et AI-kald foretages i. Uden kontekst: ingen AI. */
export interface AIContext {
  userId: string;
  /** Aktiv organisation; udelades den, slås brugerens primære org op */
  orgId?: string | null;
  /** Må serverens AI bruges, hvis hverken org eller bruger har sin egen? */
  allowSystem?: boolean;
}

/**
 * Bruger-id, fuld kontekst, eller en færdig AIClient (tests og spike-målingen,
 * hvor samtykket er afgjort på forhånd).
 */
export type AIContextInput = string | AIContext | AIClient | null | undefined;

export function isAIClient(input: unknown): input is AIClient {
  return (
    typeof input === "object" &&
    input !== null &&
    typeof (input as AIClient).complete === "function"
  );
}

export function toAIContext(input: AIContextInput): AIContext | null {
  if (!input || isAIClient(input)) return null;
  return typeof input === "string" ? { userId: input } : input;
}

/** Standardmodel pr. udbyder, når intet er valgt */
export const DEFAULT_MODELS: Record<AIProviderKind, string> = {
  openai: DEFAULT_OPENAI_MODEL,
  anthropic: DEFAULT_ANTHROPIC_MODEL,
  mistral: "mistral-small-latest",
  "openai-compatible": "qwen3:4b",
};

export const DEFAULT_MODEL = DEFAULT_MODELS.openai;

export const MISTRAL_BASE_URL = "https://api.mistral.ai/v1";

/** SDK-standarden er 10 minutter; en hængende udbyder må ikke holde en request åben. */
export const AI_REQUEST_TIMEOUT_MS = 60_000;

export class AIConsentRequiredError extends Error {
  readonly code = "AI_CONSENT_REQUIRED";
  constructor() {
    super(
      "Organisationen har ikke givet AI lov til at behandle data. En administrator kan slå det til under Indstillinger → AI.",
    );
    this.name = "AIConsentRequiredError";
  }
}

export class AINotConfiguredError extends Error {
  readonly code = "AI_NOT_CONFIGURED";
  constructor() {
    super(
      "Konfigurer din egen API-nøgle under Indstillinger → AI for at bruge AI-funktioner.",
    );
    this.name = "AINotConfiguredError";
  }
}

export function isAIProviderKind(value: unknown): value is AIProviderKind {
  return (
    typeof value === "string" &&
    (AI_PROVIDERS as readonly string[]).includes(value)
  );
}

/**
 * Oversætter brugerens gamle udbyderfelt ('system' | 'openai' | 'custom') og
 * de nye værdier til en udbyder. 'custom' og 'openai' med egen URL er en
 * OpenAI-kompatibel server.
 */
export function normalizeUserProvider(
  provider: string | null | undefined,
  baseUrl: string | null | undefined,
): AIProviderKind | null {
  if (!provider || provider === "system") return null;
  if (provider === "custom") return "openai-compatible";
  if (provider === "openai" && baseUrl) return "openai-compatible";
  return isAIProviderKind(provider) ? provider : null;
}

export function aiEngine(): "ai-sdk" | "openai-legacy" {
  return process.env.AI_ENGINE === "openai-legacy" ? "openai-legacy" : "ai-sdk";
}

/**
 * Serverens egen AI fra miljøet. OPENAI_API_KEY alene giver OpenAI som før;
 * AI_PROVIDER/AI_BASE_URL/AI_MODEL/AI_API_KEY peger fx på en lokal Ollama.
 */
export function systemAIConfig(
  env: Record<string, string | undefined> = process.env,
): AIConfig | null {
  const provider: AIProviderKind = isAIProviderKind(env.AI_PROVIDER)
    ? env.AI_PROVIDER
    : "openai";
  const apiKey =
    env.AI_API_KEY || (provider === "openai" ? env.OPENAI_API_KEY : undefined);
  const baseUrl = env.AI_BASE_URL || null;
  if (provider === "openai-compatible" ? !baseUrl : !apiKey) return null;
  return {
    provider,
    model: env.AI_MODEL || DEFAULT_MODELS[provider],
    apiKey: apiKey ?? null,
    baseUrl,
    source: "system",
  };
}

export function createLanguageModel(
  config: AIConfig,
  options: { fetch?: typeof fetch } = {},
): LanguageModel {
  const apiKey = config.apiKey ?? undefined;
  const fetchImpl = options.fetch;
  // Uden nøgle falder OpenAI- og Anthropic-adapterne tilbage til serverens
  // OPENAI_API_KEY/ANTHROPIC_API_KEY. Det må aldrig ske for en org- eller
  // brugerkonfiguration, der kan pege på en fremmed adresse.
  if (!apiKey && config.provider !== "openai-compatible") {
    throw new AINotConfiguredError();
  }
  switch (config.provider) {
    case "openai":
      return createOpenAI({
        apiKey,
        baseURL: config.baseUrl ?? undefined,
        fetch: fetchImpl,
      }).chat(config.model);
    case "anthropic":
      return createAnthropic({
        apiKey,
        baseURL: config.baseUrl ?? undefined,
        fetch: fetchImpl,
      })(config.model);
    case "mistral":
      return createOpenAICompatible({
        name: "mistral",
        baseURL: config.baseUrl || MISTRAL_BASE_URL,
        apiKey,
        includeUsage: true,
        supportsStructuredOutputs: true,
        fetch: fetchImpl,
      }).chatModel(config.model);
    case "openai-compatible": {
      if (!config.baseUrl) throw new AINotConfiguredError();
      return createOpenAICompatible({
        name: "local",
        baseURL: config.baseUrl,
        // Ollama o.l. kræver ingen nøgle; udelad headeren helt
        apiKey: apiKey || undefined,
        includeUsage: true,
        fetch: fetchImpl,
      }).chatModel(config.model);
    }
  }
}

function isOpenAILuna(config: AIConfig): boolean {
  return config.provider === "openai" && DEFAULT_OPENAI_MODEL === config.model;
}

/** Tænkning er slået til som standard og ville æde de små tokenlofter. */
function isAnthropicDefault(config: AIConfig): boolean {
  return (
    config.provider === "anthropic" && config.model === DEFAULT_ANTHROPIC_MODEL
  );
}

function isAnthropicSonnet(config: AIConfig): boolean {
  return (
    config.provider === "anthropic" && config.model === ANTHROPIC_SONNET_MODEL
  );
}

/**
 * Sonnet 5.6 tænker altid, og tænkningen tæller med i max_tokens. Anthropics
 * anbefalede ekstra plads til korte kald ved effort "low".
 */
const SONNET_THINKING_HEADROOM = 1024;

/**
 * Konfigurationen, kaldet faktisk laves med: lukkede modeller erstattes, og
 * OpenAIs eller Anthropics adresse gemt som "andet endpoint" bruger
 * udbyderens egen adapter (Anthropics OpenAI-lag afviser temperature og
 * json_object på nye modeller).
 */
export function resolveCallConfig(config: AIConfig): AIConfig {
  const vendor = aiVendor(config.provider, config.baseUrl);
  if (!vendor) return config;
  const model =
    modelReplacement(config.provider, config.baseUrl, config.model) ??
    config.model;
  return config.provider === "openai-compatible"
    ? { ...config, provider: vendor, model, baseUrl: VENDOR_BASE_URLS[vendor] }
    : { ...config, model };
}

async function completeWithAISDK(
  config: AIConfig,
  request: AIChatRequest,
  options: { fetch?: typeof fetch },
): Promise<AIChatResult> {
  const started = Date.now();
  const result = await generateText({
    model: createLanguageModel(config, options),
    system: request.system,
    messages: request.messages,
    // Sonnet-leddet er et værn: AI SDK'en udelader selv temperature i dag.
    temperature:
      isAnthropicDefault(config) || isAnthropicSonnet(config)
        ? undefined
        : request.temperature,
    maxOutputTokens:
      isAnthropicSonnet(config) && request.maxTokens !== undefined
        ? request.maxTokens + SONNET_THINKING_HEADROOM
        : request.maxTokens,
    abortSignal: AbortSignal.timeout(AI_REQUEST_TIMEOUT_MS),
    // Anthropic har ingen json-tilstand uden skema; prompten beder om JSON.
    // Med Output.json() ville SDK'en afvise et svar pakket i ```json.
    ...(request.json && config.provider !== "anthropic"
      ? { output: Output.json() }
      : {}),
    ...(isOpenAILuna(config)
      ? { providerOptions: { openai: { reasoningEffort: "none" } } }
      : {}),
    ...(isAnthropicDefault(config)
      ? { providerOptions: { anthropic: { thinking: { type: "disabled" } } } }
      : {}),
    ...(isAnthropicSonnet(config)
      ? { providerOptions: { anthropic: { effort: "low" } } }
      : {}),
  });
  return {
    text: result.text,
    model: config.model,
    provider: config.provider,
    usage: {
      inputTokens: result.usage.inputTokens ?? null,
      outputTokens: result.usage.outputTokens ?? null,
    },
    latencyMs: Date.now() - started,
  };
}

async function completeWithLegacyOpenAI(
  config: AIConfig,
  request: AIChatRequest,
  options: { fetch?: typeof fetch },
): Promise<AIChatResult> {
  const OpenAI = (await import("openai")).default;
  const client = new OpenAI({
    apiKey: config.apiKey || "not-needed",
    baseURL:
      config.baseUrl ||
      (config.provider === "mistral" ? MISTRAL_BASE_URL : undefined),
    timeout: AI_REQUEST_TIMEOUT_MS,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const started = Date.now();
  const luna = isOpenAILuna(config);
  const response = await client.chat.completions.create({
    model: config.model,
    messages: [
      ...(request.system
        ? [
            {
              role: luna ? ("developer" as const) : ("system" as const),
              content: request.system,
            },
          ]
        : []),
      ...request.messages,
    ],
    ...(request.json ? { response_format: { type: "json_object" } } : {}),
    temperature: request.temperature,
    ...(luna
      ? {
          reasoning_effort: "none" as const,
          max_completion_tokens: request.maxTokens,
        }
      : { max_tokens: request.maxTokens }),
  });
  return {
    text: response.choices[0]?.message?.content ?? "",
    model: config.model,
    provider: config.provider,
    usage: {
      inputTokens: response.usage?.prompt_tokens ?? null,
      outputTokens: response.usage?.completion_tokens ?? null,
    },
    latencyMs: Date.now() - started,
  };
}

/** Ren fabrik (ingen DB): bruges af opslaget nedenfor, tests og målingen. */
export function createAIClient(
  config: AIConfig,
  options: { fetch?: typeof fetch; engine?: "ai-sdk" | "openai-legacy" } = {},
): AIClient {
  const engine = options.engine ?? aiEngine();
  const call = resolveCallConfig(config);
  return {
    provider: config.provider,
    model: call.model,
    source: config.source,
    complete: async (request) => {
      const result =
        engine === "openai-legacy" && call.provider !== "anthropic"
          ? await completeWithLegacyOpenAI(call, request, options)
          : await completeWithAISDK(call, request, options);
      // Udadtil er det stadig den udbyder, der er gemt i indstillingen
      return { ...result, provider: config.provider };
    },
  };
}

/**
 * Plukker JSON ud af et modelsvar. Modeller uden json-tilstand (fx Anthropic
 * og mindre lokale modeller) pakker gerne svaret i ```json … ``` eller tekst.
 */
export function parseJsonFromModel(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
    const candidate =
      fenced?.[1] ??
      trimmed.slice(trimmed.indexOf("{"), trimmed.lastIndexOf("}") + 1);
    if (!candidate) throw new Error("AI'en svarede ikke med gyldig JSON");
    try {
      return JSON.parse(candidate);
    } catch {
      throw new Error("AI'en svarede ikke med gyldig JSON");
    }
  }
}
