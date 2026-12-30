/**
 * Alunta leverer en faktura igen, når svaret ikke er 2xx (#1737). Databasen
 * afbrydes ved hvert kald, og kunden skal ende med ét nyt klippekort, de rigtige
 * timer og et lukket gammelt kort.
 *
 * Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md).
 */
import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/email/alunta-klippekort", () => ({
  sendAluntaKlippekortCreatedEmail: vi.fn(async () => {}),
}));
vi.mock("@/lib/utils/sentry", async (original) => ({
  ...(await original<typeof import("@/lib/utils/sentry")>()),
  captureRouteError: vi.fn(),
}));

import { CLAIM_STALE_MS } from "@/lib/billing/webhook-claim";
import { db } from "@/lib/db";
import {
  aluntaKlippekortTokens,
  aluntaPlanMappings,
  clients,
  prepaidPackages,
  webhookEvents,
} from "@/lib/db/schema";
import { sendAluntaKlippekortCreatedEmail } from "@/lib/email/alunta-klippekort";
import { hashToken } from "@/lib/security/token-hash";
import { untilWaiting } from "@/lib/trpc/routers/__tests__/until-waiting";
import { seedAccount } from "@/lib/trpc/routers/ext/__tests__/fixture";
import { captureRouteError } from "@/lib/utils/sentry";
import {
  FAULT_MODES,
  installDatabaseFaults,
  withFault,
} from "@/test/database-faults";
import { POST } from "../route";

const enabled = process.env.TT_DB_TESTS === "1";

/** En kunde med et abonnement på 10 timer og et kort med 4 timer tilbage. */
async function world(renewalBehavior: string, ageMs = 0) {
  vi.mocked(sendAluntaKlippekortCreatedEmail).mockClear();
  vi.mocked(captureRouteError).mockClear();
  const yesterday = new Date(Date.now() - 86_400_000);
  const { userId, orgId } = await seedAccount();
  const token = randomUUID();
  const planUuid = randomUUID();
  const customerUuid = randomUUID();
  const owner = { userId, organizationId: orgId };
  const [client] = await db
    .insert(clients)
    .values({ ...owner, name: "Kunde" } as never)
    .returning({ id: clients.id });
  const [row] = await db
    .insert(aluntaKlippekortTokens)
    .values({ ...owner, tokenHash: hashToken(token) })
    .returning({ id: aluntaKlippekortTokens.id });
  const [mapping] = await db
    .insert(aluntaPlanMappings)
    .values({
      ...owner,
      tokenId: row.id,
      aluntaPlanUuid: planUuid,
      aluntaPlanName: "10 timer",
      clientId: client.id,
      hoursPerPeriod: "10",
      hourlyRate: "800",
      renewalBehavior,
      createdAt: yesterday,
      updatedAt: yesterday,
    })
    .returning({ id: aluntaPlanMappings.id });
  const addCard = (
    values: Partial<typeof prepaidPackages.$inferInsert> = {},
    to: Pick<typeof db, "insert"> = db,
  ) =>
    to.insert(prepaidPackages).values({
      ...owner,
      clientId: client.id,
      name: "Kort",
      totalHours: "10",
      usedHours: "6",
      remainingHours: "4",
      hourlyRate: "800",
      totalValue: "8000",
      purchaseDate: new Date(),
      aluntaMappingId: mapping.id,
      ...values,
    });
  await addCard({ createdAt: yesterday, updatedAt: yesterday });

  const timestamp = new Date(Date.now() - ageMs).toISOString();
  const deliver = async (event: string, invoiceUuid?: string) =>
    (
      await POST(
        new Request("http://localhost/api/alunta/klippekort/x", {
          method: "POST",
          body: JSON.stringify({
            event,
            timestamp,
            data: {
              plan: { uuid: planUuid, name: "10 timer" },
              customer: { uuid: customerUuid },
              invoice: { uuid: invoiceUuid, status: "paid" },
            },
          }),
        }),
        { params: Promise.resolve({ token }) },
      )
    ).status;
  const eventFor = (resource: string) =>
    eq(
      webhookEvents.eventId,
      `alunta-klippekort-invoice.created-${timestamp}-${resource}`,
    );
  const cards = async () =>
    (
      await db.query.prepaidPackages.findMany({
        where: eq(prepaidPackages.aluntaMappingId, mapping.id),
        orderBy: prepaidPackages.createdAt,
      })
    ).map((p) => [Number(p.totalHours), p.isActive && !p.isArchived]);
  return {
    customerUuid,
    mappingId: mapping.id,
    addCard,
    cards,
    change: (values: Partial<typeof aluntaPlanMappings.$inferInsert>) =>
      db
        .update(aluntaPlanMappings)
        .set(values)
        .where(eq(aluntaPlanMappings.id, mapping.id)),
    pay: (invoiceUuid?: string) => deliver("invoice.created", invoiceUuid),
    end: () => deliver("subscription.ended"),
    event: (resource: string) =>
      db.query.webhookEvents.findFirst({ where: eventFor(resource) }),
    endEvent: () =>
      db.query.webhookEvents.findFirst({
        where: eq(
          webhookEvents.eventId,
          `alunta-klippekort-subscription.ended-${timestamp}-${customerUuid}`,
        ),
      }),
    /** Kravet er taget for `ageMs` siden og ikke afsluttet. */
    interrupt: (resource: string, ageMs: number) =>
      db
        .insert(webhookEvents)
        .values({
          eventId: `alunta-klippekort-invoice.created-${timestamp}-${resource}`,
          source: "alunta-kk",
          eventType: "invoice.created",
          status: "processing",
          processedAt: new Date(Date.now() - ageMs),
        })
        .onConflictDoUpdate({
          target: webhookEvents.eventId,
          set: {
            status: "processing",
            processedAt: new Date(Date.now() - ageMs),
          },
        }),
    claimsExpire: (resource: string) =>
      db
        .update(webhookEvents)
        .set({ processedAt: new Date(Date.now() - CLAIM_STALE_MS - 1000) })
        .where(and(eventFor(resource), eq(webhookEvents.status, "processing"))),
  };
}

