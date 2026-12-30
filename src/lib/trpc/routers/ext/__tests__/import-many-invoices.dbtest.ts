/**
 * import.run med det største antal fakturaer, desktop-appen sender i ét kald
 * (500, med 500 poster). Appen venter højst 300 s på svaret.
 */

import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { invoices } from "@/lib/db/schema";
import { deviceCaller, seedAccount, seedCompanyProfile } from "./fixture";

const enabled = process.env.TT_DB_TESTS === "1";
const COUNT = 500;
const APP_LIMIT_MS = 300_000;

describe.skipIf(!enabled)("import.run med mange fakturaer", () => {
  it(`${COUNT} fakturaer i ét kald`, async () => {
    const acc = await seedAccount("solo");
    await seedCompanyProfile(acc);
    const status = (i: number) => (i % 2 ? "paid" : "sent");
    const nrs = Array.from({ length: COUNT }, (_, i) => i);
    const run = async (name: string, dryRun: boolean) => {
      const started = Date.now();
      const res = await deviceCaller().extension.import.run({
        token: acc.token,
        dryRun,
        clients: [{ localId: "c-1", data: { name: "Testkunde" } }],
        entries: nrs.map((i) => ({
          localId: `e-${i}`,
          clientLocalId: "c-1",
          data: {
            description: `Opgave ${i}`,
            hours: 1,
            date: "2026-09-01",
            billableRate: "800",
          },
        })),
        invoices: nrs.map((i) => ({
          localId: `i-${i}`,
          clientLocalId: "c-1",
          entryLocalIds: [`e-${i}`],
          invoiceNumber: `L-${i}`,
          ...(status(i) === "paid" && { paidDate: "2026-09-15" }),
          lines: [
            {
              description: `Opgave ${i}`,
              quantity: "1.00",
              unitPrice: "800.00",
              amount: "800.00",
              entryLocalId: `e-${i}`,
            },
          ],
          data: {
            amount: "800.00",
            status: status(i),
            issueDate: "2026-09-05",
            dueDate: "2026-09-20",
          },
        })),
      });
      const ms = Date.now() - started;
      console.log(`[import] ${COUNT} fakturaer, ${name}: ${ms} ms`);
      expect(res.errors).toEqual([]);
      expect(ms).toBeLessThan(APP_LIMIT_MS);
      return res.report.invoices;
    };

    const fresh = { total: COUNT, created: COUNT, existing: 0, failed: 0 };
    const known = { total: COUNT, created: 0, existing: COUNT, failed: 0 };
    expect(await run("dry-run", true)).toEqual(fresh);
    expect(await run("import", false)).toEqual(fresh);
    expect(await run("import igen", false)).toEqual(known);

    const saved = await db
      .select({ number: invoices.invoiceNumber, status: invoices.status })
      .from(invoices)
      .where(eq(invoices.organizationId, acc.orgId));
    expect(new Set(saved.map((row) => row.number)).size).toBe(COUNT);
    expect(saved.filter((row) => row.status === "paid")).toHaveLength(
      COUNT / 2,
    );
  }, 900_000);
});
