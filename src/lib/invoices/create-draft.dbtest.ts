import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { db, withReservedConnection } from "@/lib/db";
import { integrationSyncLogs } from "@/lib/db/schema";
import { AccountingFakes } from "@/lib/trpc/routers/__tests__/accounting-fakes";
import { seedInvoice } from "@/lib/trpc/routers/__tests__/accounting-seed";
import { createDraftOnce } from "./create-draft";

const enabled = process.env.TT_DB_TESTS === "1";

const seed = async () => {
  const { acc, invoice } = await seedInvoice(new AccountingFakes());
  const log = (values: {
    operation: string;
    status: string;
    metadata: object;
  }) =>
    db.insert(integrationSyncLogs).values({
      userId: acc.userId,
      organizationId: acc.orgId,
      integrationType: "billy",
      ...values,
      metadata: { invoiceId: invoice.id, ...values.metadata },
    });
  const attempts = () =>
    db
      .select({ status: integrationSyncLogs.status })
      .from(integrationSyncLogs)
      .where(
        and(
          eq(integrationSyncLogs.operation, "create_invoice_draft"),
          sql`${integrationSyncLogs.metadata}->>'invoiceId' = ${invoice.id}`,
        ),
      );
  return { invoice, log, attempts };
};

/** The rest is in invoice-export-once.dbtest.ts, through the exports. */
describe.skipIf(!enabled)("createDraftOnce", () => {
  it("creates nothing on another connection than the one with the lock", async () => {
    const { invoice, attempts } = await seed();
    const create = vi.fn(async () => ({}));
    await expect(
      createDraftOnce({
        db,
        provider: "billy",
        invoice,
        lockPid: -1,
        find: async () => null,
        create,
        link: async () => undefined,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(create).not.toHaveBeenCalled();
    expect(await attempts()).toEqual([]);
  });

  it("creates nothing when another attempt began during the lookup", async () => {
    const { invoice, log, attempts } = await seed();
    // From before the attempts were saved: the draft is looked up.
    await log({
      operation: "export_invoice",
      status: "error",
      metadata: { uncertain: true },
    });
    const create = vi.fn(async () => ({}));
    const find = vi.fn(async () => {
      await log({
        operation: "create_invoice_draft",
        status: "partial",
        metadata: {},
      });
      return null;
    });
    await expect(
      withReservedConnection(async (reserved) => {
        const [{ pid }] = await reserved.execute<{ pid: number }>(
          sql`SELECT pg_backend_pid() AS pid`,
        );
        return createDraftOnce({
          db: reserved,
          provider: "billy",
          invoice,
          lockPid: pid,
          find,
          create,
          link: async () => undefined,
        });
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(find).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalled();
    expect(await attempts()).toEqual([{ status: "partial" }]);
  });
});