describe.skipIf(!enabled)("ny levering af en faktura", () => {
  installDatabaseFaults();
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Kortene efter fakturaen, ældste først: timer, og om kortet er åbent. */
  const AFTER: Record<string, [number, boolean][]> = {
    transfer: [
      [10, false],
      [14, true],
    ],
    archive: [
      [10, false],
      [10, true],
    ],
    parallel: [
      [10, true],
      [10, true],
    ],
  };

  it.each(Object.keys(AFTER))("%s: samme faktura to gange", async (renewal) => {
    const w = await world(renewal);
    const invoice = randomUUID();
    for (let i = 0; i < 2; i++) {
      expect(await w.pay(invoice)).toBe(200);
      expect(await w.cards()).toEqual(AFTER[renewal]);
      expect(sendAluntaKlippekortCreatedEmail).toHaveBeenCalledTimes(1);
    }
  });

  it.each(FAULT_MODES)("%s ved hvert kald til databasen", async (mode) => {
    let at = 0;
    for (; ; at++) {
      const message = `${mode}, kald nr. ${at}`;
      const w = await world("transfer");
      const invoice = randomUUID();
      const { status, hit } = await withFault(mode, at, () => w.pay(invoice));
      if (!hit) {
        expect(status, message).toBe(200);
        break;
      }
      // Udfaldet kan ikke gemmes, så intet må være kvitteret.
      if (mode !== "blip") expect(status, message).toBeGreaterThanOrEqual(500);
      if (status !== 200) {
        await w.claimsExpire(invoice);
        expect(await w.pay(invoice), message).toBe(200);
      }
      expect(await w.cards(), message).toEqual(AFTER.transfer);
      expect((await w.event(invoice))?.status, message).toBe("success");
      expect(
        vi.mocked(sendAluntaKlippekortCreatedEmail).mock.calls.length,
        message,
      ).toBeLessThanOrEqual(1);
    }
    expect(at).toBeGreaterThan(6);
  });

  it("er fakturaen i gang, svares der 503, og intet sker", async () => {
    const w = await world("transfer");
    const invoice = randomUUID();
    await w.interrupt(invoice, 1000);
    expect(await w.pay(invoice)).toBe(503);
    expect(await w.cards()).toEqual([[10, true]]);
  });

  describe("det nye kort findes, men det gamle er stadig åbent", () => {
    const HOUR = 3_600_000;
    const halfDone = async (
      renewal: string,
      card: Partial<typeof prepaidPackages.$inferInsert> = {},
    ) => {
      const w = await world(renewal);
      const invoice = randomUUID();
      await db
        .update(aluntaPlanMappings)
        .set({ updatedAt: new Date(Date.now() - 24 * HOUR) })
        .where(eq(aluntaPlanMappings.id, w.mappingId));
      await w.addCard({
        aluntaInvoiceUuid: invoice,
        totalHours: "14",
        createdAt: new Date(Date.now() - HOUR),
        ...card,
      });
      await w.interrupt(invoice, CLAIM_STALE_MS + 1000);
      return { w, invoice };
    };

    it("næste levering lukker det gamle og kun det", async () => {
      const { w, invoice } = await halfDone("transfer");
      // Et nyere kort fra den næste faktura røres ikke.
      await w.addCard({ totalHours: "20" });
      expect(await w.pay(invoice)).toBe(200);
      expect(await w.cards()).toEqual([
        [10, false],
        [14, true],
        [20, true],
      ]);
      expect((await w.event(invoice))?.status).toBe("success");
      expect(sendAluntaKlippekortCreatedEmail).not.toHaveBeenCalled();
    });

    it.each([
      ["kortene løber side om side", "parallel", {}],
      ["det nye er selv lukket", "transfer", { isActive: false }],
    ])("intet lukkes, når %s", async (_n, renewal, card) => {
      const { w, invoice } = await halfDone(renewal, card);
      expect(await w.pay(invoice)).toBe(200);
      expect((await w.cards())[0]).toEqual([10, true]);
      expect((await w.event(invoice))?.status).toBe("success");
    });

    it.each([
      [
        "det gamle kort er genåbnet eller brugt",
        (mappingId: string) =>
          db
            .update(prepaidPackages)
            .set({ remainingHours: "3" })
            .where(
              and(
                eq(prepaidPackages.aluntaMappingId, mappingId),
                isNull(prepaidPackages.aluntaInvoiceUuid),
              ),
            ),
      ],
      [
        "aftalen er ændret",
        (mappingId: string) =>
          db
            .update(aluntaPlanMappings)
            .set({ renewalBehavior: "archive", updatedAt: new Date() })
            .where(eq(aluntaPlanMappings.id, mappingId)),
      ],
    ])("%s siden: begge bliver, og et menneske ser", async (_n, change) => {
      const { w, invoice } = await halfDone("transfer");
      await change(w.mappingId);
      expect(await w.pay(invoice)).toBe(200);
      expect(await w.cards()).toEqual([
        [10, true],
        [14, true],
      ]);
      expect((await w.event(invoice))?.status).toBe("needs_review");
    });
  });

  describe("noget nyere er sket, før beskeden kommer igen", () => {
    const LATE = 2 * 60_000;

    it("et nyere kort arkiveres ikke af en ældre faktura", async () => {
      const w = await world("archive", LATE);
      await w.addCard({ totalHours: "20" });
      const invoice = randomUUID();
      expect(await w.pay(invoice)).toBe(200);
      expect(await w.cards()).toEqual([
        [10, true],
        [20, true],
      ]);
      expect((await w.event(invoice))?.status).toBe("needs_review");
      expect(captureRouteError).toHaveBeenCalledTimes(1);
      const [error, context] = vi.mocked(captureRouteError).mock.calls[0];
      expect(String(error)).toContain("needs a person");
      expect(JSON.stringify(context)).not.toContain(w.customerUuid);
    });

    it("et nyere kort, der laves imens, arkiveres heller ikke", async () => {
      const w = await world("archive", LATE);
      const invoice = randomUUID();
      // Den nyere faktura har planen, mens den ældre venter på den.
      const { paying } = await db.transaction(async (tx) => {
        await tx
          .select({ id: aluntaPlanMappings.id })
          .from(aluntaPlanMappings)
          .where(eq(aluntaPlanMappings.id, w.mappingId))
          .for("update");
        const older = w.pay(invoice);
        await untilWaiting(tx);
        await w.addCard({ totalHours: "20" }, tx);
        return { paying: older };
      });
      expect(await paying).toBe(200);
      expect(await w.cards()).toEqual([
        [10, true],
        [20, true],
      ]);
      expect((await w.event(invoice))?.status).toBe("needs_review");
      expect(sendAluntaKlippekortCreatedEmail).not.toHaveBeenCalled();
    });

    it("flyttes timerne, går ingen tabt", async () => {
      const w = await world("transfer", LATE);
      await w.addCard({ totalHours: "20" });
      expect(await w.pay(randomUUID())).toBe(200);
      expect(await w.cards()).toEqual([
        [10, false],
        [20, false],
        [18, true],
      ]);
    });

    it("er der intet nyere, laves kortet som ellers", async () => {
      const w = await world("archive", LATE);
      expect(await w.pay(randomUUID())).toBe(200);
      expect(await w.cards()).toEqual(AFTER.archive);
    });

    it.each([
      ["ændret siden", 0, true, "needs_review"],
      ["uændret", 24 * 3_600_000, false, "success"],
    ])(
      "en gammel afslutning, og planen er %s",
      async (_n, ageMs, on, status) => {
        const w = await world("transfer", LATE);
        await db
          .update(aluntaPlanMappings)
          .set({ updatedAt: new Date(Date.now() - ageMs) })
          .where(eq(aluntaPlanMappings.id, w.mappingId));
        expect(await w.end()).toBe(200);
        const mapping = await db.query.aluntaPlanMappings.findFirst({
          where: eq(aluntaPlanMappings.id, w.mappingId),
        });
        expect(mapping?.isActive).toBe(on);
        expect((await w.endEvent())?.status).toBe(status);
        expect(captureRouteError).toHaveBeenCalledTimes(on ? 1 : 0);
      },
    );
  });

  describe("intet er gemt om fakturaen, og planen er slået fra", () => {
    const lost = async (updatedAt?: Date) => {
      const w = await world("transfer", 2 * 60_000);
      const invoice = randomUUID();
      const { status } = await withFault("outage", 0, () => w.pay(invoice));
      expect(status).toBe(500);
      expect(await w.event(invoice)).toBeUndefined();
      if (updatedAt) await w.change({ isActive: false, updatedAt });
      else expect(await w.end()).toBe(200);
      return { w, invoice };
    };

    it("efter fakturaen: fejlen kan ses", async () => {
      const { w, invoice } = await lost();
      expect(await w.pay(invoice)).toBe(500);
      expect(await w.event(invoice)).toMatchObject({
        status: "error",
        errorMessage: expect.stringContaining("turned off"),
      });
      expect(captureRouteError).toHaveBeenCalled();
      expect(await w.cards()).toEqual([[10, true]]);
    });

    it("før fakturaen: den springes over som altid", async () => {
      const { w, invoice } = await lost(new Date(Date.now() - 3_600_000));
      expect(await w.pay(invoice)).toBe(200);
      expect((await w.event(invoice))?.status).toBe("success");
      expect(await w.cards()).toEqual([[10, true]]);
    });
  });

  it("er vilkårene ændret, før en sen faktura kommer, ser et menneske timerne", async () => {
    const w = await world("transfer", 2 * 60_000);
    await w.change({ hoursPerPeriod: "5", updatedAt: new Date() });
    const invoice = randomUUID();
    expect(await w.pay(invoice)).toBe(200);
    expect(await w.cards()).toEqual([
      [10, false],
      [9, true],
    ]);
    expect((await w.event(invoice))?.status).toBe("needs_review");
  });

  it("to fakturaer på samme tid flytter ikke de samme timer", async () => {
    const w = await world("transfer");
    // En anden faktura har planen og laver sit kort, før den slipper den.
    const { paying } = await db.transaction(async (tx) => {
      await tx
        .select({ id: aluntaPlanMappings.id })
        .from(aluntaPlanMappings)
        .where(eq(aluntaPlanMappings.id, w.mappingId))
        .for("update");
      const late = w.pay(randomUUID());
      await untilWaiting(tx);
      await w.addCard({ totalHours: "20" }, tx);
      return { paying: late };
    });
    expect(await paying).toBe(200);
    expect(await w.cards()).toEqual([
      [10, false],
      [20, false],
      [18, true],
    ]);
  });

  it("slutter abonnementet, mens fakturaen venter, kan fejlen ses", async () => {
    const w = await world("transfer");
    const invoice = randomUUID();
    const { status } = await withFault("blip", 3, () => w.pay(invoice));
    expect(status).toBe(500);
    expect(await w.end()).toBe(200);
    expect(await w.pay(invoice)).toBe(500);
    expect(await w.event(invoice)).toMatchObject({
      status: "error",
      errorMessage: expect.stringContaining("turned off"),
    });
    expect(await w.cards()).toEqual([[10, true]]);
  });

  it("en faktura uden id oprettes ikke igen, men venter på et menneske", async () => {
    const w = await world("transfer");
    expect(await w.pay()).toBe(200);
    await w.interrupt(w.customerUuid, 1000);
    expect(await w.pay()).toBe(503);
    await w.claimsExpire(w.customerUuid);
    expect(await w.pay()).toBe(200);
    expect((await w.event(w.customerUuid))?.status).toBe("needs_review");
    expect(await w.pay()).toBe(200);
    expect(await w.cards()).toEqual(AFTER.transfer);
    expect(sendAluntaKlippekortCreatedEmail).toHaveBeenCalledTimes(1);
  });
});
