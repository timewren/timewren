/**
 * When an accounting system answers 429, "Sync now" stops asking that system,
 * says so once, and goes on with the others. A 429 while the link to a deleted
 * Dinero draft is released also stops the cron, the status check and the export.
 * Every call is counted.
 */
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { integrationSyncLogs, invoices, users } from "@/lib/db/schema";
import { BaseIntegration } from "@/lib/integrations/base";
import { webCaller } from "../ext/__tests__/fixture";
import { AccountingFakes, type FakeRequest } from "./accounting-fakes";
import { type Seeded, seedInvoice } from "./accounting-seed";

vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: (req: Request) => unknown) =>
    handler,
}));

const enabled = process.env.TT_DB_TESTS === "1";
const COUNT = 5;
/** fetchWithRetry tries a call that is answered 429 this many times. */
const ATTEMPTS = 3;
type Provider = FakeRequest["provider"];
const NAMES = { billy: "Billy", dinero: "Dinero", economic: "e-conomic" };
let fakes: AccountingFakes;

const linkTo = (provider: Provider, i: number) =>
  provider === "billy"
    ? { billyInvoiceId: `b-${fakes.prefix}-${i}` }
    : provider === "dinero"
      ? { dineroInvoiceGuid: `d-${fakes.prefix}-${i}` }
      : { economicInvoiceNumber: 700_000 + i };

/** An account with COUNT invoices in each of the systems. */
async function seedLinked(
  providers: Provider[],
  status: "draft" | "sent" = "sent",
) {
  const seeded = await seedInvoice(fakes);
  const [row] = await db
    .select()
    .from(invoices)
    .where(eq(invoices.id, seeded.invoice.id));
  await db.insert(invoices).values(
    providers.flatMap((provider) =>
      Array.from({ length: COUNT }, (_, i) => ({
        ...row,
        ...linkTo(provider, i),
        id: crypto.randomUUID(),
        invoiceNumber: `R-${provider}-${i}`,
        status,
      })),
    ),
  );
  return seeded;
}

const linkedInvoices = async ({ acc }: Pick<Seeded, "acc">) =>
  (
    await db.select().from(invoices).where(eq(invoices.userId, acc.userId))
  ).filter((r) => r.dineroInvoiceGuid);

const syncNow = ({ acc }: Pick<Seeded, "acc">) =>
  webCaller(acc).integrations.batchSyncInvoiceStatus();
const calls = (provider: Provider) =>
  fakes.requests.filter((r) => r.provider === provider);
const tooMany = () => Response.json({}, { status: 429 });

