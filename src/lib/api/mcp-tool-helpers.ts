/** Building blocks shared by the MCP tool modules */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  IDEMPOTENCY_KEY_MAX,
  IDEMPOTENCY_KEY_MIN,
  runOnce,
} from "@/lib/api/idempotency";
import type { ToolContext } from "@/lib/api/mcp-types";

export const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

/** Adds something, or changes it in a way that can be changed back */
export const WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

/** The same call twice gives the same result */
export const WRITE_IDEMPOTENT = { ...WRITE, idempotentHint: true } as const;

/** Cannot be undone; clients ask the user first */
export const DESTRUCTIVE = { ...WRITE, destructiveHint: true } as const;

export const isoDate = z.iso.date().describe("YYYY-MM-DD");

const requiredKey = z
  .string()
  .min(IDEMPOTENCY_KEY_MIN)
  .max(IDEMPOTENCY_KEY_MAX);

const KEY_HINT =
  "A unique value (for example a UUID). Reuse it if you retry: within 24 hours the same key returns the first result instead of doing it again";

export const requiredIdempotencyKey = requiredKey.describe(KEY_HINT);
export const optionalIdempotencyKey = requiredKey.optional().describe(KEY_HINT);

export const json = (data: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(data) }],
});

export const day = (date: Date | null | undefined) =>
  date?.toISOString().slice(0, 10) ?? null;

export function identityFrom(ctx: ToolContext) {
  const extra = ctx.http?.authInfo?.extra ?? {};
  return {
    userId: String(extra.userId ?? ""),
    organizationId:
      typeof extra.organizationId === "string"
        ? extra.organizationId
        : undefined,
  };
}

/** A key that was used on one object must not pass for a change to another */
export function assertSameTarget(usedOn: string, id: string): void {
  if (usedOn !== id) {
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "idempotencyKey: already used for another object, so nothing was changed. Send a new key.",
    });
  }
}

/** Run a create once per key; a repeated call loads what the first one made */
export function once<T extends { id: string }>(
  extra: ToolContext,
  scope: string,
  key: string | undefined,
  run: () => Promise<T>,
  load: (id: string) => Promise<T>,
): Promise<T> {
  return runOnce(identityFrom(extra), scope, key, {
    run,
    idOf: (created) => created.id,
    replay: load,
  });
}
