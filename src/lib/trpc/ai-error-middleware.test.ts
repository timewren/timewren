/**
 * Selve middlewaren (#1355/#1406): en AI-fejl fra en procedure når klienten
 * som en oversat BAD_REQUEST, ikke som en intern fejl.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));

import { AIConsentRequiredError } from "@/lib/ai/provider";
import { protectedProcedure, router } from "@/lib/trpc/trpc";
import { BL_USER_ID, makeTimeDb } from "@/test/billed-entry-mocks";

const testRouter = router({
  consent: protectedProcedure.query(() => {
    throw new AIConsentRequiredError();
  }),
  other: protectedProcedure.query(() => {
    throw new Error("boom");
  }),
});

function caller() {
  return testRouter.createCaller({
    session: { user: { id: BL_USER_ID, email: "bl@test.local" } },
    db: makeTimeDb([]).db,
    headers: null,
  } as never);
}

describe("tRPC-middleware: AI-fejl", () => {
  it("oversætter manglende samtykke til BAD_REQUEST", async () => {
    await expect(caller().consent()).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("har ikke givet AI lov"),
    });
  });

  it("lader andre fejl være interne", async () => {
    await expect(caller().other()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "boom",
    });
  });
});
