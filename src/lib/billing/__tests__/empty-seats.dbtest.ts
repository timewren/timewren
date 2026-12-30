/**
 * Tomme ekstra pladser: Alunta kræver mindst 1 på et pladsabonnement, så
 * fornyelsen skal stoppes, når ingen ekstra plads er i brug. Fra den daglige
 * afstemning og invitationen til næste træk. Alunta er en attrap i hukommelsen.
 *
 * Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md).
 */
import { createHmac, randomUUID } from "node:crypto";
import { and, desc, eq, like, lt, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({
  api: {} as Record<string, (...args: never[]) => Promise<unknown>>,
}));
vi.mock("@/lib/alunta", async (original) => ({
  ...(await original<typeof import("@/lib/alunta")>()),
  alunta: {
    subscriptions: new Proxy(
      {},
      {
        get:
          (_t, name: string) =>
          (...args: never[]) =>
            holder.api[name](...args),
      },
    ),
    invoices: { list: (...args: never[]) => holder.api.listInvoices(...args) },
    events: {
      cancellations: (...args: never[]) =>
        holder.api.listCancellations(...args),
    },
    checkoutSessions: { create: vi.fn() },
  },
}));
vi.mock("@/lib/notifications/admin", () => ({
  notifyAdmin: vi.fn(async () => {}),
}));