describe.skipIf(!enabled)("when the quota is used", () => {
  beforeEach(() => {
    fakes = new AccountingFakes();
    vi.stubGlobal("fetch", vi.fn(fakes.fetch));
    vi.spyOn(
      BaseIntegration.prototype as unknown as { delay: () => Promise<void> },
      "delay",
    ).mockResolvedValue();
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation(() => {});
    }
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(["billy", "dinero", "economic"] as const)(
    "'Sync now' stops asking %s, says it once and goes on with the others",
    async (provider) => {
      const seeded = await seedLinked(["billy", "dinero", "economic"]);
      fakes.intercept = (r) =>
        r.provider === provider ? tooMany() : undefined;
      const { errors } = await syncNow(seeded);

      expect(calls(provider)).toHaveLength(ATTEMPTS);
      const own = errors.filter((e) => e.startsWith(NAMES[provider]));
      expect(own).toHaveLength(1);
      expect(own[0]).toContain("for mange forespørgsler");
      expect(own[0]).toContain("Resten tages senere");
      expect(own[0]).not.toContain("R-");
      for (const other of ["billy", "dinero", "economic"] as const) {
        if (other === provider) continue;
        expect(calls(other).length).toBeGreaterThanOrEqual(COUNT);
      }
      const [log] = await db
        .select({ message: integrationSyncLogs.errorMessage })
        .from(integrationSyncLogs)
        .where(
          and(
            eq(integrationSyncLogs.userId, seeded.acc.userId),
            eq(integrationSyncLogs.operation, "sync_invoice_status"),
          ),
        );
      expect(log.message?.split("for mange forespørgsler")).toHaveLength(2);
    },
  );

  it("'Sync now' keeps what it did before the quota was used", async () => {
    const seeded = await seedLinked(["dinero"]);
    for (let i = 0; i < COUNT; i++) {
      fakes.dinero.invoices.push({
        Guid: linkTo("dinero", i).dineroInvoiceGuid,
        Status: "Booked",
      });
    }
    fakes.intercept = () => (fakes.requests.length > 2 ? tooMany() : undefined);
    const { checked, errors } = await syncNow(seeded);
    expect(checked).toBe(2);
    expect(errors).toHaveLength(1);
    expect(fakes.requests).toHaveLength(2 + ATTEMPTS);
  });

  describe.each([
    ["the company", "/organizations"],
    ["the client's contact", "/contacts/"],
  ])("and a deleted draft's link needs %s", (_, path) => {
    /** COUNT deleted drafts, where the lookup that releases a link gets 429. */
    async function seedDeletedDrafts() {
      const seeded = await seedLinked(["dinero"], "draft");
      const linked = await linkedInvoices(seeded);
      const exportedAt = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
      // Before the account was logged, the client's contact decides.
      const isOld = path !== "/organizations";
      for (const row of linked) {
        fakes.dinero.deletedInvoices.push({
          Guid: row.dineroInvoiceGuid,
          Status: "Draft",
          DeletedAt: "2026-12-24T10:00:00Z",
        });
        await db.insert(integrationSyncLogs).values({
          userId: seeded.acc.userId,
          organizationId: seeded.acc.orgId,
          integrationType: "dinero",
          operation: isOld ? "export_invoice" : "link_invoice_draft",
          status: "success",
          createdAt: exportedAt,
          metadata: isOld
            ? { invoiceId: row.id, dineroInvoiceGuid: row.dineroInvoiceGuid }
            : {
                invoiceId: row.id,
                externalId: row.dineroInvoiceGuid,
                accountId: "123",
              },
        });
      }
      fakes.intercept = (r) => (r.path.includes(path) ? tooMany() : undefined);
      return { ...seeded, invoiceId: linked[0].id };
    }

    /** One draft was read, the lookup was tried, and nothing came after it. */
    async function expectStopped(seeded: Seeded) {
      expect(calls("dinero")).toHaveLength(1 + ATTEMPTS);
      expect(fakes.writes("dinero")).toHaveLength(0);
      expect(await linkedInvoices(seeded)).toHaveLength(COUNT);
    }

    it("stops 'Sync now'", async () => {
      const seeded = await seedDeletedDrafts();
      const { errors } = await syncNow(seeded);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain("Resten tages senere");
      await expectStopped(seeded);
    });

    it("stops the cron", async () => {
      const seeded = await seedDeletedDrafts();
      await db.update(users).set({ autoSyncInvoices: false });
      await db
        .update(users)
        .set({ autoSyncInvoices: true })
        .where(eq(users.id, seeded.acc.userId));
      const { GET } = await import("@/app/api/cron/invoice-sync/route");
      await (GET as unknown as (r: Request) => Promise<unknown>)(
        new Request("http://localhost/api/cron/invoice-sync"),
      );
      await expectStopped(seeded);
    });

    it.each<[string, (seeded: Seeded, invoiceId: string) => Promise<unknown>]>([
      [
        "status check",
        ({ acc }, invoiceId) =>
          webCaller(acc).integrations.syncDineroInvoiceStatus({ invoiceId }),
      ],
      [
        "export",
        ({ acc }, invoiceId) =>
          webCaller(acc).integrations.exportInvoiceToDinero({
            invoiceId,
            action: "draft",
          }),
      ],
    ])("stops the %s, which tells the user to wait", async (_, attempt) => {
      const seeded = await seedDeletedDrafts();
      await expect(attempt(seeded, seeded.invoiceId)).rejects.toThrow(
        "Vent et par minutter",
      );
      await expectStopped(seeded);
    });
  });
});
