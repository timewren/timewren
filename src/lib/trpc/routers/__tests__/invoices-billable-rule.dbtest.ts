/**
 * Én regel for, hvad der kan faktureres: fakturasiderne bruger samme filter
 * som resten af appen, og en post kan ikke rettes forbi faktureret-låsen.
 */

import { setTimeout as sleep } from "node:timers/promises";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { clients, invoiceLines, projects, timeEntries } from "@/lib/db/schema";
import { type Account, seedAccount, webCaller } from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

async function seedClient(acc: Account, over: Record<string, unknown> = {}) {
  const [client] = await db
    .insert(clients)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name: "Kunde ApS",
      ...over,
    } as never)
    .returning();
  return client;
}

async function seedEntry(acc: Account, over: Record<string, unknown>) {
  const [entry] = await db
    .insert(timeEntries)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      description: "Arbejde",
      date: new Date("2026-12-01"),
      hours: "1.00",
      billableRate: "500.00",
      ...over,
    } as never)
    .returning();
  return entry;
}

describe.skipIf(!enabled)("hvad der kan faktureres", () => {
  it("ikke-fakturerbar tid tilbydes, tælles og faktureres ikke", async () => {
    const acc = await seedAccount();
    const client = await seedClient(acc);
    const free = await seedEntry(acc, {
      clientId: client.id,
      isBillable: false,
    });
    const caller = webCaller(acc);

    expect(
      await caller.invoices.getUninvoicedTimeEntries({ clientId: client.id }),
    ).toHaveLength(0);
    expect(await caller.invoices.getUninvoicedSummary()).toHaveLength(0);
    await expect(
      caller.invoices.generateFromTimeEntries({
        clientId: client.id,
        timeEntryIds: [free.id],
      }),
    ).rejects.toThrow();
  });

  it("tid på en intern kunde faktureres ikke", async () => {
    const acc = await seedAccount();
    const internal = await seedClient(acc, { defaultBillable: false });
    const entry = await seedEntry(acc, { clientId: internal.id });
    const caller = webCaller(acc);

    expect(
      await caller.invoices.getUninvoicedTimeEntries({ clientId: internal.id }),
    ).toHaveLength(0);
    expect(await caller.invoices.getUninvoicedSummary()).toHaveLength(0);
    await expect(
      caller.invoices.generateFromTimeEntries({
        clientId: internal.id,
        timeEntryIds: [entry.id],
      }),
    ).rejects.toThrow();
  });

  it("en post, der kun har kunden via projektet, tilbydes", async () => {
    const acc = await seedAccount();
    const client = await seedClient(acc);
    const [project] = await db
      .insert(projects)
      .values({
        userId: acc.userId,
        organizationId: acc.orgId,
        clientId: client.id,
        name: "Projekt",
      } as never)
      .returning();
    const entry = await seedEntry(acc, { projectId: project.id });

    const offered = await webCaller(acc).invoices.getUninvoicedTimeEntries({
      clientId: client.id,
    });
    expect(offered.map((e) => e.id)).toEqual([entry.id]);
  });

  it("rettelse og fakturering på samme tid: linjen har postens timer", async () => {
    const acc = await seedAccount();
    const client = await seedClient(acc);
    const caller = webCaller(acc);
    let invoiced = 0;
    for (let round = 0; round < 40; round++) {
      const entry = await seedEntry(acc, { clientId: client.id });
      await Promise.allSettled([
        caller.invoices.generateFromTimeEntries({
          clientId: client.id,
          timeEntryIds: [entry.id],
        }),
        // Rettelsen starter senere og senere, så begge rækkefølger bliver prøvet,
        // også når maskinen er travl og fakturaen er den langsomste.
        sleep(round * 5).then(() =>
          caller.time.update({
            id: entry.id,
            data: {
              clientId: client.id,
              description: "Arbejde",
              date: "2026-12-01",
              hours: 2,
            },
          } as never),
        ),
      ]);
      const [line] = await db
        .select()
        .from(invoiceLines)
        .where(eq(invoiceLines.timeEntryId, entry.id));
      const after = await db.query.timeEntries.findFirst({
        where: eq(timeEntries.id, entry.id),
      });
      expect(after?.isBilled).toBe(!!line);
      if (line) {
        invoiced++;
        expect(Number(line.quantity)).toBe(Number(after?.hours));
      } else {
        // Fakturaen blev afvist, fordi rettelsen kom først.
        expect(Number(after?.hours)).toBe(2);
      }
    }
    expect(invoiced).toBeGreaterThan(0);
  });
});
