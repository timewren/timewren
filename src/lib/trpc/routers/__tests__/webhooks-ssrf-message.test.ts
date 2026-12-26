/**
 * SSRF-fejlen fra webhooks.create vises på brugerens sprog, aldrig som den rå
 * kode (#1406).
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));

import { webhooksRouter } from "@/lib/trpc/routers/webhooks";
import { router } from "@/lib/trpc/trpc";
import { BL_USER_ID, makeTimeDb } from "@/test/billed-entry-mocks";

const testRouter = router({ webhooks: webhooksRouter });

describe("webhooks.create: http-adresse", () => {
  it.each([
    ["da", "URL skal bruge HTTPS"],
    ["en", "URL must use HTTPS"],
  ])("%s: %s", async (locale, message) => {
    const { db } = makeTimeDb([]);
    db.query.members.findFirst = async () => ({
      id: "bl-member",
      organizationId: "bl-org",
      userId: BL_USER_ID,
      role: "admin",
    });
    const caller = testRouter.createCaller({
      session: { user: { id: BL_USER_ID, email: "bl@test.local" } },
      db,
      headers: new Headers({ cookie: `locale=${locale}` }),
    } as never);
    await expect(
      caller.webhooks.create({
        name: "Test",
        url: "http://example.com/hook",
        events: ["time_entry.created"],
      }),
    ).rejects.toThrow(message);
  });
});
