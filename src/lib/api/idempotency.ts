/**
 * Safe retries for creates in the public API and MCP: the same key from the
 * same user and organization within 24 hours answers with the object the first
 * call created. Uses the token API's claim table (ext/idempotency.ts).
 */
import { db } from "@/lib/db";
import { withIdempotencyKey } from "@/lib/trpc/routers/ext/idempotency";

export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";
export const IDEMPOTENCY_KEY_MIN = 8;
export const IDEMPOTENCY_KEY_MAX = 64;

export interface ApiIdentity {
  userId: string;
  organizationId: string | null | undefined;
}

/** `run` answered without creating anything (validation error, preview) */
class NothingCreated<T> {
  constructor(readonly result: T) {}
}

export async function runOnce<T>(
  identity: ApiIdentity,
  /** Up to 32 characters, one per kind of create */
  scope: string,
  key: string | undefined,
  options: {
    run: () => Promise<T>;
    /** The created id, or undefined when the result created nothing */
    idOf: (result: T) => Promise<string | undefined> | string | undefined;
    replay: (id: string) => Promise<T>;
  },
): Promise<T> {
  if (!key) return options.run();
  try {
    const outcome = await withIdempotencyKey<{ result: T; id: string }>(
      db,
      { userId: identity.userId, orgId: identity.organizationId ?? null },
      scope,
      key,
      {
        create: async () => {
          const result = await options.run();
          const id = await options.idOf(result);
          if (!id) throw new NothingCreated(result);
          return { result, id };
        },
        idOf: (created) => created.id,
        replay: async (id) => ({ result: await options.replay(id), id }),
      },
    );
    return outcome.result;
  } catch (error) {
    if (error instanceof NothingCreated) return error.result as T;
    throw error;
  }
}

/** The created object's id; an invoice from time entries nests it */
export function createdId(data: unknown): string | undefined {
  const d = data as { id?: string; invoice?: { id?: string } } | undefined;
  return d?.id ?? d?.invoice?.id;
}

/**
 * The answer to a repeated "invoice from time entries": the draft the first
 * call made, in the same envelope.
 */
export async function replayedInvoice<
  T extends { amount: string | null; hoursWithoutRate: number },
>(load: () => Promise<T>) {
  const invoice = await load();
  return {
    invoice,
    totalAmount: Number(invoice.amount),
    hoursWithoutRate: invoice.hoursWithoutRate,
  };
}
