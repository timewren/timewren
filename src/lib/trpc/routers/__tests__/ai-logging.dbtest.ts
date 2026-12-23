/**
 * The AI log records the model that answered, the tokens it used and the
 * organization. Requires TT_DB_TESTS=1 and DATABASE_URL to a throwaway
 * database.
 */
import { desc, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { aiProcessingLogs, organizationAiSettings } from "@/lib/db/schema";
import {
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

vi.mock("@/lib/ai/provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/provider")>()),
  createAIClient: (config: { model: string; provider: string }) => ({
    provider: config.provider,
    model: config.model,
    source: "org",
    complete: async () => ({
      text: JSON.stringify({ hours: 2, date: "2026-12-21" }),
      model: config.model,
      provider: config.provider,
      usage: { inputTokens: 120, outputTokens: 30 },
      latencyMs: 1,
    }),
  }),
}));

const enabled = process.env.TT_DB_TESTS === "1";

describe.skipIf(!enabled)("AI processing log", () => {
  it("stores the real model, the token count and the organization", async () => {
    const account = await seedAccount();
    const model = "m".repeat(100);
    await db.insert(organizationAiSettings).values({
      organizationId: account.orgId,
      dataConsent: true,
      provider: "openai-compatible",
      baseUrl: "https://ai.example.com/v1",
      model,
    } as never);

    await webCaller(account).ai.parseTimeEntry({
      text: "Ringede med Acme",
      today: "2026-12-22",
    });

    const [row] = await db
      .select()
      .from(aiProcessingLogs)
      .where(eq(aiProcessingLogs.userId, account.userId))
      .orderBy(desc(aiProcessingLogs.createdAt));
    expect(row).toMatchObject({
      operation: "parse_time_entry",
      status: "success",
      model: model.slice(0, 50),
      tokenCount: 150,
      organizationId: account.orgId,
    });
  });
});