import { POST as webhook } from "@/app/api/alunta/webhook/route";
import { GET as reconcile } from "@/app/api/cron/seat-reconciliation/route";
import { AluntaApiError, type AluntaSubscription, alunta } from "@/lib/alunta";
import {
  nextSeatIsAutomatic,
  resumeSeatsInUse,
  syncSeatsToUsage,
  tryAutoExpandSeats,
} from "@/lib/billing/auto-seats";
import { db } from "@/lib/db";
import {
  cronJobLogs,
  invitations,
  members,
  organizationModules,
  orgVerifiedDomains,
  subscriptions,
  users,
  verifications,
} from "@/lib/db/schema";
import { autoJoinUserToVerifiedOrg } from "@/lib/enterprise/sso/auto-join";
import { notifyAdmin } from "@/lib/notifications/admin";
import {
  type Account,
  seedAccount,
  seedMember,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { BASE_PLAN, FakeAlunta, SEATS_PLAN } from "./fake-alunta";

const enabled = process.env.TT_DB_TESTS === "1";
const admin = vi.mocked(notifyAdmin);
const BUSINESS_PLAN = "plan-business-monthly";
const BUSINESS_SEATS = "plan-business-seats";

describe.skipIf(!enabled)("tomme ekstra pladser", () => {
  let acc: Account;
  let fake: FakeAlunta;
  let base: string;
  let seats: string;

  const row = async () => {
    const found = await db.query.subscriptions.findFirst({
      where: eq(subscriptions.organizationId, acc.orgId),
    });
    if (!found) throw new Error("rækken mangler");
    return found;
  };
  const set = (values: Partial<typeof subscriptions.$inferInsert>) =>
    db
      .update(subscriptions)
      .set(values)
      .where(eq(subscriptions.organizationId, acc.orgId));
  const sync = () => syncSeatsToUsage(acc.orgId, { reason: "test" });
  const cron = () =>
    reconcile(
      new Request("http://test/cron", {
        headers: { authorization: "Bearer cron" },
      }),
    );
  /** Hvad den seneste daglige kørsel skrev om det, der fejlede. */
  const cronErrors = async () => {
    const run = await db.query.cronJobLogs.findFirst({
      where: eq(cronJobLogs.jobName, "seat-reconciliation"),
      orderBy: desc(cronJobLogs.startedAt),
    });
    return JSON.stringify(run?.metadata);
  };
  const invite = async () => {
    await db.insert(invitations).values({
      id: randomUUID(),
      organizationId: acc.orgId,
      email: `${randomUUID()}@example.test`,
      role: "member",
      status: "pending",
      expiresAt: new Date(Date.now() + 86_400_000),
      inviterId: acc.userId,
    } as never);
  };
  const trace = async () =>
    (
      await db
        .select({ value: verifications.value })
        .from(verifications)
        .where(
          and(
            eq(verifications.id, `seat-stop:${seats}`),
            like(verifications.identifier, "seat-stop:%"),
          ),
        )
    )[0]?.value;
  /** Så gammelt, at en opsigelse uden svar ikke længere kan lande. */
  const settle = () =>
    db
      .update(verifications)
      .set({ updatedAt: new Date(Date.now() - 2 * 60 * 60 * 1000) })
      .where(eq(verifications.id, `seat-stop:${seats}`));
  /** Alunta fortæller, at pladserne er genoptaget. */
  const deliverResumed = (quantity = fake.sub(seats).quantity) =>
    deliver("resumed", { ...fake.sub(seats), status: "active", quantity });
  const deliver = (event: string, subscription: AluntaSubscription) => {
    const body = JSON.stringify({
      event: `subscription.${event}`,
      test_mode: false,
      timestamp: new Date().toISOString(),
      data: { external_customer_id: acc.orgId, subscription },
    });
    return webhook(
      new Request("http://test/webhook", {
        method: "POST",
        body,
        headers: {
          Signature: createHmac("sha256", "attrap").update(body).digest("hex"),
        },
      }),
    );
  };
  const seatCharges = () => fake.charges.filter((c) => c.uuid === seats);
  /** Beskeder om denne prøves konto; databasen deles med andre prøver. */
  const messages = () =>
    admin.mock.calls.filter((call) => {
      const text = JSON.stringify(call);
      return text.includes(acc.orgId) || text.includes(acc.userId);
    });
  const alarms = () =>
    messages().filter(([t]) => t === "subscription_mismatch");
  const addSeats = (quantity: number, plan = SEATS_PLAN) =>
    fake.add(seats, {
      plan,
      quantity,
      paidDays: 5,
      externalId: acc.orgId,
      customer: `cust-${acc.userId}`,
    });

  beforeEach(async () => {
    for (const [name, value] of Object.entries({
      ALUNTA_API_KEY: "attrap",
      ALUNTA_PLAN_TEAM_MONTHLY: BASE_PLAN,
      ALUNTA_PLAN_TEAM_SEATS: SEATS_PLAN,
      ALUNTA_PLAN_BUSINESS_MONTHLY: BUSINESS_PLAN,
      ALUNTA_PLAN_BUSINESS_SEATS: BUSINESS_SEATS,
      ALUNTA_WEBHOOK_SECRET: "attrap",
      CRON_SECRET: "cron",
      AUTOMATIC_SEAT_STOPS: "true",
    })) {
      vi.stubEnv(name, value);
    }
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    admin.mockClear();
    acc = await seedAccount();
    // Team med to brugere: de inkluderede. Den tredje er lige fjernet.
    await seedMember(acc);
    base = `base-${acc.userId}`;
    seats = `seats-${acc.userId}`;
    await set({
      planTier: "team",
      seatCount: 3,
      maxSeats: 3,
      aluntaSubscriptionId: base,
      aluntaCustomerId: `cust-${acc.userId}`,
      aluntaPlanId: BASE_PLAN,
    });
    fake = new FakeAlunta();
    fake.add(base, {
      plan: BASE_PLAN,
      paidDays: 20,
      externalId: acc.orgId,
      customer: `cust-${acc.userId}`,
    });
    addSeats(1);
    holder.api = fake.api as never;
  });
  afterEach(async () => {
    // Den daglige afstemning ser alle ventende stop, også andre prøvers.
    await db
      .delete(verifications)
      .where(eq(verifications.id, `seat-stop:${seats}`));
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("Team fra 3 til 2: den sidste ekstra plads fornyes ikke, og planen fortsætter", async () => {
    await cron();
    expect(fake.sub(seats).status).toBe("under_cancellation");
    expect(fake.sub(base).status).toBe("active");
    // Betalt til slutdatoen, så pladsen kan bruges så længe
    expect((await row()).maxSeats).toBe(3);

    fake.advance(60);
    expect(seatCharges()).toEqual([]);
    await cron();
    expect(await row()).toMatchObject({ maxSeats: 2, status: "active" });
    expect(alarms()).toEqual([]);
  });

  it("Virksomhed fra 6 til 5: det samme", async () => {
    await set({ planTier: "business", maxSeats: 6, seatCount: 6 });
    for (let i = 0; i < 3; i++) await seedMember(acc);
    fake.sub(base).plan = { uuid: BUSINESS_PLAN, name: "Plan" };
    addSeats(1, BUSINESS_SEATS);
    await cron();
    expect((await row()).maxSeats).toBe(6);
    fake.advance(60);
    expect(seatCharges()).toEqual([]);
    await cron();
    expect((await row()).maxSeats).toBe(5);
  });

  it("er flere pladser tomme på én gang, reguleres antallet, før fornyelsen stoppes", async () => {
    fake.sub(seats).quantity = 3;
    await set({ maxSeats: 5, seatCount: 5 });
    expect(await sync()).toMatchObject({ ok: true, maxSeats: 3 });
    expect(fake.writes).toEqual([`quantity:${seats}:1`, `cancel:${seats}`]);
  });

  it("er en ekstra plads i brug, opsiges intet", async () => {
    await seedMember(acc);
    expect(await sync()).toMatchObject({ ok: true, changed: false });
    expect(fake.writes).toEqual([]);
  });

  it("gentagne og samtidige kald stopper fornyelsen én gang", async () => {
    await Promise.all([sync(), sync(), sync()]);
    await cron();
    await cron();
    expect(fake.writes).toEqual([`cancel:${seats}`]);
    expect(alarms()).toEqual([]);
  });

  it("svarer Alunta senere på det ene af to samtidige kald, meldes intet", async () => {
    const { cancel, cancelPreview } = fake.api;
    let ready = 0;
    fake.api.cancelPreview = async (uuid: string) => {
      const answer = await cancelPreview(uuid);
      ready++;
      await vi.waitFor(() => expect(ready).toBeGreaterThan(1));
      return answer;
    };
    let calls = 0;
    fake.api.cancel = async (uuid: string) => {
      const slow = calls++ === 0;
      const answer = await cancel(uuid);
      if (slow) await new Promise((done) => setTimeout(done, 300));
      return answer;
    };
    await Promise.all([sync(), sync()]);
    expect(calls).toBe(2);
    expect(await trace()).toBe(`auto:${acc.orgId}`);
    expect(alarms()).toEqual([]);
  });

  it("bruges pladsen igen, fortsætter den uden et nyt køb", async () => {
    await sync();
    expect(await webCaller(acc).subscription.seatAddOns()).toMatchObject({
      stoppedEmpty: true,
      resumable: 0,
    });
    await invite();
    await resumeSeatsInUse(acc.orgId);
    expect(fake.writes).toEqual([`cancel:${seats}`, `resume:${seats}`]);
    expect(await trace()).toBeUndefined();
    expect((await row()).maxSeats).toBe(3);
    fake.advance(30);
    // Ét træk pr. periode, ikke to
    expect(seatCharges()).toHaveLength(1);
    await resumeSeatsInUse(acc.orgId);
    expect(fake.writes).toHaveLength(2);
  });

  it("er invitationens kald gået tabt, fortsætter pladsen ved den daglige afstemning", async () => {
    await sync();
    await seedMember(acc);
    await cron();
    expect(fake.sub(seats).status).toBe("active");
    expect((await row()).maxSeats).toBe(3);
  });

  it("skal der bruges to, genoptages pladsen, og antallet hæves", async () => {
    await sync();
    await seedMember(acc);
    expect(await tryAutoExpandSeats(acc.orgId)).toMatchObject({
      expanded: true,
      newMaxSeats: 4,
      newQuantity: 2,
    });
    expect(fake.writes).toEqual([
      `cancel:${seats}`,
      `resume:${seats}`,
      `quantity:${seats}:2`,
    ]);
  });

  it("kommer en ny bruger til, mens pladsen stoppes, fortsætter den", async () => {
    const cancel = fake.api.cancel;
    fake.api.cancel = async (uuid: string) => {
      const answer = await cancel(uuid);
      await seedMember(acc);
      return answer;
    };
    expect(await sync()).toMatchObject({ ok: true, maxSeats: 3 });
    expect(fake.sub(seats).status).toBe("active");
    expect(await trace()).toBeUndefined();
  });

  it("er perioden slut, starter der ikke en ny betaling af sig selv", async () => {
    await sync();
    fake.advance(10);
    await seedMember(acc);
    expect(await sync()).toMatchObject({ ok: false });
    expect(fake.writes).toEqual([`cancel:${seats}`]);
    expect(seatCharges()).toEqual([]);
  });

  describe("to tilkøb løber ved siden af hinanden, og begge er betalt", () => {
    const second = () => `andre-${acc.userId}`;
    /** 3 + 2 betalte pladser, og 3 af dem er i brug. */
    beforeEach(async () => {
      addSeats(3);
      fake.add(second(), {
        plan: SEATS_PLAN,
        quantity: 2,
        paidDays: 20,
        externalId: acc.orgId,
        customer: `cust-${acc.userId}`,
      });
      for (let i = 0; i < 3; i++) await seedMember(acc);
      await set({ maxSeats: 7, seatCount: 7 });
    });

    it("kunden har alle pladserne efter hver daglig kørsel", async () => {
      for (let day = 0; day < 3; day++) {
        await cron();
        expect(await row()).toMatchObject({ maxSeats: 7, seatCount: 7 });
      }
      expect(fake.writes).toEqual([]);
    });

    it("skifter kunden plan under kørslen, skrives den gamle plan ikke tilbage", async () => {
      const upgraded = {
        planTier: "business",
        aluntaSubscriptionId: `ny-${acc.userId}`,
        maxSeats: 10,
        seatCount: 10,
      };
      const { get } = fake.api;
      let switched = false;
      fake.api.get = async (uuid: string) => {
        if (uuid === base) {
          await set(upgraded);
          switched = true;
        }
        return get(uuid);
      };
      await cron();
      expect(switched).toBe(true);
      expect(await row()).toMatchObject(upgraded);
    });

    describe.each(["updated", "renewed", "resumed"])(
      "beskeden subscription.%s om det ene",
      (event) => {
        it("sætter ikke antallet ned til det ene", async () => {
          for (const uuid of [seats, second()]) {
            expect((await deliver(event, fake.sub(uuid))).status).toBe(200);
            expect(await row()).toMatchObject({ maxSeats: 7, seatCount: 7 });
          }
        });

        it("retter et antal, der er for lavt", async () => {
          await set({ maxSeats: 5, seatCount: 5 });
          expect((await deliver(event, fake.sub(seats))).status).toBe(200);
          expect(await row()).toMatchObject({ maxSeats: 7, seatCount: 7 });
        });

        it("svarer Alunta ikke, ændres intet, og beskeden leveres igen", async () => {
          const { listAllForCustomer } = fake.api;
          fake.api.listAllForCustomer = async () => {
            throw new Error("timeout");
          };
          expect((await deliver(event, fake.sub(seats))).status).toBe(503);
          expect((await row()).maxSeats).toBe(7);
          fake.api.listAllForCustomer = listAllForCustomer;
          expect((await deliver(event, fake.sub(seats))).status).toBe(200);
          expect((await row()).maxSeats).toBe(7);
        });

        it.each([
          ["er tom", () => true],
          ["mangler pladserne", (uuid: string) => uuid === seats],
        ])("Aluntas liste %s: antallet i beskeden gælder", async (_n, gone) => {
          const { listAllForCustomer } = fake.api;
          fake.api.listAllForCustomer = async (ids, customer) =>
            (await listAllForCustomer(ids, customer)).filter(
              (s) => !gone(s.uuid),
            );
          expect((await deliver(event, fake.sub(seats))).status).toBe(200);
          expect((await row()).maxSeats).toBe(7);
          await set({ maxSeats: 2, seatCount: 2 });
          expect((await deliver(event, fake.sub(seats))).status).toBe(200);
          expect((await row()).maxSeats).toBe(5);
        });

        it("har kunden sat antallet ned, følger rækken med", async () => {
          fake.sub(seats).quantity = 1;
          expect((await deliver(event, fake.sub(seats))).status).toBe(200);
          expect((await row()).maxSeats).toBe(5);
        });

        it("er pladsernes ejer uvis, bliver antallet ikke lavere", async () => {
          const other = await seedAccount();
          await db
            .update(subscriptions)
            .set({
              planTier: "team",
              aluntaSubscriptionId: `base-${other.userId}`,
              aluntaCustomerId: `cust-${acc.userId}`,
            })
            .where(eq(subscriptions.organizationId, other.orgId));
          fake.sub(second()).external_customer_id = null;
          for (const uuid of [seats, second()]) {
            expect((await deliver(event, fake.sub(uuid))).status).toBe(200);
            expect((await row()).maxSeats).toBe(7);
          }
        });
      },
    );
  });

  describe("fejl hos Alunta undervejs", () => {
    it("afvises opsigelsen, meldes det, adgangen er uændret, og næste kørsel gør det færdigt", async () => {
      fake.failOnce("cancel", seats, 400);
      expect(await sync()).toMatchObject({ ok: false });
      expect(fake.sub(seats).status).toBe("active");
      expect((await row()).maxSeats).toBe(3);
      expect(alarms()).toHaveLength(1);
      // Uafklaret: intet nyt forsøg, før opsigelsen ville være landet.
      await sync();
      expect(fake.sub(seats).status).toBe("active");
      await settle();
      await cron();
      expect(fake.sub(seats).status).toBe("under_cancellation");
    });

    /** Opsagt, men vi ved ikke af hvem: intet starter igen, og admin ved det. */
    const ownerUnknown = async () => {
      expect(fake.sub(seats).status).toBe("under_cancellation");
      expect(await trace()).toBe(`auto-sent:${acc.orgId}`);
      expect(alarms()).toHaveLength(1);
      fake.writes = [];
      expect(await nextSeatIsAutomatic(acc.orgId)).toBe(false);
      expect(await webCaller(acc).subscription.seatAddOns()).toMatchObject({
        stoppedEmpty: false,
      });
      await seedMember(acc);
      await resumeSeatsInUse(acc.orgId);
      await sync();
      await cron();
      expect(fake.writes).toEqual([]);
      // Betalt adgang består, og en ny plads kan købes.
      expect((await row()).maxSeats).toBe(3);
      vi.mocked(alunta.checkoutSessions.create).mockResolvedValue({
        data: { checkout_url: "https://alunta.test/c" },
      } as never);
      expect(
        await webCaller(acc).subscription.purchaseExtraSeats({
          totalExtraSeats: 1,
        }),
      ).toBeTruthy();
      fake.advance(60);
      expect(seatCharges()).toEqual([]);
    };

    it("går svaret på opsigelsen tabt, ved vi ikke, hvem der opsagde pladsen", async () => {
      const cancel = fake.api.cancel;
      fake.api.cancel = async (uuid: string) => {
        await cancel(uuid);
        throw new AluntaApiError(504, "Alunta API 504");
      };
      await sync();
      fake.api.cancel = cancel;
      await ownerUnknown();
    });

    it("opsiger support pladsen lige før os, er det supports opsigelse", async () => {
      const { cancel } = fake.api;
      fake.api.cancel = async (uuid: string) => {
        fake.api.cancel = cancel;
        await cancel(uuid);
        return cancel(uuid);
      };
      await sync();
      await ownerUnknown();
    });

    it.each([400, 500])(
      "fejler vores stop med %i, og opsiger support bagefter, gælder supports",
      async (status) => {
        fake.failOnce("cancel", seats, status);
        expect(await sync()).toMatchObject({ ok: false });
        await db
          .update(verifications)
          .set({
            createdAt: new Date(Date.now() - 20 * 60_000),
            updatedAt: new Date(Date.now() - 20 * 60_000),
          })
          .where(eq(verifications.id, `seat-stop:${seats}`));
        await fake.api.cancel(seats);
        await ownerUnknown();
      },
    );

    it.each([
      ["en timeout", new Error("The operation was aborted due to timeout")],
      ["en serverfejl", new AluntaApiError(500, "Alunta API 500")],
    ])(
      "lander opsigelsen først efter %s, ved vi heller ikke, hvis den er",
      async (_n, error) => {
        const { cancel } = fake.api;
        fake.api.cancel = async () => {
          throw error;
        };
        expect(await sync()).toMatchObject({ ok: false });
        expect(fake.sub(seats).status).toBe("active");
        fake.api.cancel = cancel;
        await cancel(seats);
        await ownerUnknown();
      },
    );

    it.each(["list", "cancelPreview"] as const)(
      "fejler %s, opsiges intet",
      async (op) => {
        fake.failOnce(op);
        expect(await sync()).toMatchObject({ ok: false });
        expect(fake.writes).toEqual([]);
        expect((await row()).maxSeats).toBe(3);
      },
    );

    it("kan antallet ikke sænkes, røres fornyelsen ikke, og næste kørsel gør det færdigt", async () => {
      fake.sub(seats).quantity = 2;
      await set({ maxSeats: 4, seatCount: 4 });
      fake.failOnce("updateQuantity", seats);
      expect(await sync()).toMatchObject({ ok: false });
      expect(fake.writes).toEqual([]);
      expect((await row()).maxSeats).toBe(4);
      await cron();
      expect(fake.writes).toEqual([`quantity:${seats}:1`, `cancel:${seats}`]);
    });

    it("opsiger et andet kald pladsen imens, er det ikke en fejl", async () => {
      fake.before("cancelPreview", seats, () => {
        Object.assign(fake.sub(seats), {
          status: "under_cancellation",
          end_date: fake.sub(seats).current_period_end,
          end_reason: "cancellation",
        });
      });
      expect(await sync()).toMatchObject({ ok: true, maxSeats: 3 });
      expect(alarms()).toEqual([]);
    });

    it("kan planen ikke læses efter genoptagelsen, prøves der igen senere", async () => {
      await sync();
      await seedMember(acc);
      fake.failOnce("get", base);
      expect(await sync()).toMatchObject({ ok: false });
      expect(fake.sub(seats).status).toBe("under_cancellation");
      expect(await trace()).toBe(`auto:${acc.orgId}`);
      expect(await sync()).toMatchObject({ ok: true });
      expect(fake.sub(seats).status).toBe("active");
    });

    it("fejler genoptagelsen, prøves der igen", async () => {
      await sync();
      await seedMember(acc);
      fake.failOnce("resume", seats);
      expect(await sync()).toMatchObject({ ok: false });
      expect((await row()).maxSeats).toBe(3);
      expect(await sync()).toMatchObject({ ok: true });
      expect(fake.sub(seats).status).toBe("active");
    });
  });

  describe("samtidige kald og sporet, der lader pladserne fortsætte", () => {
    const continues = async () => {
      expect(fake.sub(seats).status).toBe("under_cancellation");
      expect(await trace()).toBe(`auto:${acc.orgId}`);
      await seedMember(acc);
      await sync();
      expect(fake.sub(seats).status).toBe("active");
    };

    it("en forsinket besked om genoptagelse rydder ikke sporet af et nyere stop", async () => {
      await sync();
      expect((await deliverResumed()).status).toBe(200);
      await continues();
    });

    it("et gammelt spor af kundens eget stop står ikke i vejen, når pladserne har løbet siden", async () => {
      await webCaller(acc).subscription.stopSeats({
        organizationId: acc.orgId,
      });
      await fake.api.resume(seats);
      await settle();
      await sync();
      await continues();
    });

    it("stopper kunden dem i en anden fane, mens Behold pladserne er på vej, vinder det nyeste valg", async () => {
      const { keepSeats, stopSeats } = webCaller(acc).subscription;
      const org = { organizationId: acc.orgId };
      await stopSeats(org);
      await settle();
      const { resume } = fake.api;
      fake.api.resume = async (uuid: string) => {
        const answer = await resume(uuid);
        await stopSeats(org);
        return answer;
      };
      await keepSeats(org).catch(() => {});
      fake.api.resume = resume;
      // Ikke "keep": det ældre valg må ikke skrive hen over det nye stop.
      expect(await trace()).toMatch(/^seats-only/);
      await cron();
      expect(fake.sub(seats).status).toBe("under_cancellation");
    });

    it("fjernes brugeren, mens pladsen genoptages, stoppes den ved den næste afstemning", async () => {
      await sync();
      const joined = await seedMember(acc);
      const { resume } = fake.api;
      fake.api.resume = async (uuid: string) => {
        const answer = await resume(uuid);
        await db.delete(members).where(eq(members.userId, joined.userId));
        await sync();
        return answer;
      };
      await sync();
      expect(await trace()).toBeUndefined();
      fake.api.resume = resume;
      await cron();
      await continues();
    });

    it("en forsinket besked med et lavere antal sænker ikke pladserne", async () => {
      await sync();
      await seedMember(acc);
      await seedMember(acc);
      await sync();
      expect((await row()).maxSeats).toBe(4);
      expect((await deliverResumed(1)).status).toBe(200);
      expect((await row()).maxSeats).toBe(4);
    });

    it("genoptages pladserne uden om appen, gælder sporet ikke længere", async () => {
      await sync();
      await settle();
      await fake.api.resume(seats);
      expect((await deliverResumed()).status).toBe(200);
      expect(await trace()).toBeUndefined();
    });
  });

  describe("en besked om genoptagelse, mens pladsen stoppes", () => {
    /** Beskeden kommer, efter at sporet er gemt, og før opsigelsen lander. */
    const during = (messages: number, answer?: Error) => {
      const { cancel } = fake.api;
      fake.api.cancel = async (uuid: string) => {
        fake.api.cancel = cancel;
        for (let i = 0; i < messages; i++)
          expect((await deliverResumed()).status).toBe(200);
        const result = await cancel(uuid);
        if (answer) throw answer;
        return result;
      };
    };
    const continues = async () => {
      expect(fake.sub(seats).status).toBe("under_cancellation");
      expect(await trace()).toBe(`auto:${acc.orgId}`);
      await seedMember(acc);
      await cron();
      expect(fake.sub(seats).status).toBe("active");
      expect(await trace()).toBeUndefined();
    };

    /** Vores egen opsigelse er ikke bekræftet, så den må ikke ophæves. */
    const stays = async () => {
      expect(await trace()).toBe(`auto-sent:${acc.orgId}`);
      fake.writes = [];
      await seedMember(acc);
      await cron();
      expect(fake.sub(seats).status).toBe("under_cancellation");
      expect(fake.writes).toEqual([]);
    };

    it.each([
      ["én besked", 1],
      ["samme besked to gange", 2],
    ])("%s: pladsen fortsætter, når den bruges", async (_n, count) => {
      during(count);
      await sync();
      await continues();
    });

    it("går svaret på opsigelsen tabt, fortsætter pladsen ikke", async () => {
      during(1, new Error("timeout"));
      await sync();
      await stays();
    });

    it("det samme, når opsigelsen først lander efter beskeden", async () => {
      const { cancel } = fake.api;
      fake.api.cancel = async () => {
        throw new Error("timeout");
      };
      await sync();
      await deliverResumed();
      fake.api.cancel = cancel;
      await cancel(seats);
      await deliverResumed();
      await stays();
    });

    it("fornyes pladsen lige før opsigelsen, passer slutdatoen stadig", async () => {
      fake.before("cancel", seats, () => fake.renew(seats));
      await sync();
      await continues();
    });
  });

  describe("kunden stopper pladserne, mens de genoptages", () => {
    const stop = () =>
      webCaller(acc).subscription.stopSeats({ organizationId: acc.orgId });
    const cancelPlan = () =>
      webCaller(acc).subscription.cancel({
        organizationId: acc.orgId,
        reason: "other",
      });
    /** Kør `act`, før genoptagelsen lander. */
    const duringResume = async (
      act: () => Promise<unknown>,
      answer?: Error,
    ) => {
      await sync();
      await seedMember(acc);
      const { resume } = fake.api;
      fake.api.resume = async (uuid: string) => {
        fake.api.resume = resume;
        await act();
        const result = await resume(uuid);
        if (answer) throw answer;
        return result;
      };
      await sync();
    };
    const staysStopped = async () => {
      expect(fake.sub(seats).status).toBe("under_cancellation");
      await resumeSeatsInUse(acc.orgId);
      await cron();
      expect(fake.sub(seats).status).toBe("under_cancellation");
      fake.advance(60);
      expect(seatCharges()).toEqual([]);
    };

    const stopping = async () =>
      (await webCaller(acc).subscription.seatAddOns())?.stopping;
    /** Som om genoptagelsen blev sendt for så længe siden. */
    const aged = (minutes: number) =>
      db
        .update(verifications)
        .set({ updatedAt: new Date(Date.now() - minutes * 60_000) })
        .where(eq(verifications.id, `seat-stop:${seats}`));
    const IN_PROGRESS = { success: true, seatsStopping: true };
    const DONE = { success: true, seatsStopping: false };
    const pendingTrace = () => `seats-only-resuming:${acc.orgId}`;
    const stoppedTrace = () => `seats-only:${acc.orgId}`;
    /** Kunden stopper, svaret går tabt, og genoptagelsen er ikke landet. */
    const lostAnswer = async (act: () => Promise<unknown> = stop) => {
      await sync();
      await seedMember(acc);
      const { resume } = fake.api;
      fake.api.resume = async () => {
        fake.api.resume = resume;
        await act();
        throw new Error("timeout");
      };
      await sync();
      expect(fake.sub(seats).status).toBe("under_cancellation");
      expect(await trace()).toBe(pendingTrace());
      return () => resume(seats);
    };

    it("kunden får at vide, at det er i gang, og det gøres færdigt af sig selv", async () => {
      await duringResume(async () => {
        expect(await stop()).toMatchObject(IN_PROGRESS);
        expect(await stopping()).toBe("underway");
        // Et ekstra klik ændrer intet.
        expect(await stop()).toMatchObject(IN_PROGRESS);
      });
      expect(fake.sub(seats).status).toBe("under_cancellation");
      expect(await trace()).toBe(stoppedTrace());
      expect(await stopping()).toBeNull();
      expect(alarms()).toEqual([]);
      await staysStopped();
    });

    it("det samme, når hele planen opsiges: planen er opsagt med det samme", async () => {
      await duringResume(async () => {
        expect(await cancelPlan()).toMatchObject(IN_PROGRESS);
      });
      expect(fake.sub(base).status).toBe("under_cancellation");
      expect((await row()).cancelAtPeriodEnd).toBe(true);
      expect((await row()).cancellationReasonAt).not.toBeNull();
      expect(await stopping()).toBeNull();
      await staysStopped();
    });

    it("går svaret på genoptagelsen tabt, siges det ikke gennemført, før det står fast", async () => {
      await duringResume(stop, new Error("timeout"));
      expect(await stop()).toMatchObject(IN_PROGRESS);
      expect(await stopping()).toBe("underway");
      await cron();
      expect(await trace()).toBe(pendingTrace());
      await aged(61);
      expect(await stopping()).toBeNull();
      expect(await stop()).toMatchObject(DONE);
      await cron();
      expect(await trace()).toBe(stoppedTrace());
      await staysStopped();
    });

    it.each([
      ["beskeden fra Alunta", () => deliverResumed()],
      [
        "beskeden, også når den kommer to gange",
        async () => {
          await deliverResumed();
          await deliverResumed();
        },
      ],
      ["den daglige afstemning, når beskeden er gået tabt", () => cron()],
      [
        "den daglige afstemning en time senere",
        async () => {
          await aged(61);
          await cron();
        },
      ],
    ])(
      "lander genoptagelsen først bagefter, stopper %s dem",
      async (_n, finish) => {
        const land = await lostAnswer();
        await cron();
        expect(await trace()).toBe(pendingTrace());
        await land();
        expect(fake.sub(seats).status).toBe("active");
        await finish();
        expect(fake.sub(seats).status).toBe("under_cancellation");
        expect(await trace()).toBe(stoppedTrace());
        expect(await stopping()).toBeNull();
        expect(alarms()).toEqual([]);
        await staysStopped();
      },
    );

    it("kan stoppene ikke slås op, fortsætter resten af afstemningen", async () => {
      await set({ maxSeats: 9, seatCount: 9 });
      const lookup = vi
        .spyOn(db.query.verifications, "findMany")
        .mockImplementationOnce((() =>
          Promise.reject(new Error("databasen svarer ikke"))) as never);
      await cron();
      await expect(lookup.mock.results[0].value).rejects.toThrow();
      expect((await row()).maxSeats).toBe(3);
    });

    it("det samme, når hele planen er opsagt imens", async () => {
      const land = await lostAnswer(cancelPlan);
      await land();
      await cron();
      expect(fake.sub(seats).status).toBe("under_cancellation");
      await staysStopped();
    });

    describe("er perioden fornyet, før stoppet lykkes", () => {
      const status = async () => webCaller(acc).subscription.seatAddOns();
      /** Den gamle periode er slut, og Better Auth rydder udløbne rækker. */
      const periodPassed = async () => {
        await db
          .update(verifications)
          .set({
            expiresAt: sql`${verifications.expiresAt} - interval '10 days'`,
            updatedAt: new Date(Date.now() - 10 * 86_400_000),
          })
          .where(eq(verifications.id, `seat-stop:${seats}`));
        fake.renew(seats);
        await db
          .delete(verifications)
          .where(lt(verifications.expiresAt, new Date()));
      };
      const savedEnd = async () =>
        (
          await db
            .select({ endsAt: verifications.expiresAt })
            .from(verifications)
            .where(eq(verifications.id, `seat-stop:${seats}`))
        )[0].endsAt.toISOString();

      it.each([
        ["den daglige afstemning", () => cron()],
        ["beskeden fra Alunta", () => deliverResumed()],
        ["et klik mere", () => stop()],
      ])(
        "%s stopper dem, og siden siger, at de blev fornyet",
        async (_n, finish) => {
          const land = await lostAnswer();
          await land();
          await periodPassed();
          expect(await status()).toMatchObject({
            stopping: "delayed",
            stoppedLate: true,
          });
          await finish();
          expect(fake.sub(seats).status).toBe("under_cancellation");
          expect(await status()).toMatchObject({
            stopping: null,
            stoppedLate: true,
          });
          expect(await trace()).toBe(`seats-only-late:${acc.orgId}`);
          expect(await savedEnd()).toBe(
            new Date(fake.sub(seats).end_date as string).toISOString(),
          );
          // Der er en betalt periode at tage stilling til.
          expect(alarms()).toHaveLength(1);
          await cron();
          expect(alarms()).toHaveLength(1);
        },
      );

      it("beholder kunden dem så, er beskeden væk", async () => {
        const land = await lostAnswer();
        await land();
        await periodPassed();
        await cron();
        expect(await status()).toMatchObject({ resumable: 1 });
        await webCaller(acc).subscription.keepSeats({
          organizationId: acc.orgId,
        });
        expect(await status()).toMatchObject({ stoppedLate: false });
      });

      it("er de stoppet i tide, siges det ikke", async () => {
        const land = await lostAnswer();
        await land();
        expect(await status()).toMatchObject({ stoppedLate: false });
        await cron();
        expect(await status()).toMatchObject({ stoppedLate: false });
      });
    });

    describe("ændres abonnementet, mens stoppet venter, prøves der stadig hver dag", () => {
      const failsThenStops = async () => {
        await aged(5);
        fake.failOnce("cancel", seats);
        await cron();
        expect(fake.sub(seats).status).toBe("active");
        expect(await stopping()).toBe("delayed");
        await cron();
        expect(fake.sub(seats).status).toBe("under_cancellation");
        expect(await stopping()).toBeNull();
      };

      it("kunden skifter plan", async () => {
        const land = await lostAnswer();
        await land();
        fake.add("new-base", {
          plan: BASE_PLAN,
          paidDays: 20,
          externalId: acc.orgId,
          customer: `cust-${acc.userId}`,
        });
        fake.sub(base).status = "cancelled";
        await set({ aluntaSubscriptionId: "new-base" });
        await failsThenStops();
      });

      it("kunden skifter plan, og pladsen er tom: vores stop afløser ikke kundens", async () => {
        const land = await lostAnswer();
        await land();
        await aged(61);
        await set({ aluntaSubscriptionId: "new-base" });
        fake.add("new-base", {
          plan: BASE_PLAN,
          paidDays: 20,
          externalId: acc.orgId,
          customer: `cust-${acc.userId}`,
        });
        fake.sub(base).status = "cancelled";
        await db
          .delete(members)
          .where(
            and(
              eq(members.organizationId, acc.orgId),
              eq(members.role, "member"),
            ),
          );
        await sync();
        expect(await trace()).toBe(pendingTrace());
      });

      it("planen opsiges uden om appen", async () => {
        const land = await lostAnswer();
        await land();
        await fake.api.cancel(base);
        await set({ cancelAtPeriodEnd: true, canceledAt: new Date() });
        await failsThenStops();
      });

      it("planen er helt slut", async () => {
        const land = await lostAnswer();
        await land();
        fake.sub(base).status = "cancelled";
        await set({ status: "canceled", canceledAt: new Date() });
        await failsThenStops();
      });

      it("er pladserne selv sluttet, er der intet mere at prøve", async () => {
        await lostAnswer();
        Object.assign(fake.sub(seats), {
          status: "cancelled",
          end_date: new Date(Date.now() - 86_400_000).toISOString(),
        });
        await aged(61);
        await cron();
        fake.writes.length = 0;
        await cron();
        expect(fake.writes).toEqual([]);
        expect(await trace()).toBe(stoppedTrace());
      });
    });

    describe("kunden tilføjer pladser igen, mens et gammelt stop venter", () => {
      const buy = async (replaces: string[]) => {
        // To ekstra pladser i brug, så antallet passer til købet.
        await seedMember(acc);
        fake.add("bought", {
          quantity: 2,
          paidDays: 30,
          externalId: acc.orgId,
          customer: `cust-${acc.userId}`,
          replaces,
        });
      };

      it.each([
        ["der erstatter de gamle", () => buy([seats])],
        ["der ikke nævner de gamle", () => buy([])],
      ])("et nyt køb, %s, bliver ikke stoppet", async (_n, purchase) => {
        const land = await lostAnswer();
        await land();
        await purchase();
        await deliverResumed();
        await cron();
        await aged(61);
        await cron();
        expect(fake.sub(seats).status).toBe("under_cancellation");
        expect(fake.sub("bought")).toMatchObject({
          status: "active",
          quantity: 2,
        });
      });

      it("en invitation hæver ikke pladser, der er ved at blive stoppet", async () => {
        const land = await lostAnswer();
        await land();
        fake.writes.length = 0;
        expect(await nextSeatIsAutomatic(acc.orgId)).toBe(false);
        expect(await tryAutoExpandSeats(acc.orgId)).toMatchObject({
          expanded: false,
        });
        expect(fake.writes).toEqual([]);
      });

      it("Behold pladserne vinder over det gamle stop", async () => {
        const land = await lostAnswer();
        await land();
        await webCaller(acc).subscription.keepSeats({
          organizationId: acc.orgId,
        });
        await deliverResumed();
        await cron();
        expect(fake.sub(seats).status).toBe("active");
        expect(await stopping()).toBeNull();
      });
    });

    it("kan de ikke stoppes, ser kunden det, og der prøves hver dag, til det lykkes", async () => {
      await duringResume(async () => {
        await stop();
        fake.failOnce("cancel", seats);
      });
      expect(fake.sub(seats).status).toBe("active");
      expect(await stopping()).toBe("underway");
      await aged(5);
      expect(await stopping()).toBe("delayed");
      for (let day = 1; day <= 2; day++) {
        admin.mockClear();
        fake.failOnce("cancel", seats);
        await cron();
        expect(alarms()).toHaveLength(1);
        expect(await trace()).toBe(pendingTrace());
        await aged(60 * 24 * day);
        expect(await stopping()).toBe("delayed");
      }
      await cron();
      expect(await stopping()).toBeNull();
      expect(await trace()).toBe(stoppedTrace());
      await staysStopped();
    });

    it("står pladsen også tom, afløses kundens stop ikke af vores", async () => {
      await duringResume(async () => {
        await stop();
        fake.failOnce("cancel", seats);
      });
      await aged(61);
      await db
        .delete(members)
        .where(
          and(
            eq(members.organizationId, acc.orgId),
            eq(members.role, "member"),
          ),
        );
      await sync();
      expect(await trace()).toBe(pendingTrace());
      await cron();
      expect(await trace()).toBe(stoppedTrace());
    });

    it("fejler beskedens stop, tager den daglige afstemning det", async () => {
      const land = await lostAnswer();
      await land();
      fake.failOnce("cancel", seats);
      expect((await deliverResumed()).status).toBe(200);
      expect(alarms()).toHaveLength(1);
      expect(await trace()).toBe(pendingTrace());
      await cron();
      await staysStopped();
    });

    it("fejler et ekstra klik, er stoppet stadig i gang, og det gøres færdigt", async () => {
      await duringResume(async () => {
        await stop();
        fake.failOnce("cancel", seats);
      });
      fake.failOnce("cancel", seats);
      await expect(stop()).resolves.toMatchObject(IN_PROGRESS);
      expect(await trace()).toBe(pendingTrace());
      expect(await stop()).toMatchObject(DONE);
      await staysStopped();
    });

    it("vælger kunden at beholde dem, mens stoppet gøres færdigt, løber de videre", async () => {
      const land = await lostAnswer();
      await land();
      const { cancel } = fake.api;
      fake.api.cancel = async (uuid: string) => {
        fake.api.cancel = cancel;
        await webCaller(acc).subscription.keepSeats({
          organizationId: acc.orgId,
        });
        return cancel(uuid);
      };
      await cron();
      expect(fake.sub(seats).status).toBe("active");
      // Pladsen er i brug, så valget er opfyldt.
      expect(await trace()).toBeUndefined();
    });

    it("er genoptagelsen landet, stopper kundens klik dem med det samme", async () => {
      await sync();
      await seedMember(acc);
      const { resume } = fake.api;
      fake.api.resume = async (uuid: string) => {
        fake.api.resume = resume;
        const result = await resume(uuid);
        await stop();
        return result;
      };
      await sync();
      await staysStopped();
    });

    it("stopper kunden først, begynder genoptagelsen slet ikke", async () => {
      await sync();
      await seedMember(acc);
      const { listAllForCustomer } = fake.api;
      fake.api.listAllForCustomer = async (...args) => {
        fake.api.listAllForCustomer = listAllForCustomer;
        await resumeSeatsInUse(acc.orgId);
        return listAllForCustomer(...args);
      };
      expect(await stop()).toMatchObject({ success: true });
      expect(fake.writes).toEqual([`cancel:${seats}`]);
      await staysStopped();
    });

    it("stopper kunden, efter at sporet er læst, genoptages de heller ikke", async () => {
      await sync();
      await seedMember(acc);
      const { listAllForCustomer } = fake.api;
      let calls = 0;
      fake.api.listAllForCustomer = async (...args) => {
        const answer = await listAllForCustomer(...args);
        // Andet opslag er genoptagelsens eget.
        if (++calls === 2) await stop();
        return answer;
      };
      await sync();
      expect(fake.writes).toEqual([`cancel:${seats}`]);
      await staysStopped();
    });

    it("to samtidige genoptagelser forstyrrer ikke hinanden", async () => {
      await sync();
      await seedMember(acc);
      await Promise.all([sync(), sync(), sync()]);
      expect(fake.sub(seats).status).toBe("active");
      expect(await trace()).toBeUndefined();
      expect((await row()).maxSeats).toBe(3);
    });
  });

  describe("kunden vælger at beholde tomme pladser", () => {
    const web = () => webCaller(acc).subscription;
    const org = () => ({ organizationId: acc.orgId });
    const keep = async () => {
      await web().stopSeats(org());
      await web().keepSeats(org());
      expect(await trace()).toBe(`keep:${acc.orgId}`);
    };
    const staysAlive = async () => {
      await cron();
      await settle();
      await cron();
      expect(fake.sub(seats).status).toBe("active");
      fake.advance(40);
      await cron();
      expect(seatCharges().length).toBeGreaterThan(0);
      expect(fake.sub(seats).status).toBe("active");
    };

    it("de fornyes, også efter næste afstemning og næste periode", async () => {
      await keep();
      await staysAlive();
    });

    it("Alunta spørges ikke om en opsigelse, så et fejlet opslag giver ingen alarm", async () => {
      await keep();
      await settle();
      const preview = vi.fn(async () => {
        throw new Error("Alunta svarer ikke");
      });
      fake.api.cancelPreview = preview;
      await cron();
      expect(preview).not.toHaveBeenCalled();
      expect(alarms()).toEqual([]);
      expect(fake.sub(seats).status).toBe("active");
    });

    it("hele vejen: antal, pladser og betaling er uændret i tre måneder", async () => {
      await keep();
      const { quantity, unit_price } = fake.sub(seats);
      fake.writes.length = 0;
      for (let month = 1; month <= 3; month++) {
        await settle();
        await cron();
        fake.advance(31);
        await cron();
        expect(fake.sub(seats)).toMatchObject({
          status: "active",
          end_date: null,
          quantity,
          unit_price,
        });
        expect((await row()).maxSeats).toBe(3);
        expect(await trace()).toBe(`keep:${acc.orgId}`);
      }
      expect(seatCharges().length).toBeGreaterThanOrEqual(3);
      expect(fake.writes).toEqual([]);
      expect(alarms()).toEqual([]);
    });

    it("beskeden om genoptagelsen fjerner ikke valget, heller ikke forsinket", async () => {
      await keep();
      await deliverResumed();
      await settle();
      await deliverResumed();
      expect(await trace()).toBe(`keep:${acc.orgId}`);
      await staysAlive();
    });

    it("det samme, når planen genaktiveres med pladserne", async () => {
      await web().cancel({ ...org(), reason: "other" });
      await web().reactivate({ ...org(), includeSeats: true });
      await staysAlive();
    });

    it("vælger kunden det, mens vi stopper dem, løber de videre", async () => {
      const { cancel } = fake.api;
      fake.api.cancel = async (uuid: string) => {
        fake.api.cancel = cancel;
        await web().keepSeats(org());
        return cancel(uuid);
      };
      await sync();
      expect(fake.sub(seats).status).toBe("active");
      await staysAlive();
    });

    it.each([
      ["opslaget før", "active", 0],
      ["selve", "under_cancellation", 1],
    ])(
      "vælger kunden det, mens vi stopper dem, og fejler %s genoptagelsen, er udfaldet kendt",
      async (_n, status, told) => {
        const { cancel, listAllForCustomer } = fake.api;
        fake.api.cancel = async (uuid: string) => {
          fake.api.cancel = cancel;
          await web().keepSeats(org());
          const answer = await cancel(uuid);
          if (told) fake.failOnce("resume", uuid);
          else
            fake.api.listAllForCustomer = async () => {
              fake.api.listAllForCustomer = listAllForCustomer;
              throw new Error("timeout");
            };
          return answer;
        };
        admin.mockClear();
        await sync();
        expect(fake.sub(seats).status).toBe(status);
        expect(alarms()).toHaveLength(told);
        if (told)
          expect(JSON.stringify(alarms())).toContain("prøves ikke igen");
      },
    );

    it("valget ophører, når pladsen har været i brug", async () => {
      await keep();
      const joined = await seedMember(acc);
      await cron();
      expect(await trace()).toBeUndefined();
      await db.delete(members).where(eq(members.userId, joined.userId));
      await cron();
      expect(fake.sub(seats).status).toBe("under_cancellation");
      expect(await trace()).toBe(`auto:${acc.orgId}`);
    });

    it("valget ophører, når kunden selv stopper pladserne", async () => {
      await keep();
      await web().stopSeats(org());
      expect(fake.sub(seats).status).toBe("under_cancellation");
      expect(await trace()).toBe(`seats-only:${acc.orgId}`);
      await cron();
      fake.advance(60);
      expect(seatCharges()).toEqual([]);
    });

    it("valget ophører, når kunden skifter plan", async () => {
      await keep();
      const next = `ny-${acc.userId}`;
      fake.subs.delete(base);
      fake.add(next, {
        plan: BASE_PLAN,
        paidDays: 20,
        externalId: acc.orgId,
        customer: `cust-${acc.userId}`,
      });
      await set({ aluntaSubscriptionId: next });
      await cron();
      expect(fake.sub(seats).status).toBe("under_cancellation");
      await seedMember(acc);
      await cron();
      expect(fake.sub(seats).status).toBe("active");
    });
  });

  it("pladser, kunden selv har stoppet, genoptages aldrig af sig selv", async () => {
    await webCaller(acc).subscription.stopSeats({ organizationId: acc.orgId });
    await sync();
    await seedMember(acc);
    await resumeSeatsInUse(acc.orgId);
    await cron();
    expect(fake.writes).toEqual([`cancel:${seats}`]);
    expect(await webCaller(acc).subscription.seatAddOns()).toMatchObject({
      stoppedEmpty: false,
      resumable: 1,
    });
  });

  describe("kunden stopper pladser, vi allerede har stoppet", () => {
    const staysStopped = async () => {
      expect(await trace()).toBe(`seats-only:${acc.orgId}`);
      await seedMember(acc);
      await resumeSeatsInUse(acc.orgId);
      await cron();
      expect(fake.sub(seats).status).toBe("under_cancellation");
      expect(await webCaller(acc).subscription.seatAddOns()).toMatchObject({
        stoppedEmpty: false,
        resumable: 1,
      });
    };

    it("kun pladserne: de fortsætter ikke af sig selv", async () => {
      await sync();
      await webCaller(acc).subscription.stopSeats({
        organizationId: acc.orgId,
      });
      await staysStopped();
    });

    it("samtidig med os: de fortsætter heller ikke", async () => {
      const { cancel } = fake.api;
      fake.api.cancel = async (uuid: string) => {
        fake.api.cancel = cancel;
        await sync();
        return cancel(uuid);
      };
      await webCaller(acc).subscription.stopSeats({
        organizationId: acc.orgId,
      });
      await staysStopped();
    });

    it("hele planen, som så genoptages uden om appen: pladserne følger ikke med", async () => {
      await sync();
      await webCaller(acc).subscription.cancel({
        organizationId: acc.orgId,
        reason: "other",
      });
      await fake.api.resume(base);
      await set({ cancelAtPeriodEnd: false, canceledAt: null });
      await staysStopped();
    });
  });

  it("et påbegyndt køb, der ikke er betalt, står ikke i vejen for, at pladsen fortsætter", async () => {
    await sync();
    fake.add(`ubetalt-${acc.userId}`, {
      status: "pending",
      externalId: acc.orgId,
      customer: `cust-${acc.userId}`,
      replaces: [seats],
    });
    await seedMember(acc);
    expect(await nextSeatIsAutomatic(acc.orgId)).toBe(true);
    expect(await sync()).toMatchObject({ ok: true, maxSeats: 3 });
    expect(fake.sub(seats).status).toBe("active");
  });

  describe("er det ikke entydigt, stoppes fornyelsen ikke", () => {
    const extra = (opts: Parameters<FakeAlunta["add"]>[1]) =>
      fake.add(`andet-${acc.userId}`, {
        externalId: acc.orgId,
        customer: `cust-${acc.userId}`,
        ...opts,
      });
    const otherOrg = async () => {
      const other = await seedAccount();
      await db
        .update(subscriptions)
        .set({
          planTier: "team",
          aluntaSubscriptionId: `base-${other.userId}`,
          aluntaCustomerId: `cust-${acc.userId}`,
        })
        .where(eq(subscriptions.organizationId, other.orgId));
      return other;
    };

    const unclear: [string, () => unknown][] = [
      ["en anden organisation deler kunden hos Alunta", otherOrg],
      [
        "ejeren af pladserne er ukendt",
        () => {
          fake.sub(seats).external_customer_id = `anden-${acc.orgId}`;
        },
      ],
      [
        "et køb er begyndt, men ikke betalt",
        () => extra({ status: "pending" }),
      ],
      ["der er to tilkøb", () => extra({})],
      ["et andet tilkøb løber ud", () => fake.api.cancel(extra({}).uuid)],
      [
        "et andet tilkøb med ukendt ejer løber ud",
        () => fake.api.cancel(extra({ externalId: `anden-${acc.orgId}` }).uuid),
      ],
      ["der er en plan mere", () => extra({ plan: BASE_PLAN })],
      [
        "planen løber ikke længere hos Alunta",
        () => {
          fake.sub(base).status = "cancelled";
        },
      ],
      [
        "kunden har lige selv stoppet, og det kan ikke ses hos Alunta endnu",
        async () => {
          await webCaller(acc).subscription.stopSeats({
            organizationId: acc.orgId,
          });
          await fake.api.resume(seats);
        },
      ],
    ];

    // Rækkerne består også med koden fra før, fornyelsen kunne stoppes.
    describe.each(unclear)("antallet er som i dag: %s", (_n, given) => {
      it.each([
        ["ingen ekstra i brug", 0, ["1"]],
        ["to ekstra i brug", 2, ["2"]],
        ["fem ekstra i brug", 5, []],
      ])("%s", async (_u, extraUsers, quantities) => {
        fake.sub(seats).quantity = 5;
        await set({ maxSeats: 7, seatCount: 7 });
        await given();
        for (let i = 0; i < extraUsers; i++) await seedMember(acc);
        fake.writes = [];
        await sync();
        expect(fake.writes).toEqual(
          quantities.map((q) => `quantity:${seats}:${q}`),
        );
        expect(fake.sub(seats).status).toBe("active");
      });
    });

    it.each(unclear)("%s", async (_n, given) => {
      await given();
      fake.writes = [];
      await sync();
      await cron();
      expect(fake.sub(seats)).toMatchObject({ status: "active", quantity: 1 });
      expect(fake.writes).toEqual([]);
      expect((await row()).maxSeats).toBeGreaterThanOrEqual(3);
    });

    // Består også med koden fra før: samme abonnement og samme antal.
    describe("antallet er som i dag: egne pladser og nogle med uklar ejer", () => {
      const uncertain = () => `andet-${acc.userId}`;
      const paid = () =>
        [...fake.subs.values()]
          .filter((s) => s.plan?.uuid === SEATS_PLAN && s.status === "active")
          .reduce((sum, s) => sum + (s.quantity ?? 0), 0);

      it.each<[number, number, number, "egne" | "uklare" | null, number]>([
        // egne, uklare, ekstra i brug, hvem ændres, betalt bagefter
        [1, 5, 5, null, 6],
        [1, 5, 2, "uklare", 3],
        [1, 5, 0, "uklare", 2],
        [5, 1, 0, "egne", 2],
        [5, 1, 2, "egne", 3],
        [2, 2, 4, "egne", 6],
      ])(
        "%i egne, %i uklare, %i i brug",
        async (own, other, used, changed, total) => {
          await otherOrg();
          fake.sub(seats).quantity = own;
          extra({ externalId: acc.userId, quantity: other });
          await set({ maxSeats: 9, seatCount: 9 });
          for (let i = 0; i < used; i++) await seedMember(acc);
          await sync();
          const uuid = changed === "egne" ? seats : uncertain();
          expect(fake.writes).toEqual(
            changed ? [`quantity:${uuid}:${Math.max(used, 1)}`] : [],
          );
          expect(paid()).toBe(total);
        },
      );

      it("rækken er knyttet direkte til et pladsabonnement", async () => {
        fake.sub(base).plan = { uuid: SEATS_PLAN, name: "Plan" };
        fake.sub(base).quantity = 4;
        await set({ maxSeats: 6, seatCount: 6 });
        await seedMember(acc);
        await seedMember(acc);
        await sync();
        expect(fake.writes).toEqual([`quantity:${base}:2`]);
      });
    });

    it("har en anden organisation på samme kunde flest pladser, hæves intet", async () => {
      const other = await otherOrg();
      extra({ externalId: other.orgId, quantity: 5 });
      for (let i = 0; i < 3; i++) await seedMember(acc);
      expect(await sync()).toMatchObject({ ok: false });
      expect(fake.writes).toEqual([]);
    });

    it("hæves antallet, mens vi ser efter, stoppes fornyelsen ikke", async () => {
      fake.sub(seats).quantity = 3;
      await set({ maxSeats: 5, seatCount: 5 });
      const { updateQuantity } = fake.api;
      fake.api.updateQuantity = async (uuid: string, quantity: number) => {
        const answer = await updateQuantity(uuid, quantity);
        fake.sub(uuid).quantity = 2;
        return answer;
      };
      await sync();
      expect(fake.sub(seats).status).toBe("active");
    });

    it("antallet følger stadig brugen ned til 1 og op igen, og admin får kun besked om ændringen", async () => {
      Object.assign(fake.sub(seats), {
        external_customer_id: `anden-${acc.orgId}`,
        quantity: 5,
      });
      await set({ maxSeats: 7, seatCount: 7 });
      expect(await sync()).toMatchObject({ ok: true, maxSeats: 3 });
      await cron();
      await cron();
      expect(fake.writes).toEqual([`quantity:${seats}:1`]);
      expect(messages()).toHaveLength(1);
      await seedMember(acc);
      await seedMember(acc);
      expect(await sync()).toMatchObject({ ok: true, maxSeats: 4 });
    });

    it("en anden organisations pladser ændres aldrig og loves ikke væk", async () => {
      const other = await otherOrg();
      const theirs = extra({ externalId: other.orgId, quantity: 3 });
      fake.subs.delete(seats);
      await sync();
      await seedMember(acc);
      expect(await nextSeatIsAutomatic(acc.orgId)).toBe(false);
      expect(await sync()).toMatchObject({ ok: false });
      expect(fake.sub(theirs.uuid)).toMatchObject({
        status: "active",
        quantity: 3,
      });
      expect(fake.writes).toEqual([]);
    });
  });

  it("genaktiverer kunden planen uden pladserne, fornyes de ikke bagefter", async () => {
    await sync();
    const web = webCaller(acc).subscription;
    await web.cancel({ organizationId: acc.orgId, reason: "other" });
    await invite();
    expect((await web.seatAddOns())?.onReactivate).toMatchObject({
      continuing: null,
      leftOut: [{ quantity: 1 }],
    });
    await web.reactivate({ organizationId: acc.orgId, includeSeats: true });
    await cron();
    await resumeSeatsInUse(acc.orgId);
    expect(fake.sub(base).status).toBe("active");
    expect(fake.sub(seats).status).toBe("under_cancellation");
    // Kunden kan stadig vælge at beholde dem.
    expect(await web.seatAddOns()).toMatchObject({
      stoppedEmpty: false,
      resumable: 1,
    });
  });

  it("kan Alunta ikke vise pladserne under genaktiveringen, fornyes de heller ikke bagefter", async () => {
    await sync();
    const web = webCaller(acc).subscription;
    await web.cancel({ organizationId: acc.orgId, reason: "other" });
    await invite();
    fake.failOnce("list");
    expect(
      await web.reactivate({ organizationId: acc.orgId, includeSeats: false }),
    ).toMatchObject({ success: true, seatsUnknown: true });
    await cron();
    await resumeSeatsInUse(acc.orgId);
    expect(fake.sub(base).status).toBe("active");
    expect(fake.sub(seats).status).toBe("under_cancellation");
    expect(await web.seatAddOns()).toMatchObject({ resumable: 1 });
  });

  describe("hvad invitationsdialogen lover", () => {
    const info = () => webCaller(acc).organization.checkSeatAvailability();

    it("en automatisk plads, når der er et pladsabonnement at hæve eller genoptage", async () => {
      await seedMember(acc);
      expect(await info()).toMatchObject({
        canInvite: true,
        canAutoExpand: true,
      });
      fake.failOnce("list");
      expect(await info()).toMatchObject({ canAutoExpand: true });
    });

    it("er pladserne stoppet, men betalt, kan en ny inviteres", async () => {
      await sync();
      expect(await info()).toMatchObject({
        canInvite: true,
        canAutoExpand: false,
      });
      await seedMember(acc);
      expect(await nextSeatIsAutomatic(acc.orgId)).toBe(true);
    });

    it("er perioden slut, skal pladsen købes", async () => {
      await sync();
      fake.advance(10);
      await cron();
      expect(await info()).toMatchObject({
        maxSeats: 2,
        canInvite: false,
        canAutoExpand: false,
      });
    });
  });

  /** Stoppet og sporet er `ms` ældre, end de er. */
  const backdate = async (ms: number) => {
    const at = new Date(Date.now() - ms);
    await db
      .update(verifications)
      .set({ createdAt: at, updatedAt: at })
      .where(eq(verifications.id, `seat-stop:${seats}`));
    for (const c of fake.cancellations) c.at = new Date(c.at.getTime() - ms);
  };
  const MINUTE = 60_000;

  describe("en kollega kommer ind uden en invitation", () => {
    const viaDomain = async () => {
      const id = `domain-${randomUUID()}`;
      const domain = `${id}.test`;
      await db.insert(users).values({
        id,
        email: `ny@${domain}`,
        name: "Ny Kollega",
        emailVerified: true,
      } as never);
      await db.insert(orgVerifiedDomains).values({
        organizationId: acc.orgId,
        domain,
        verificationToken: "attrap",
        status: "verified",
        verifiedAt: new Date(),
      });
      expect(await autoJoinUserToVerifiedOrg(db, id)).toMatchObject({
        joined: true,
      });
    };
    const viaImport = async () => {
      await db.insert(organizationModules).values({
        organizationId: acc.orgId,
        moduleKey: "enterprise",
        isAvailable: true,
        isEnabled: true,
      } as never);
      const email = `${randomUUID()}@import.test`;
      const result = await webCaller(acc).enterprise.importEmployees({
        rows: [
          {
            name: "Ny Kollega",
            email,
            department: null,
            role: "member",
            weeklyHours: 37,
            managerEmail: null,
            startDate: null,
          },
        ],
      });
      expect(result).toMatchObject({ created: [email], errors: [] });
    };
    const endsIn = async (ms: number) => {
      const at = new Date(Date.now() + ms);
      const end = at.toISOString();
      Object.assign(fake.sub(seats), {
        end_date: end,
        current_period_end: end,
      });
      await db
        .update(verifications)
        .set({ expiresAt: at })
        .where(eq(verifications.id, `seat-stop:${seats}`));
    };

    describe.each([
      ["domænelogin", viaDomain],
      ["import", viaImport],
    ])("%s", (_n, join) => {
      it("lige før slutdatoen: pladsen fortsætter med det samme", async () => {
        await sync();
        await endsIn(MINUTE);
        await join();
        await vi.waitFor(async () => {
          expect(fake.sub(seats).status).toBe("active");
          expect(await trace()).toBeUndefined();
        });
        expect(fake.writes).toEqual([`cancel:${seats}`, `resume:${seats}`]);
        expect((await row()).maxSeats).toBe(3);
      });

      it("lige efter slutdatoen: intet starter igen, og den nye beholder adgangen", async () => {
        await sync();
        await endsIn(-1000);
        const list = vi.spyOn(fake.api, "listAllForCustomer");
        await join();
        // Forsøget slår pladserne op to gange og finder ingen, der løber.
        await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
        await cron();
        expect(fake.writes).toEqual([`cancel:${seats}`]);
        expect(seatCharges()).toEqual([]);
        expect(
          await db.$count(members, eq(members.organizationId, acc.orgId)),
        ).toBe(3);
      });

      it("er kunden selv holdt op med pladserne, fortsætter de ikke", async () => {
        await webCaller(acc).subscription.stopSeats({
          organizationId: acc.orgId,
        });
        const list = vi.spyOn(fake.api, "listAllForCustomer");
        await join();
        await cron();
        expect(list).toHaveBeenCalled();
        expect(fake.writes).toEqual([`cancel:${seats}`]);
      });
    });
  });

  describe("sporet gælder kun den opsigelse, vi selv sendte", () => {
    /** Beskeden om genoptagelsen når ikke frem til os. */
    const supportStopsAgain = async () => {
      await fake.api.resume(seats);
      await fake.api.cancel(seats);
      fake.writes = [];
    };
    const staysStopped = async (left?: string) => {
      await resumeSeatsInUse(acc.orgId);
      await sync();
      await cron();
      expect(fake.sub(seats).status).toBe("under_cancellation");
      expect(fake.writes).toEqual([]);
      expect(await trace()).toBe(left);
      fake.advance(60);
      expect(seatCharges()).toEqual([]);
    };

    it.each([
      ["ti minutter", 10 * MINUTE],
      ["to dage", 2 * 24 * 60 * MINUTE],
    ])(
      "opsiger support dem igen efter %s, fortsætter de ikke",
      async (_n, ms) => {
        await sync();
        await backdate(ms);
        await supportStopsAgain();
        await seedMember(acc);
        await staysStopped();
      },
    );

    it("dialogen lover dem heller ikke væk", async () => {
      await sync();
      await backdate(10 * MINUTE);
      await supportStopsAgain();
      expect(await nextSeatIsAutomatic(acc.orgId)).toBe(false);
    });

    it("det samme, når svaret på vores egen opsigelse gik tabt", async () => {
      const { cancel } = fake.api;
      fake.api.cancel = async () => {
        throw new Error("The operation was aborted due to timeout");
      };
      await sync();
      fake.api.cancel = cancel;
      await cancel(seats);
      await backdate(10 * MINUTE);
      await supportStopsAgain();
      await seedMember(acc);
      await staysStopped(`auto-sent:${acc.orgId}`);
    });

    describe("stopper kunden dem, mens det er uvist, hvem der opsagde dem", () => {
      const keep = () =>
        webCaller(acc).subscription.keepSeats({ organizationId: acc.orgId });
      const stop = () =>
        webCaller(acc).subscription.stopSeats({ organizationId: acc.orgId });
      const resumable = async () =>
        (await webCaller(acc).subscription.seatAddOns())?.resumable;

      it("kan kundens klik ikke ophæve en opsigelse, der kan være supports", async () => {
        const { cancel } = fake.api;
        fake.api.cancel = async (uuid: string) => {
          fake.api.cancel = cancel;
          await cancel(uuid);
          return cancel(uuid);
        };
        await sync();
        expect(await trace()).toBe(`auto-sent:${acc.orgId}`);
        await stop();
        expect(await trace()).toBe(`seats-only-sent:${acc.orgId}`);
        expect(await resumable()).toBeFalsy();
        await expect(keep()).rejects.toThrow();
        expect(fake.sub(seats).status).toBe("under_cancellation");
      });

      it("bekræfter Alunta bagefter, at det var os, kan kunden beholde dem", async () => {
        const { cancel } = fake.api;
        fake.api.cancel = async (uuid: string) => {
          fake.api.cancel = cancel;
          const answer = await cancel(uuid);
          await stop();
          return answer;
        };
        await sync();
        expect(await trace()).toBe(`seats-only:${acc.orgId}`);
        await seedMember(acc);
        await cron();
        expect(fake.sub(seats).status).toBe("under_cancellation");
        await keep();
        expect(fake.sub(seats).status).toBe("active");
      });
    });

    it("kan loggen ikke læses, står grunden i den daglige kørsel", async () => {
      await sync();
      await seedMember(acc);
      fake.api.listCancellations = (async () => ({
        data: [{ type: "ukendt" }],
      })) as never;
      await cron();
      expect(await cronErrors()).toContain("pladsantal");
      expect(fake.sub(seats).status).toBe("under_cancellation");
    });

    it("siden lover heller ikke, at de fortsætter", async () => {
      const promised = async () =>
        (await webCaller(acc).subscription.seatAddOns())?.stoppedEmpty;
      await sync();
      expect(await promised()).toBe(true);
      fake.failOnce("events", seats);
      expect(await promised()).toBe(false);
      await backdate(10 * MINUTE);
      await supportStopsAgain();
      expect(await promised()).toBe(false);
    });

    it("fejler databasen efter genoptagelsen, tages vores egen nye opsigelse ikke for en andens", async () => {
      await sync();
      await backdate(10 * MINUTE);
      await seedMember(acc);
      const { resume } = fake.api;
      const remove = db.delete.bind(db);
      fake.api.resume = async (uuid: string) => {
        fake.api.resume = resume;
        const answer = await resume(uuid);
        const spy = vi.spyOn(db, "delete").mockImplementation((() => {
          spy.mockImplementation(remove as never);
          throw new Error("db");
        }) as never);
        return answer;
      };
      await sync();
      expect(fake.sub(seats).status).toBe("under_cancellation");
      await cron();
      expect(fake.sub(seats).status).toBe("active");
      expect(await trace()).toBeUndefined();
    });

    it("løber de igen og er i brug, er det gamle spor væk, før nogen opsiger dem", async () => {
      await sync();
      await backdate(2 * 60 * MINUTE);
      await seedMember(acc);
      await fake.api.resume(seats);
      await cron();
      expect(await trace()).toBeUndefined();
      // Kundens stop bagefter er rettidigt og ikke en afløser for det gamle.
      await webCaller(acc).subscription.stopSeats({
        organizationId: acc.orgId,
      });
      expect(await trace()).toBe(`seats-only:${acc.orgId}`);
      expect(alarms()).toEqual([]);
    });

    it("er vores opsigelse ved at lande, bliver sporet stående, selv om pladserne ser ud til at løbe", async () => {
      await sync();
      await seedMember(acc);
      const { listAllForCustomer } = fake.api;
      fake.api.listAllForCustomer = async (...args) =>
        (await listAllForCustomer(...args)).map((s) =>
          s.uuid === seats ? { ...s, status: "active", end_date: null } : s,
        );
      await sync();
      expect(await trace()).toBe(`auto:${acc.orgId}`);
    });

    it("kan Alunta ikke vise opsigelserne, røres intet, og der prøves igen", async () => {
      await sync();
      await seedMember(acc);
      fake.failOnce("events", seats);
      expect(await sync()).toMatchObject({ ok: false });
      expect(fake.sub(seats).status).toBe("under_cancellation");
      expect(await trace()).toBe(`auto:${acc.orgId}`);
      expect(await sync()).toMatchObject({ ok: true });
      expect(fake.sub(seats).status).toBe("active");
    });

    const entry = () => ({
      uuid: "event-0",
      type: "membership_cancelled",
      created_at: new Date().toISOString() as string | null,
      membership: { uuid: seats },
    });
    it.each<[string, () => unknown]>([
      ["er tomt", () => ({ data: [] })],
      ["ikke er en liste", () => ({ data: { items: [entry()] } })],
      ["slet ikke har noget indhold", () => null],
      [
        "har en ukendt type",
        () => ({ data: [entry(), { ...entry(), type: "membership_paused" }] }),
      ],
      [
        "mangler et tidspunkt",
        () => ({ data: [entry(), { ...entry(), created_at: null }] }),
      ],
      [
        "gælder et andet abonnement",
        () => ({ data: [{ ...entry(), membership: { uuid: base } }] }),
      ],
      [
        "ikke har vores egen opsigelse med",
        () => ({ data: [{ ...entry(), created_at: "2020-01-01T00:00:00Z" }] }),
      ],
    ])(
      "svarer loggen noget, der %s, røres intet, og sporet bliver",
      async (_n, answer) => {
        await sync();
        await seedMember(acc);
        fake.writes = [];
        const { listCancellations } = fake.api;
        fake.api.listCancellations = async () => answer() as never;
        expect(await sync()).toMatchObject({ ok: false });
        await cron();
        expect(fake.writes).toEqual([]);
        expect(fake.sub(seats).status).toBe("under_cancellation");
        expect(await trace()).toBe(`auto:${acc.orgId}`);
        fake.api.listCancellations = listCancellations;
        expect(await sync()).toMatchObject({ ok: true });
        expect(fake.sub(seats).status).toBe("active");
      },
    );
  });

  describe("et betalt køb erstatter pladser, der er ved at fortsætte", () => {
    const bought = () => `købt-${acc.userId}`;
    type Kind = "pladskøb" | "opgradering";
    /** Købet er begyndt, og kunden har ikke betalt endnu. */
    const begin = (kind: Kind) => {
      const upgrade = kind === "opgradering";
      const sub = fake.add(bought(), {
        plan: upgrade ? BUSINESS_PLAN : SEATS_PLAN,
        quantity: upgrade ? 1 : 2,
        paidDays: 30,
        status: "pending",
        externalId: acc.orgId,
        customer: `cust-${acc.userId}`,
        replaces: [upgrade ? base : seats],
      });
      if (upgrade)
        Object.assign(sub.metadata as object, {
          upgrade_from: "team",
          ending_seat_uuids: [seats],
        });
    };
    const pay = async () => {
      fake.sub(bought()).status = "active";
      const body = JSON.stringify({
        event: "subscription.started",
        test_mode: false,
        timestamp: new Date().toISOString(),
        data: {
          external_customer_id: acc.orgId,
          customer: { uuid: `cust-${acc.userId}` },
          subscription: fake.sub(bought()),
        },
      });
      const answer = await webhook(
        new Request("http://test/webhook", {
          method: "POST",
          body,
          headers: {
            Signature: createHmac("sha256", "attrap")
              .update(body)
              .digest("hex"),
          },
        }),
      );
      expect(answer.status).toBe(200);
    };
    /** Kunden betaler kun for købet, og adgangen er der stadig. */
    const onlyThePurchaseRuns = async (kind: Kind) => {
      expect(fake.sub(bought()).status).toBe("active");
      expect(fake.sub(seats).status).toBe("under_cancellation");
      if (kind === "opgradering")
        expect(fake.sub(base).status).toBe("under_cancellation");
      await resumeSeatsInUse(acc.orgId);
      await cron();
      expect(fake.sub(seats).status).toBe("under_cancellation");
      expect(fake.sub(bought()).status).toBe("active");
      expect((await row()).maxSeats).toBeGreaterThanOrEqual(3);
      fake.advance(50);
      expect(seatCharges()).toEqual([]);
      expect(fake.charges.some((c) => c.uuid === bought())).toBe(true);
    };

    describe.each<Kind>(["pladskøb", "opgradering"])("%s", (kind) => {
      beforeEach(async () => {
        await sync();
        begin(kind);
        await seedMember(acc);
      });

      it("fortsatte pladserne før betalingen, stoppes de igen", async () => {
        await sync();
        expect(fake.sub(seats).status).toBe("active");
        await pay();
        await onlyThePurchaseRuns(kind);
      });

      it("er der betalt først, fortsætter de slet ikke", async () => {
        await pay();
        fake.writes = [];
        await sync();
        expect(fake.writes).not.toContain(`resume:${seats}`);
        await onlyThePurchaseRuns(kind);
      });

      it("betales der, efter at pladserne er slået op, begynder genoptagelsen ikke", async () => {
        const { listCancellations } = fake.api;
        fake.api.listCancellations = async (uuid) => {
          fake.api.listCancellations = listCancellations;
          await pay();
          return listCancellations(uuid);
        };
        await sync();
        expect(fake.writes).not.toContain(`resume:${seats}`);
        await onlyThePurchaseRuns(kind);
      });

      it.each(["før", "efter"])(
        "betales der lige %s, genoptagelsen lander, stoppes de igen",
        async (when) => {
          const { resume } = fake.api;
          fake.api.resume = async (uuid: string) => {
            fake.api.resume = resume;
            if (when === "før") await pay();
            const answer = await resume(uuid);
            if (when === "efter") await pay();
            return answer;
          };
          await sync();
          await onlyThePurchaseRuns(kind);
        },
      );

      it("går svaret på genoptagelsen tabt, og lander den efter betalingen, stoppes de alligevel", async () => {
        const { resume } = fake.api;
        fake.api.resume = async () => {
          throw new Error("The operation was aborted due to timeout");
        };
        await sync();
        fake.api.resume = resume;
        await pay();
        await resume(seats);
        await cron();
        await onlyThePurchaseRuns(kind);
      });

      it("kommer beskeden om betalingen to gange, sker der ikke mere", async () => {
        await pay();
        const writes = [...fake.writes];
        await pay();
        expect(fake.writes).toEqual(writes);
        await onlyThePurchaseRuns(kind);
      });

      it("på samme tid, i tilfældig rækkefølge", async () => {
        // Hvert kald til Alunta tager lidt tid, så de to forløb flettes ind i
        // hinanden på en ny måde i hver omgang.
        const wait = () =>
          new Promise((done) => setTimeout(done, Math.random() * 6));
        const { api } = fake;
        const { get, cancel, resume, listCancellations } = api;
        api.get = (uuid) => wait().then(() => get(uuid));
        api.cancel = (uuid) => wait().then(() => cancel(uuid));
        api.resume = (uuid) => wait().then(() => resume(uuid));
        api.listCancellations = (uuid) =>
          wait().then(() => listCancellations(uuid));
        for (let i = 0; i < 25; i++) {
          await Promise.all([wait().then(pay), wait().then(sync), sync()]);
          expect(fake.sub(seats).status, `omgang ${i}`).toBe(
            "under_cancellation",
          );
          expect(fake.sub(bought()).status).toBe("active");
          // Tilbage til før betalingen
          Object.assign(fake.sub(base), { status: "active", end_date: null });
          fake.sub(bought()).status = "pending";
          fake.cancellations = [{ uuid: seats, at: new Date() }];
          await set({
            planTier: "team",
            aluntaSubscriptionId: base,
            maxSeats: 3,
            seatCount: 3,
            status: "active",
            cancelAtPeriodEnd: false,
            canceledAt: null,
          });
          await db
            .insert(verifications)
            .values({
              id: `seat-stop:${seats}`,
              identifier: `seat-stop:${base}`,
              value: `auto:${acc.orgId}`,
              expiresAt: new Date(fake.sub(seats).end_date as string),
            })
            .onConflictDoUpdate({
              target: verifications.id,
              set: { value: `auto:${acc.orgId}`, createdAt: new Date() },
            });
        }
      });
    });

    describe("opgradering, mens kunden selv vælger at beholde pladserne", () => {
      const keep = () =>
        webCaller(acc)
          .subscription.keepSeats({ organizationId: acc.orgId })
          .catch(() => null);
      beforeEach(async () => {
        await webCaller(acc).subscription.stopSeats({
          organizationId: acc.orgId,
        });
        begin("opgradering");
        await seedMember(acc);
      });

      it("uden en betaling virker valget som ellers", async () => {
        await keep();
        expect(fake.sub(seats).status).toBe("active");
      });

      it.each(["før", "efter"])(
        "betales der lige %s, genoptagelsen lander, stoppes de igen",
        async (when) => {
          const { resume } = fake.api;
          fake.api.resume = async (uuid: string) => {
            fake.api.resume = resume;
            if (when === "før") await pay();
            const answer = await resume(uuid);
            if (when === "efter") await pay();
            return answer;
          };
          await keep();
          await onlyThePurchaseRuns("opgradering");
        },
      );

      it("betales der, efter at pladserne er slået op, stoppes de igen", async () => {
        const { listAllForCustomer } = fake.api;
        fake.api.listAllForCustomer = async (...args) => {
          fake.api.listAllForCustomer = listAllForCustomer;
          const answer = await listAllForCustomer(...args);
          await pay();
          return answer;
        };
        await keep();
        await onlyThePurchaseRuns("opgradering");
      });

      it("er der betalt, men beskeden mangler, kan de ikke genoptages", async () => {
        fake.sub(bought()).status = "active";
        fake.writes = [];
        await keep();
        expect(fake.writes).toEqual([]);
      });
    });

    describe.each<Kind>(["pladskøb", "opgradering"])(
      "%s, og sporet kan ikke spærre pladserne",
      (kind) => {
        const keep = () =>
          webCaller(acc)
            .subscription.keepSeats({ organizationId: acc.orgId })
            .then(
              () => "fortsætter",
              () => "fortsætter ikke",
            );
        /** Et påbegyndt køb spærrer for knappen, så det begynder, efter at der er slået op. */
        const customerStops = async () => {
          await webCaller(acc).subscription.stopSeats({
            organizationId: acc.orgId,
          });
          await seedMember(acc);
        };

        it.each([true, false])(
          "kunden beholder dem i samme øjeblik, som der betales (besked om genoptagelsen: %s)",
          async (told) => {
            await customerStops();
            const { resume } = fake.api;
            fake.api.resume = async (uuid: string) => {
              fake.api.resume = resume;
              begin(kind);
              await pay();
              const answer = await resume(uuid);
              if (told) await deliverResumed();
              return answer;
            };
            expect(await keep()).toBe("fortsætter ikke");
            await onlyThePurchaseRuns(kind);
          },
        );

        it.each([true, false])(
          "svaret til kunden går tabt, og genoptagelsen lander efter betalingen (besked: %s)",
          async (told) => {
            await customerStops();
            const { resume } = fake.api;
            fake.api.resume = async () => {
              begin(kind);
              throw new Error("The operation was aborted due to timeout");
            };
            expect(await keep()).toBe("fortsætter ikke");
            fake.api.resume = resume;
            await pay();
            await resume(seats);
            admin.mockClear();
            if (told) await deliverResumed();
            else await cron();
            expect(alarms()).toHaveLength(1);
            await onlyThePurchaseRuns(kind);
            expect(alarms()).toHaveLength(1);
          },
        );

        it("databasen fejler ved betalingen, og vores genoptagelse lander bagefter", async () => {
          await sync();
          begin(kind);
          await seedMember(acc);
          const { resume } = fake.api;
          fake.api.resume = async () => {
            throw new Error("The operation was aborted due to timeout");
          };
          await sync();
          fake.api.resume = resume;
          admin.mockClear();
          const update = db.update.bind(db);
          const spy = vi.spyOn(db, "update").mockImplementation(((
            table: never,
          ) => {
            if (table === (verifications as never)) throw new Error("db");
            return update(table);
          }) as never);
          await pay();
          spy.mockImplementation(update as never);
          expect(JSON.stringify(alarms())).toContain(seats);
          await resume(seats);
          await deliverResumed();
          await onlyThePurchaseRuns(kind);
        });
      },
    );

    it("betales købet, mens vores stop er på vej, kan 'Behold pladserne' ikke ophæve spærringen", async () => {
      begin("pladskøb");
      const purchase = fake.sub(bought());
      fake.subs.delete(bought());
      const { cancel, get, cancelPreview } = fake.api;
      // Købet begynder først, efter at stoppet har slået op.
      fake.api.cancelPreview = async (uuid: string) => {
        const answer = await cancelPreview(uuid);
        fake.subs.set(bought(), purchase);
        return answer;
      };
      let kept: PromiseSettledResult<unknown> | undefined;
      fake.api.cancel = async (uuid: string) => {
        Object.assign(fake.api, { cancel, cancelPreview });
        let answer: Awaited<ReturnType<typeof cancel>> | undefined;
        // Betalingen har spærret sporet, men ikke slået pladserne op endnu.
        fake.api.get = async (id: string) => {
          if (id === seats) {
            fake.api.get = get;
            [kept] = await Promise.allSettled([
              webCaller(acc).subscription.keepSeats({
                organizationId: acc.orgId,
              }),
            ]);
            answer = await cancel(uuid);
          }
          return get(id);
        };
        await pay();
        return answer ?? cancel(uuid);
      };
      await sync();
      expect(kept).toBeDefined();
      expect(await trace()).not.toContain("keep");
      expect(fake.sub(seats).status).toBe("under_cancellation");
      expect(fake.sub(bought()).status).toBe("active");
    });

    it("betales købet, mens 'Behold pladserne' slår op, bliver kundens gamle stop stående", async () => {
      await sync();
      // Kunden har stoppet dem, men ingen opsigelse er landet endnu.
      await db
        .update(verifications)
        .set({
          value: `seats-only-sent:${acc.orgId}`,
          updatedAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
        })
        .where(eq(verifications.id, `seat-stop:${seats}`));
      Object.assign(fake.sub(seats), { status: "active", end_date: null });
      begin("pladskøb");
      const { listAllForCustomer } = fake.api;
      fake.api.listAllForCustomer = async (ids, customer) => {
        fake.api.listAllForCustomer = listAllForCustomer;
        const answer = structuredClone(await listAllForCustomer(ids, customer));
        await pay();
        return answer;
      };
      await Promise.allSettled([
        webCaller(acc).subscription.keepSeats({ organizationId: acc.orgId }),
      ]);
      expect(await trace()).toMatch(/^seats-only/);
      expect(fake.sub(seats).status).toBe("under_cancellation");
      expect(fake.sub(bought()).status).toBe("active");
    });

    it.each(["før", "efter"])(
      "beholder kunden dem, mens vi stopper dem, og betales købet lige %s genoptagelsen, løber kun købet",
      async (when) => {
        const { cancel, resume } = fake.api;
        fake.api.cancel = async (uuid: string) => {
          fake.api.cancel = cancel;
          await webCaller(acc).subscription.keepSeats({
            organizationId: acc.orgId,
          });
          const answer = await cancel(uuid);
          begin("pladskøb");
          if (when === "før") await pay();
          return answer;
        };
        fake.api.resume = async (uuid: string) => {
          fake.api.resume = resume;
          const answer = await resume(uuid);
          // Betalingen så pladserne, lige før de løb igen.
          fake.sub(bought()).status = "active";
          return answer;
        };
        fake.writes.length = 0;
        await sync();
        expect(fake.writes.includes(`resume:${seats}`)).toBe(when === "efter");
        expect(fake.sub(seats).status).toBe("under_cancellation");
        expect(fake.sub(bought()).status).toBe("active");
      },
    );

    it("fejler databasen kun én gang ved betalingen, bliver sporet alligevel spærret", async () => {
      await sync();
      begin("pladskøb");
      const update = db.update.bind(db);
      let failed = 0;
      vi.spyOn(db, "update").mockImplementation(((table: never) => {
        if (table === (verifications as never) && failed++ === 0)
          throw new Error("db");
        return update(table);
      }) as never);
      admin.mockClear();
      await pay();
      expect(failed).toBeGreaterThan(1);
      expect(await trace()).toBe(`seats-only:${acc.orgId}`);
      expect(alarms()).toEqual([]);
    });

    describe("løber begge, opsiges kun det, købet udtrykkeligt har erstattet", () => {
      /** Begge løber og er i brug, så intet andet stopper dem. */
      const bothRun = async (kind: Kind = "pladskøb") => {
        begin(kind);
        fake.sub(bought()).status = "active";
        await seedMember(acc);
        await seedMember(acc);
        admin.mockClear();
      };
      const cancels = () =>
        fake.writes.filter((w) => w.startsWith("cancel:")).sort();

      it("det gamle opsiges én gang, det nye aldrig, og en gentagelse gør intet", async () => {
        await bothRun();
        await cron();
        expect(cancels()).toEqual([`cancel:${seats}`]);
        expect(alarms()).toHaveLength(1);
        expect(JSON.stringify(alarms())).toContain(seats);
        const writes = [...fake.writes];
        await cron();
        await deliverResumed();
        await cron();
        expect(fake.writes).toEqual(writes);
        expect(alarms()).toHaveLength(1);
        expect(fake.sub(bought()).status).toBe("active");
        expect(fake.sub(base).status).toBe("active");
      });

      describe("der er købt flere pladser, end de gamle havde", () => {
        beforeEach(async () => {
          await bothRun();
          fake.sub(bought()).quantity = 5;
          for (let i = 0; i < 3; i++) await seedMember(acc);
          await set({ maxSeats: 7, seatCount: 7 });
        });

        it("beskeden om de gamle sænker ikke antallet, når de opsiges igen", async () => {
          expect((await deliverResumed()).status).toBe(200);
          expect(cancels()).toEqual([`cancel:${seats}`]);
          expect((await row()).maxSeats).toBe(7);
        });

        it("heller ikke, når det er kundens ventende stop, der gøres færdigt", async () => {
          await db.insert(verifications).values({
            id: `seat-stop:${seats}`,
            identifier: `seat-stop:${base}`,
            value: `seats-only-resuming:${acc.orgId}`,
            expiresAt: new Date(Date.now() + 36_505 * 86_400_000),
          });
          await deliverResumed();
          expect(cancels()).toEqual([`cancel:${seats}`]);
          expect((await row()).maxSeats).toBe(7);
        });

        it("heller ikke, når beskeden først kommer, efter at de er opsagt", async () => {
          await cron();
          expect(cancels()).toEqual([`cancel:${seats}`]);
          await deliverResumed();
          expect((await row()).maxSeats).toBe(7);
        });

        it("svarer Alunta ikke efter opsigelsen, ændres antallet ikke, og beskeden leveres igen", async () => {
          const { get, cancel } = fake.api;
          fake.api.cancel = async (uuid: string) => {
            const answer = await cancel(uuid);
            fake.api.get = async () => {
              throw new Error("timeout");
            };
            return answer;
          };
          expect((await deliverResumed()).status).toBe(503);
          expect((await row()).maxSeats).toBe(7);
          Object.assign(fake.api, { get, cancel });
          expect((await deliverResumed()).status).toBe(200);
          expect((await row()).maxSeats).toBe(7);
        });
      });

      it("fejler opslaget af de erstattede pladser, hæves de ikke, og resten afstemmes", async () => {
        await bothRun();
        for (let i = 0; i < 3; i++) await seedMember(acc);
        await set({ maxSeats: 9, seatCount: 9 });
        fake.writes.length = 0;
        const { listAllForCustomer } = fake.api;
        let failed = false;
        fake.api.listAllForCustomer = async (ids, customer) => {
          if (!failed && ids.includes(acc.orgId)) {
            failed = true;
            throw new Error("timeout");
          }
          return listAllForCustomer(ids, customer);
        };
        await cron();
        expect(failed).toBe(true);
        expect(await cronErrors()).toContain("erstattede pladser");
        expect((await row()).maxSeats).not.toBe(9);
        expect(fake.writes.filter((w) => w.startsWith("quantity:"))).toEqual(
          [],
        );
      });

      it("deler to organisationer Alunta-kunde, løber begges pladser videre uden en daglig besked", async () => {
        const other = await seedAccount();
        await db
          .update(subscriptions)
          .set({
            planTier: "team",
            aluntaSubscriptionId: `base-${other.userId}`,
            aluntaCustomerId: `cust-${acc.userId}`,
            seatCount: 3,
            maxSeats: 3,
          })
          .where(eq(subscriptions.organizationId, other.orgId));
        fake.add(`base-${other.userId}`, {
          plan: BASE_PLAN,
          paidDays: 20,
          externalId: other.orgId,
          customer: `cust-${acc.userId}`,
        });
        await bothRun();
        fake.sub(seats).external_customer_id = other.orgId;
        await cron();
        expect(cancels()).toEqual([]);
        const all = admin.mock.calls.filter(
          ([t]) => t === "subscription_mismatch",
        );
        expect(JSON.stringify(all)).not.toContain(seats);
      });

      it("i en kæde af køb er det kun det nyeste, der løber videre", async () => {
        await bothRun();
        fake.add("nyest", {
          quantity: 2,
          paidDays: 30,
          externalId: acc.orgId,
          customer: `cust-${acc.userId}`,
          replaces: [bought()],
        });
        await cron();
        expect(cancels()).toEqual(
          [`cancel:${seats}`, `cancel:${bought()}`].sort(),
        );
        expect(fake.sub("nyest").status).toBe("active");
      });

      describe("flere i brug, end kunden har købt", () => {
        const org = () => ({ organizationId: acc.orgId });
        const people = () =>
          db.$count(members, eq(members.organizationId, acc.orgId));
        /** Hvad kunden betaler for pladser ved næste fornyelse. */
        const seatsPaid = () =>
          [seats, bought()]
            .map((uuid) => fake.sub(uuid))
            .filter((s) => s.status === "active")
            .reduce((sum, s) => sum + (s.quantity ?? 0), 0);
        const raises = () =>
          fake.writes.filter((w) => w.startsWith("quantity:"));
        /** Købet er på 2, de gamle er på 3, og `inUse` ekstra er i brug. */
        const over = async (inUse: number) => {
          await bothRun();
          fake.sub(seats).quantity = 3;
          for (let i = 2; i < inUse; i++) await seedMember(acc);
          await set({ maxSeats: 7, seatCount: 7 });
          fake.writes.length = 0;
        };

        it.each([3, 6])(
          "med %i i brug står antallet på de 2, også næste dag, og ingen mister adgangen",
          async (inUse) => {
            await over(inUse);
            const before = seatsPaid();
            const had = await people();
            for (let day = 0; day < 3; day++) {
              await cron();
              expect(fake.sub(bought()).quantity).toBe(2);
              expect(seatsPaid()).toBeLessThanOrEqual(before);
            }
            expect(raises()).toEqual([]);
            expect(cancels()).toEqual([`cancel:${seats}`]);
            expect(seatsPaid()).toBe(2);
            expect(await people()).toBe(had);
            expect((await row()).maxSeats).toBe(4);
            // Kunden ser det selv på siden, så vi får ikke besked hver dag.
            expect(JSON.stringify(messages())).not.toContain("Over-seat");
          },
        );

        it("fjernes et medlem, og er der stadig for mange, hæves intet", async () => {
          await over(4);
          await cron();
          expect(await sync()).toMatchObject({ ok: true, quantity: 2 });
          expect(raises()).toEqual([]);
        });

        it("kan de gamle ikke opsiges, hæves de heller ikke", async () => {
          await over(6);
          fake.failOnce("cancel", seats);
          await cron();
          expect(fake.sub(seats)).toMatchObject({
            status: "active",
            quantity: 3,
          });
          expect(raises()).toEqual([]);
        });

        it.each([2, 3])(
          "med %i i brug hæver en invitation ikke pladser, et løbende køb har erstattet",
          async (inUse) => {
            await over(inUse);
            expect(await nextSeatIsAutomatic(acc.orgId)).toBe(false);
            expect(await tryAutoExpandSeats(acc.orgId)).toMatchObject({
              expanded: false,
            });
            expect(raises()).toEqual([]);
            expect(
              await webCaller(acc).subscription.seatAddOns(),
            ).toMatchObject({
              boughtQuantity: 2,
            });
          },
        );

        it.each([
          ["købet er størst", 3, 2],
          ["de andre er størst", 2, 3],
          ["de er lige store", 2, 2],
        ])(
          "løber der også andre pladser, tæller de med, og %s: intet hæves af sig selv",
          async (_name, quantity, other) => {
            const paid = quantity + other;
            await over(2);
            await cron();
            const purchase = fake.sub(bought());
            purchase.quantity = quantity;
            const others = `andre-${acc.userId}`;
            fake.subs.set(others, {
              ...purchase,
              uuid: others,
              quantity: other,
              metadata: { replaces_subscription_uuids: [] },
            });
            for (let i = 2; i < paid; i++) await seedMember(acc);
            fake.writes.length = 0;
            await cron();
            expect(raises()).toEqual([]);
            expect((await row()).maxSeats).toBe(2 + paid);
            expect(
              await webCaller(acc).subscription.seatAddOns(),
            ).toMatchObject({ boughtQuantity: paid });
            // Alle er dækket, så en invitation lægger præcis én til.
            expect(await nextSeatIsAutomatic(acc.orgId)).toBe(true);
            expect(await tryAutoExpandSeats(acc.orgId)).toMatchObject({
              expanded: true,
              newMaxSeats: 3 + paid,
            });
            const largest = quantity >= other ? bought() : others;
            expect(raises()).toEqual([
              `quantity:${largest}:${Math.max(quantity, other) + 1}`,
            ]);
            await seedMember(acc);
            await seedMember(acc);
            fake.writes.length = 0;
            await cron();
            expect(raises()).toEqual([]);
            expect(await nextSeatIsAutomatic(acc.orgId)).toBe(false);
          },
        );

        it("vi får stadig besked, når en kunde uden købte pladser har for mange medlemmer", async () => {
          fake.subs.delete(seats);
          fake.subs.delete(bought());
          await seedMember(acc);
          await seedMember(acc);
          admin.mockClear();
          await cron();
          expect(JSON.stringify(messages())).toContain("Over-seat");
        });

        it("kan det ikke læses, hvad købet har erstattet, hæves det ikke", async () => {
          await over(3);
          await cron();
          fake.sub(bought()).metadata = {
            seats_replacement: true,
            replaces_subscription_uuids: "[",
          };
          await cron();
          expect(raises()).toEqual([]);
        });

        it("en invitation hæver heller ikke, før de manglende er købt", async () => {
          await over(3);
          await cron();
          expect(await tryAutoExpandSeats(acc.orgId)).toMatchObject({
            expanded: false,
          });
          expect(raises()).toEqual([]);
          expect(await nextSeatIsAutomatic(acc.orgId)).toBe(false);
          expect(
            await webCaller(acc).organization.checkSeatAvailability(),
          ).toMatchObject({ canInvite: false, canAutoExpand: false });
          expect(await webCaller(acc).subscription.seatAddOns()).toMatchObject({
            boughtQuantity: 2,
          });
        });

        it("er alle dækket, lægger en invitation præcis én plads til", async () => {
          await over(2);
          await cron();
          expect(await nextSeatIsAutomatic(acc.orgId)).toBe(true);
          expect(await tryAutoExpandSeats(acc.orgId)).toMatchObject({
            expanded: true,
            newQuantity: 3,
          });
          expect(raises()).toEqual([`quantity:${bought()}:3`]);
        });

        it("bliver pladserne tomme, falder antallet stadig", async () => {
          await over(2);
          await cron();
          fake.sub(bought()).quantity = 5;
          await cron();
          expect(raises()).toEqual([`quantity:${bought()}:2`]);
        });

        it("pladser, der ikke har erstattet noget, følger brugen som hidtil", async () => {
          await over(3);
          await cron();
          fake.sub(bought()).metadata = { replaces_subscription_uuids: [] };
          expect(await webCaller(acc).subscription.seatAddOns()).toMatchObject({
            boughtQuantity: null,
          });
          await cron();
          expect(raises()).toEqual([`quantity:${bought()}:3`]);
        });

        it("er alle løbende pladser erstattet, siges det ikke, at de fortsætter", async () => {
          await bothRun("opgradering");
          await expect(
            webCaller(acc).subscription.keepSeats(org()),
          ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        });
      });

      it("fejler opsigelsen, får admin besked, og næste kørsel gør det færdigt", async () => {
        await bothRun();
        fake.failOnce("cancel", seats);
        await cron();
        expect(alarms()).toHaveLength(1);
        expect(cancels()).toEqual([]);
        await cron();
        expect(cancels()).toEqual([`cancel:${seats}`]);
      });

      it.each<[string, () => void]>([
        [
          "købet nævner ikke, hvad det erstatter",
          () => {
            fake.sub(bought()).metadata = null;
          },
        ],
        [
          "købet nævner et andet abonnement",
          () => {
            fake.sub(bought()).metadata = {
              replaces_subscription_uuids: ["et-andet"],
            };
          },
        ],
        [
          "købet er ikke betalt",
          () => {
            fake.sub(bought()).status = "pending";
          },
        ],
        [
          "købet er selv opsagt",
          () => {
            Object.assign(fake.sub(bought()), {
              status: "under_cancellation",
              end_date: fake.inDays(30),
            });
          },
        ],
        [
          "købet nævner kun sig selv",
          () => {
            fake.sub(bought()).metadata = {
              replaces_subscription_uuids: [bought()],
            };
          },
        ],
      ])("%s: intet opsiges", async (_n, change) => {
        await bothRun();
        change();
        await cron();
        await deliverResumed();
        expect(cancels()).toEqual([]);
        // Der er heller ikke to, der afløser hinanden, at melde om.
        expect(JSON.stringify(alarms())).not.toContain("To abonnementer løber");
      });

      it.each<[string, () => void]>([
        [
          "købet er i en prøveperiode",
          () => {
            // Alunta kalder den aktiv; kun feltet viser prøveperioden.
            fake.sub(bought()).trial = {
              start_date: "2026-01-01",
              end_date: "2099-01-01",
              is_active: true,
            };
          },
        ],
        [
          "købet har en slutdato",
          () => {
            fake.sub(bought()).end_date = fake.inDays(3);
          },
        ],
        [
          "de nævner hinanden",
          () => {
            fake.sub(seats).metadata = {
              replaces_subscription_uuids: [bought()],
            };
          },
        ],
        [
          "købet hører til en anden på samme Alunta-kunde",
          () => {
            fake.sub(bought()).external_customer_id = "en-anden";
          },
        ],
        [
          "pladserne hører til en anden på samme Alunta-kunde",
          () => {
            fake.sub(seats).external_customer_id = "en-anden";
          },
        ],
      ])("%s: intet opsiges, og admin får besked", async (_n, change) => {
        await bothRun();
        change();
        await cron();
        expect(cancels()).toEqual([]);
        expect(JSON.stringify(alarms())).toContain(seats);
      });

      it("planen opsiges aldrig, heller ikke når et køb nævner den", async () => {
        await bothRun();
        fake.sub(bought()).metadata = { replaces_subscription_uuids: [base] };
        await cron();
        expect(cancels()).toEqual([]);
        expect(fake.sub(base).status).toBe("active");
      });
    });

    it("kan pladserne ikke stoppes igen, får admin besked", async () => {
      await webCaller(acc).subscription.stopSeats({
        organizationId: acc.orgId,
      });
      begin("opgradering");
      const { resume } = fake.api;
      fake.api.resume = async (uuid: string) => {
        fake.api.resume = resume;
        await pay();
        const answer = await resume(uuid);
        fake.failOnce("cancel", seats);
        return answer;
      };
      admin.mockClear();
      await expect(
        webCaller(acc).subscription.keepSeats({ organizationId: acc.orgId }),
      ).rejects.toThrow();
      expect(alarms()).toHaveLength(1);
    });

    it("opgraderingen peger på de opsagte pladser uden at tage dem fra kunden", async () => {
      await sync();
      vi.mocked(alunta.checkoutSessions.create).mockResolvedValue({
        data: { checkout_url: "https://alunta.test/c" },
      } as never);
      await webCaller(acc).subscription.createCheckoutSession({
        planTier: "business",
      });
      const metadata = vi.mocked(alunta.checkoutSessions.create).mock
        .lastCall?.[0].metadata;
      expect(metadata).toMatchObject({
        replaces_subscription_uuids: [base],
        ending_seat_uuids: [seats],
      });
    });

    it("opgraderingen peger også på pladser, der kun kan findes på Alunta-kunden", async () => {
      fake.sub(seats).external_customer_id = null;
      await sync();
      expect(fake.sub(seats).status).toBe("under_cancellation");
      vi.mocked(alunta.checkoutSessions.create).mockResolvedValue({
        data: { checkout_url: "https://alunta.test/c" },
      } as never);
      await webCaller(acc).subscription.createCheckoutSession({
        planTier: "business",
      });
      expect(
        vi.mocked(alunta.checkoutSessions.create).mock.lastCall?.[0].metadata,
      ).toMatchObject({ ending_seat_uuids: [seats] });
    });
  });

  describe("automatisk stop er slukket", () => {
    /** Alt, den seneste daglige kørsel skrev. */
    const metadata = async () => {
      const run = await db.query.cronJobLogs.findFirst({
        where: eq(cronJobLogs.jobName, "seat-reconciliation"),
        orderBy: desc(cronJobLogs.startedAt),
      });
      return run?.metadata as Record<string, unknown>;
    };
    const cancels = () => fake.writes.filter((w) => w.startsWith("cancel:"));

    it.each([undefined, "", "1", "TRUE", "yes", " true", "false"])(
      "værdien %j: intet opsiges, pladsen fornyes som før, og kørslen skriver kun et antal",
      async (value) => {
        vi.stubEnv("AUTOMATIC_SEAT_STOPS", value);
        await cron();
        await sync();
        expect(fake.writes).toEqual([]);
        expect(await trace()).toBeUndefined();
        expect((await row()).maxSeats).toBe(3);
        const written = await metadata();
        expect(written.emptySeatsHeld).toBeGreaterThanOrEqual(1);
        expect(typeof written.emptySeatsHeld).toBe("number");
        expect(JSON.stringify(written)).not.toContain(acc.orgId);
        expect(JSON.stringify(written)).not.toContain(seats);
        fake.advance(30);
        expect(seatCharges().length).toBeGreaterThan(0);
      },
    );

    it("tændt findes tomme pladser ikke i antallet, for de er stoppet", async () => {
      vi.stubEnv("AUTOMATIC_SEAT_STOPS", "true");
      await cron();
      expect(cancels()).toEqual([`cancel:${seats}`]);
      expect((await metadata()).emptySeatsHeld).toBe(0);
    });

    describe("med indstillingen slukket", () => {
      beforeEach(() => vi.stubEnv("AUTOMATIC_SEAT_STOPS", ""));

      it("er flere pladser tomme, sættes antallet ned til 1 som hidtil", async () => {
        fake.sub(seats).quantity = 3;
        await set({ maxSeats: 5, seatCount: 5 });
        expect(await sync()).toMatchObject({ ok: true, maxSeats: 3 });
        expect(fake.writes).toEqual([`quantity:${seats}:1`]);
      });

      it("en ny kollega får den tomme plads uden et køb", async () => {
        await cron();
        expect(await nextSeatIsAutomatic(acc.orgId)).toBe(true);
        expect(await tryAutoExpandSeats(acc.orgId)).toMatchObject({
          expanded: true,
          newMaxSeats: 3,
        });
        expect(cancels()).toEqual([]);
      });

      it("siden siger ikke, at vi har stoppet pladsen, og salget er åbent", async () => {
        const create = vi.mocked(alunta.checkoutSessions.create);
        create.mockResolvedValue({
          data: { checkout_url: "https://betaling.example.test" },
        } as never);
        await cron();
        const api = webCaller(acc).subscription;
        expect(await api.seatAddOns()).toMatchObject({
          renewing: 1,
          stoppedEmpty: false,
        });
        await api.purchaseExtraSeats({ totalExtraSeats: 2 });
        expect(create.mock.lastCall?.[0].metadata).toMatchObject({
          replaces_subscription_uuids: [seats],
        });
      });

      it("kunden kan selv stoppe pladsen og fortryde", async () => {
        const api = webCaller(acc).subscription;
        const org = { organizationId: acc.orgId };
        await api.stopSeats(org);
        expect(fake.sub(seats).status).toBe("under_cancellation");
        await api.keepSeats(org);
        expect(fake.sub(seats).status).toBe("active");
        await cron();
        expect(cancels()).toEqual([`cancel:${seats}`]);
      });

      it("løber afløste pladser ved siden af købet, opsiges intet, og vi får besked", async () => {
        const purchase = `koeb-${acc.userId}`;
        fake.add(purchase, {
          plan: SEATS_PLAN,
          quantity: 2,
          paidDays: 20,
          externalId: acc.orgId,
          customer: `cust-${acc.userId}`,
          replaces: [seats],
        });
        await seedMember(acc);
        await seedMember(acc);
        // 2 inkluderede, og kunden betaler for både 1 og 2 ekstra
        for (let day = 0; day < 2; day++) {
          await cron();
          expect((await row()).maxSeats).toBe(5);
        }
        expect(cancels()).toEqual([]);
        expect(JSON.stringify(alarms())).toContain(
          "Automatisk stop er slukket",
        );
        // Ingen besked om det ene eller det andet må tage betalte pladser
        for (const event of ["updated", "renewed", "resumed"]) {
          for (const uuid of [seats, purchase]) {
            expect((await deliver(event, fake.sub(uuid))).status).toBe(200);
            expect((await row()).maxSeats).toBe(5);
          }
        }
        expect(cancels()).toEqual([]);
      });

      it("kører afstemningen mellem betalingen og beskeden om købet, afløser beskeden stadig de gamle, også når den kommer to gange", async () => {
        const purchase = `koeb-${acc.userId}`;
        fake.add(purchase, {
          plan: SEATS_PLAN,
          quantity: 2,
          paidDays: 20,
          externalId: acc.orgId,
          customer: `cust-${acc.userId}`,
          replaces: [seats],
        });
        await seedMember(acc);
        await seedMember(acc);
        await cron();
        expect(cancels()).toEqual([]);
        for (let i = 0; i < 2; i++) {
          const sub = fake.sub(purchase);
          expect((await deliver("started", sub)).status).toBe(200);
          expect(cancels()).toEqual([`cancel:${seats}`]);
          expect((await row()).maxSeats).toBe(4);
        }
      });

      it("svarer Alunta langsomt, sælges pladserne stadig", async () => {
        const create = vi.mocked(alunta.checkoutSessions.create);
        create.mockClear();
        create.mockResolvedValue({
          data: { checkout_url: "https://betaling.example.test" },
        } as never);
        const { listAllForCustomer } = fake.api;
        fake.api.listAllForCustomer = async (ids, customer) => {
          await new Promise((done) => setTimeout(done, 500));
          return listAllForCustomer(ids, customer);
        };
        await webCaller(acc).subscription.purchaseExtraSeats({
          totalExtraSeats: 2,
        });
        expect(create).toHaveBeenCalledTimes(1);
      });

      it("er flere i brug, end der er købt, kan de manglende købes, og bagefter kan der inviteres", async () => {
        const customer = `cust-${acc.userId}`;
        const purchase = `koeb-${acc.userId}`;
        const next = `nyt-${acc.userId}`;
        const buy = (uuid: string, quantity: number, replaces: string[]) =>
          fake.add(uuid, {
            plan: SEATS_PLAN,
            quantity,
            paidDays: 20,
            externalId: acc.orgId,
            customer,
            replaces,
          });
        // 2 købte pladser, der har afløst de første, og 3 i brug
        Object.assign(fake.sub(seats), {
          status: "cancelled",
          end_date: fake.inDays(-1),
        });
        buy(purchase, 2, [seats]);
        for (let i = 0; i < 3; i++) await seedMember(acc);
        await set({ maxSeats: 4, seatCount: 4 });
        const api = webCaller(acc);

        await cron();
        expect(await tryAutoExpandSeats(acc.orgId)).toMatchObject({
          expanded: false,
        });
        expect(await api.organization.checkSeatAvailability()).toMatchObject({
          canInvite: false,
        });
        expect(fake.writes).toEqual([]);
        expect((await row()).maxSeats).toBe(4);

        const create = vi.mocked(alunta.checkoutSessions.create);
        create.mockResolvedValue({
          data: { checkout_url: "https://betaling.example.test" },
        } as never);
        expect(
          await api.subscription.purchaseExtraSeats({ totalExtraSeats: 3 }),
        ).toEqual({ url: "https://betaling.example.test" });
        expect(create.mock.lastCall?.[0]).toMatchObject({
          quantity: 3,
          metadata: { replaces_subscription_uuids: [purchase] },
        });

        // Købet er betalt, og Alunta fortæller det
        buy(next, 3, [purchase]);
        const body = JSON.stringify({
          event: "subscription.started",
          test_mode: false,
          timestamp: new Date().toISOString(),
          data: {
            external_customer_id: acc.orgId,
            customer: { uuid: customer },
            subscription: fake.sub(next),
          },
        });
        const answer = await webhook(
          new Request("http://test/webhook", {
            method: "POST",
            body,
            headers: {
              Signature: createHmac("sha256", "attrap")
                .update(body)
                .digest("hex"),
            },
          }),
        );
        expect(answer.status).toBe(200);
        // Købet afløser selv de gamle, også når kontakten er slukket
        expect(cancels()).toEqual([`cancel:${purchase}`]);
        expect((await row()).maxSeats).toBe(5);

        expect(await api.organization.checkSeatAvailability()).toMatchObject({
          canInvite: true,
        });
        expect(await tryAutoExpandSeats(acc.orgId)).toMatchObject({
          expanded: true,
          newQuantity: 4,
          newMaxSeats: 6,
        });
      });

      it("tændes den, stoppes pladsen ved næste kørsel. Slukkes den igen, kan pladsen stadig genoptages", async () => {
        await cron();
        expect(cancels()).toEqual([]);
        vi.stubEnv("AUTOMATIC_SEAT_STOPS", "true");
        await cron();
        expect(cancels()).toEqual([`cancel:${seats}`]);
        vi.stubEnv("AUTOMATIC_SEAT_STOPS", "");
        await invite();
        await resumeSeatsInUse(acc.orgId);
        expect(fake.sub(seats).status).toBe("active");
      });
    });
  });

  it("en opsagt plan røres ikke, og dens pladser genoptages ikke", async () => {
    await sync();
    await set({ cancelAtPeriodEnd: true });
    await seedMember(acc);
    await cron();
    await resumeSeatsInUse(acc.orgId);
    expect(fake.writes).toEqual([`cancel:${seats}`]);
  });

  it.each([
    [
      "Stripe",
      { aluntaSubscriptionId: null, stripeSubscriptionId: "sub_test" },
    ],
    ["købt i appen", { storeProvider: "apple", storeStatus: "active" }],
  ])("%s: Alunta spørges slet ikke", async (_n, values) => {
    await set(values as never);
    holder.api = new Proxy({}, { get: () => () => expect.unreachable() });
    expect(await sync()).toMatchObject({ ok: false });
    await resumeSeatsInUse(acc.orgId);
    expect((await row()).maxSeats).toBe(3);
    expect(
      await db.$count(members, eq(members.organizationId, acc.orgId)),
    ).toBe(2);
  });
});
