/**
 * Collects which model answered and how many tokens it used, so callers can
 * write it to aiProcessingLogs without changing every AI function's result.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { AIClient } from "./provider";

export interface AIMeter {
  /** null when no model was called (rule-based result) */
  model: string | null;
  tokens: number | null;
}

const storage = new AsyncLocalStorage<AIMeter>();

export function createAIMeter(): AIMeter {
  return { model: null, tokens: null };
}

/** Run `fn`; every AI call inside it is recorded on `meter`, also if it fails */
export function meterAI<T>(meter: AIMeter, fn: () => T): T {
  return storage.run(meter, fn);
}

export function meteredClient(client: AIClient): AIClient {
  const meter = storage.getStore();
  if (!meter) return client;
  return {
    provider: client.provider,
    model: client.model,
    source: client.source,
    complete: async (request) => {
      meter.model = client.model;
      const result = await client.complete(request);
      const { inputTokens, outputTokens } = result.usage ?? {};
      if (inputTokens != null || outputTokens != null) {
        meter.tokens =
          (meter.tokens ?? 0) + (inputTokens ?? 0) + (outputTokens ?? 0);
      }
      return result;
    },
  };
}

/** aiProcessingLogs.model is varchar(50); custom model names may be longer */
export function logModelName(model: string): string {
  return model.slice(0, 50);
}
