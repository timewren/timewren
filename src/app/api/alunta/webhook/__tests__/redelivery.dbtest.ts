/**
 * Alunta leverer et event igen, når svaret ikke er 2xx (#1737). Databasen
 * afbrydes her ved hvert eneste kald under behandlingen, og næste levering skal
 * gøre arbejdet færdigt uden at gøre noget to gange.
 *
 * Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md).
 */
import { createHmac } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/admin", () => ({
  notifyAdmin: vi.fn(async () => true),
}));
vi.mock("@/lib/email/billing", async (original) => ({
  ...(await original<typeof import("@/lib/email/billing")>()),
  sendPaymentFailedEmail: vi.fn(async () => {}),
  sendTrialEndingEmail: vi.fn(async () => {}),
}));
vi.mock("@/lib/utils/sentry", async (original) => ({
  ...(await original<typeof import("@/lib/utils/sentry")>()),
  captureRouteError: vi.fn(),
}));

import { AluntaApiError, alunta } from "@/lib/alunta";
import {
  BASE_PLAN,
  FakeAlunta,
  SEATS_PLAN,
} from "@/lib/billing/__tests__/fake-alunta";
import { CLAIM_STALE_MS } from "@/lib/billing/webhook-claim";
import { db } from "@/lib/db";
import { subscriptions, webhookEvents } from "@/lib/db/schema";
import {
  sendPaymentFailedEmail,
  sendTrialEndingEmail,
} from "@/lib/email/billing";
import { notifyAdmin } from "@/lib/notifications/admin";
import { seedAccount } from "@/lib/trpc/routers/ext/__tests__/fixture";
import { captureRouteError } from "@/lib/utils/sentry";
import {
  FAULT_MODES,
  type FaultMode,
  installDatabaseFaults,
  withFault,
} from "@/test/database-faults";
import { POST } from "../route";

const enabled = process.env.TT_DB_TESTS === "1";
const DAY = 86_400_000;
const MINUTE = 60_000;
const SOLO_PLAN = "plan-solo";
const BUSINESS_PLAN = "plan-business-monthly";

type Row = Partial<typeof subscriptions.$inferInsert>;

describe.skipIf(!enabled)("ny levering efter en databasefejl", () => {
  installDatabaseFaults();

  let fake: FakeAlunta;
  let discounts: Record<string, unknown>[];
  let orgId: string;
  let customer: string;
  let plan: string;
  let other: string;
  let seat: string;

  async function world() {
    fake = new FakeAlunta();
    discounts = [];
    ({ orgId } = await seedAccount());
    customer = `cust-${orgId}`;
    plan = `plan-${orgId}`;
    other = `other-${orgId}`;
    seat = `seat-${orgId}`;
    vi.mocked(captureRouteError).mockClear();
    vi.mocked(notifyAdmin).mockClear();
    vi.mocked(sendPaymentFailedEmail).mockClear();
    vi.mocked(sendTrialEndingEmail).mockClear();
  }

  beforeEach(async () => {
    for (const [name, value] of Object.entries({
      ALUNTA_API_KEY: "attrap",
      ALUNTA_WEBHOOK_SECRET: "attrap",
      ALUNTA_PLAN_TEAM_MONTHLY: BASE_PLAN,
      ALUNTA_PLAN_TEAM_SEATS: SEATS_PLAN,
      ALUNTA_PLAN_BUSINESS_MONTHLY: BUSINESS_PLAN,
    })) {
      vi.stubEnv(name, value);
    }
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation(() => {});
    }
    // Ruten venter 100 og 400 ms, før den gemmer igen.
    const realTimeout = setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      run: () => void,
      ms?: number,
      ...args: []
    ) =>
      realTimeout(run, ms === 100 || ms === 400 ? 0 : ms, ...args)) as never);
    const subs = alunta.subscriptions;
    vi.spyOn(subs, "get").mockImplementation((uuid) => fake.api.get(uuid));
    vi.spyOn(subs, "cancel").mockImplementation((uuid) =>
      fake.api.cancel(uuid),
    );
    vi.spyOn(subs, "listAllForCustomer").mockImplementation((ids, uuid) =>
      fake.api.listAllForCustomer(ids, uuid),
    );
    vi.spyOn(subs, "listAllByExternalCustomerId").mockImplementation((id) =>
      fake.api.listAllForCustomer([id]),
    );
    vi.spyOn(subs, "addDiscount").mockImplementation(async (_uuid, input) => {
      discounts.push({ ...input });
      return { data: {} } as never;
    });
    vi.spyOn(subs, "listDiscounts").mockImplementation(
      async () => ({ data: discounts }) as never,
    );
    vi.spyOn(alunta.invoices, "list").mockImplementation(
      (query) => fake.api.listInvoices(query ?? {}) as never,
    );
    await world();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const setRow = (values: Row) =>
    db
      .update(subscriptions)
      .set(values)
      .where(eq(subscriptions.organizationId, orgId));
  const row = async () => {
    const found = await db.query.subscriptions.findFirst({
      where: eq(subscriptions.organizationId, orgId),
    });
    if (!found) throw new Error("rækken mangler");
    return found;
  };
  const addSub = (uuid: string, opts: Parameters<FakeAlunta["add"]>[1] = {}) =>
    fake.add(uuid, {
      plan: BASE_PLAN,
      externalId: orgId,
      customer,
      paidDays: 20,
      ...opts,
    });
  const inArrears = { status: "past_due", pastDueSince: new Date(0) };
  /** Aluntas status på abonnementet er `active` i begge tilfælde. */
  const owes = (uuid: string) =>
    fake.invoices.set(uuid, { status: "overdue", outstanding: 9900 });
  const hasPaid = (uuid: string) =>
    fake.invoices.set(uuid, { paid_at: new Date().toISOString() });
  const percents = () => discounts.map((d) => d.discount_value);
  const onTeam = (values: Row = {}) =>
    setRow({
      status: "active",
      isTrial: false,
      planTier: "team",
      seatCount: 2,
      maxSeats: 2,
      aluntaSubscriptionId: plan,
      aluntaCustomerId: customer,
      aluntaPlanId: BASE_PLAN,
      ...values,
    });

  const addSeats = (uuid: string, quantity: number, replaces: string[] = []) =>
    addSub(uuid, { plan: SEATS_PLAN, quantity, replaces });
  const hasSeats = (count: number) => ({ seatCount: count, maxSeats: count });
  /** En opgradering til Virksomhed. Checkouten tager pladserne fra vores række. */
  const addBusiness = (replaces: string[], seatCount: number) => {
    const sub = addSub(other, { plan: BUSINESS_PLAN, replaces });
    Object.assign(sub.metadata as object, {
      upgrade_from: "team",
      seat_count: seatCount,
    });
  };
  const hasEndedAtAlunta = (uuid: string) =>
    Object.assign(fake.sub(uuid), {
      status: "cancelled",
      end_date: fake.inDays(-1),
    });

  /** Et event med abonnementet, som det er hos Alunta, da det bliver sendt. */
  function send(event: string, uuid: string, ageMs = 0) {
    const timestamp = new Date(Date.now() - ageMs).toISOString();
    const invoice = event.startsWith("invoice.");
    const body = JSON.stringify({
      event,
      test_mode: false,
      timestamp,
      data: invoice
        ? {
            customer: { uuid: customer },
            invoice: {
              uuid: "inv-1",
              status: "paid",
              amount_due: 9900,
              subscription_uuid: uuid,
            },
          }
        : {
            external_customer_id: orgId,
            customer: { uuid: customer },
            subscription: fake.sub(uuid),
          },
    });
    const eventId = `${event}-${timestamp}-${invoice ? customer : uuid}`;
    const ids = [eventId, `alunta-purchase-${uuid}`];
    const load = (id: string) =>
      db.query.webhookEvents.findFirst({
        where: eq(webhookEvents.eventId, id),
      });
    const deliver = async () =>
      (
        await POST(
          new Request("http://localhost/api/alunta/webhook", {
            method: "POST",
            body,
            headers: {
              Signature: createHmac("sha256", "attrap")
                .update(body)
                .digest("hex"),
            },
          }),
        )
      ).status;
    /** Tiden går, til et afbrudt forsøg regnes som dødt. */
    const claimsExpire = () =>
      db
        .update(webhookEvents)
        .set({ processedAt: new Date(Date.now() - CLAIM_STALE_MS - 1000) })
        .where(
          and(
            inArray(webhookEvents.eventId, ids),
            eq(webhookEvents.status, "processing"),
          ),
        );
    return {
      deliver,
      claimsExpire,
      event: () => load(eventId),
      purchase: () => load(ids[1]),
      failing: (mode: FaultMode, at: number, code?: string) =>
        withFault(mode, at, deliver, code),
      /** Som Aluntas egne forsøg: igen, til svaret er 2xx. */
      untilAccepted: async () => {
        for (let attempt = 0; attempt < 4; attempt++) {
          await claimsExpire();
          const status = await deliver();
          if (status === 200) return;
          expect(status).toBeGreaterThanOrEqual(500);
        }
        throw new Error("aldrig accepteret");
      },
    };
  }

  const adminMessages = () =>
    vi.mocked(notifyAdmin).mock.calls.map(([type]) => type);

  interface Scenario {
    event: string;
    /** Kontoen før eventet; returnerer abonnementet, det handler om. */
    prepare: () => Promise<string>;
    expected: () => Row;
    /** Abonnementer hos Alunta, der skal være opsagt til sidst. */
    stopped?: () => string[];
    admin?: string;
    mails?: number;
    discount?: number;
  }

  const SCENARIOS: Record<string, Scenario> = {
    "køb med rabat": {
      event: "checkout.completed",
      prepare: async () => {
        await setRow({
          status: "trialing",
          isTrial: true,
          trialEndsAt: new Date(Date.now() - DAY),
          discountPercent: 20,
        });
        addSub(plan);
        return plan;
      },
      expected: () => ({
        status: "active",
        planTier: "team",
        aluntaSubscriptionId: plan,
      }),
      admin: "subscription_started",
      discount: 20,
    },
    opgradering: {
      event: "checkout.completed",
      prepare: async () => {
        addSub(other, { plan: SOLO_PLAN });
        await onTeam({
          planTier: "solo",
          seatCount: 1,
          maxSeats: 1,
          aluntaSubscriptionId: other,
          aluntaPlanId: SOLO_PLAN,
        });
        const sub = addSub(plan, { replaces: [other] });
        Object.assign(sub.metadata as object, { upgrade_from: "solo" });
        return plan;
      },
      expected: () => ({
        status: "active",
        planTier: "team",
        aluntaSubscriptionId: plan,
      }),
      stopped: () => [other],
      admin: "subscription_started",
    },
    "fejlet betaling": {
      event: "subscription.payment_failed",
      prepare: async () => {
        addSub(plan);
        owes(plan);
        await onTeam();
        return plan;
      },
      expected: () => ({ status: "past_due" }),
      admin: "payment_failed",
      mails: 1,
    },
    "betalt faktura": {
      event: "invoice.paid",
      prepare: async () => {
        addSub(plan);
        hasPaid(plan);
        await onTeam(inArrears);
        return plan;
      },
      expected: () => ({ status: "active", pastDueSince: null }),
    },
    opsigelse: {
      event: "subscription.cancelled",
      prepare: async () => {
        addSub(plan);
        await onTeam();
        await fake.api.cancel(plan);
        return plan;
      },
      expected: () => ({ status: "active", cancelAtPeriodEnd: true }),
      stopped: () => [plan],
      admin: "subscription_cancelled",
    },
    opdatering: {
      event: "subscription.updated",
      prepare: async () => {
        addSub(plan);
        await onTeam({ planTier: "solo", seatCount: 1, maxSeats: 1 });
        return plan;
      },
      expected: () => ({ status: "active", planTier: "team" }),
    },
    pladskøb: {
      event: "checkout.completed",
      prepare: async () => {
        addSub(plan);
        addSeats(other, 3);
        addSeats(seat, 8, [other]);
        await onTeam(hasSeats(5));
        return seat;
      },
      expected: () => ({ aluntaSubscriptionId: plan, ...hasSeats(10) }),
      stopped: () => [other],
    },
    "opgradering til Virksomhed": {
      event: "checkout.completed",
      prepare: async () => {
        addSub(plan);
        addSeats(seat, 8);
        addBusiness([plan, seat], 10);
        await onTeam(hasSeats(10));
        return other;
      },
      expected: () => ({
        planTier: "business",
        aluntaSubscriptionId: other,
        ...hasSeats(10),
      }),
      stopped: () => [plan, seat],
      admin: "subscription_started",
    },
    "planen slutter": {
      event: "subscription.ended",
      prepare: async () => {
        addSub(plan);
        hasEndedAtAlunta(plan);
        await onTeam({ cancelAtPeriodEnd: true, canceledAt: new Date() });
        return plan;
      },
      expected: () => ({ status: "canceled" }),
    },
    "ekstra pladser slutter": {
      event: "subscription.ended",
      prepare: async () => {
        addSub(plan);
        addSeats(seat, 8);
        hasEndedAtAlunta(seat);
        await onTeam(hasSeats(10));
        return seat;
      },
      expected: () => ({ status: "active", ...hasSeats(2) }),
    },
    "planen genoptages": {
      event: "subscription.resumed",
      prepare: async () => {
        addSub(plan);
        await onTeam({ cancelAtPeriodEnd: true, canceledAt: new Date() });
        return plan;
      },
      expected: () => ({
        status: "active",
        cancelAtPeriodEnd: false,
        canceledAt: null,
      }),
    },
    "ekstra pladser genoptages": {
      event: "subscription.resumed",
      prepare: async () => {
        addSub(plan);
        addSeats(seat, 8);
        await onTeam();
        return seat;
      },
      expected: () => ({ aluntaSubscriptionId: plan, ...hasSeats(10) }),
    },
  };

  describe.each(Object.entries(SCENARIOS))("%s", (_name, scenario) => {
    const sent = async () => send(scenario.event, await scenario.prepare());
    const finished = async (one: ReturnType<typeof send>, message: string) => {
      expect(await row(), message).toMatchObject(scenario.expected());
      expect((await one.event())?.status, message).toBe("success");
      const stopped = [...fake.subs.values()]
        .filter((s) => s.status === "under_cancellation")
        .map((s) => s.uuid);
      expect(stopped, message).toEqual(scenario.stopped?.() ?? []);
    };

    it("uden fejl, og samme besked to gange", async () => {
      const one = await sent();
      for (const message of ["første", "gentaget"]) {
        expect(await one.deliver(), message).toBe(200);
        await finished(one, message);
        expect(percents()).toEqual(scenario.discount ? [20] : []);
        expect(adminMessages()).toEqual(scenario.admin ? [scenario.admin] : []);
        expect(sendPaymentFailedEmail).toHaveBeenCalledTimes(
          scenario.mails ?? 0,
        );
      }
    });

    it.each(FAULT_MODES)(
      "%s ved hvert kald til databasen",
      async (mode) => {
        let at = 0;
        for (; ; at++) {
          const message = `${mode}, kald nr. ${at}`;
          await world();
          const one = await sent();
          const { status, hit } = await one.failing(mode, at);
          if (!hit) {
            expect(status, message).toBe(200);
            break;
          }
          if (mode !== "blip") {
            // Udfaldet kan ikke gemmes, så intet må være kvitteret eller sendt.
            expect(status, message).toBeGreaterThanOrEqual(500);
            expect(adminMessages(), message).toEqual([]);
            expect(sendPaymentFailedEmail, message).not.toHaveBeenCalled();
          }
          if (status !== 200) await one.untilAccepted();
          await finished(one, message);

          // Beskeder sendes aldrig to gange. Går svaret på den sidste skrivning
          // tabt, eller er et køb allerede afgjort, kan en udeblive.
          const surelySent =
            mode === "blip" ||
            (mode === "outage" && scenario.admin !== "subscription_started");
          const messages = adminMessages();
          expect(messages.length, message).toBeLessThanOrEqual(1);
          if (surelySent && scenario.admin) {
            expect(messages, message).toEqual([scenario.admin]);
          }
          const { calls } = vi.mocked(sendPaymentFailedEmail).mock;
          expect(calls.length, message).toBeLessThanOrEqual(
            scenario.mails ?? 0,
          );
          if (surelySent) {
            expect(calls.length, message).toBe(scenario.mails ?? 0);
          }

          // Er det uvist, om rabatten blev sat, afgør et menneske det.
          const unsure = (await one.purchase())?.status === "needs_review";
          if (mode !== "lost answer") expect(unsure, message).toBe(false);
          expect(percents(), message).toEqual(
            scenario.discount && !unsure ? [20] : [],
          );
        }
        expect(at).toBeGreaterThan(4);
      },
      300_000,
    );
  });

  it("en varig fejl kvitteres og står i admin", async () => {
    addSub(plan);
    await onTeam(inArrears);
    const one = send("invoice.paid", plan);
    // Kald 0 og 1 er opslaget og kravet; 2 er det første i behandlingen.
    expect((await one.failing("blip", 2, "22P02")).status).toBe(200);
    expect((await one.event())?.status).toBe("error");
    expect((await row()).status).toBe("past_due");
  });

  it("den samme fejl som midlertidig svares med 503 og prøves igen", async () => {
    addSub(plan);
    hasPaid(plan);
    await onTeam(inArrears);
    const one = send("invoice.paid", plan);
    expect((await one.failing("blip", 2, "57P01")).status).toBe(503);
    expect((await one.event())?.status).toBe("error");
    expect(await one.deliver()).toBe(200);
    expect((await row()).status).toBe("active");
  });

  it("to samtidige leveringer: den anden får 503, og alt sker én gang", async () => {
    await SCENARIOS["køb med rabat"].prepare();
    const one = send("checkout.completed", plan);
    let second: number | undefined;
    vi.mocked(alunta.subscriptions.addDiscount).mockImplementation(
      async (_uuid, input) => {
        second = await one.deliver();
        discounts.push({ ...input });
        return { data: {} } as never;
      },
    );
    expect(await one.deliver()).toBe(200);
    expect(second).toBe(503);
    expect(await one.deliver()).toBe(200);
    expect(percents()).toEqual([20]);
    expect(adminMessages()).toEqual(["subscription_started"]);
  });

  it("to events om samme køb: et afbrudt forsøg giver ikke rabatten igen", async () => {
    await SCENARIOS["køb med rabat"].prepare();
    const first = send("checkout.completed", plan);
    expect((await first.failing("outage", 3)).status).toBe(503);
    expect(await send("subscription.started", plan).deliver()).toBe(200);
    await first.untilAccepted();
    expect(percents()).toEqual([20]);
    expect(adminMessages()).toEqual(["subscription_started"]);
  });

  describe("rabatten, når Alunta fejler", () => {
    const buy = async () => {
      await SCENARIOS["køb med rabat"].prepare();
      return send("checkout.completed", plan);
    };
    const add = () => vi.mocked(alunta.subscriptions.addDiscount);

    it("blev den sat, sættes den ikke igen", async () => {
      const one = await buy();
      add().mockImplementationOnce(async (_uuid, input) => {
        discounts.push({ ...input });
        throw new TypeError("fetch failed");
      });
      expect(await one.deliver()).toBe(503);
      expect(await one.deliver()).toBe(200);
      expect(percents()).toEqual([20]);
      expect((await one.purchase())?.status).toBe("success");
      expect(adminMessages()).toEqual(["subscription_started"]);
    });

    it("er det uvist, afgør et menneske det", async () => {
      const one = await buy();
      add().mockRejectedValueOnce(new AluntaApiError(500, "Alunta API 500"));
      expect(await one.deliver()).toBe(503);
      expect(await one.deliver()).toBe(200);
      expect(add()).toHaveBeenCalledTimes(1);
      expect((await one.purchase())?.status).toBe("needs_review");
      expect((await row()).aluntaSubscriptionId).toBe(plan);
    });

    it("var der for mange kald, sættes rabatten næste gang", async () => {
      const one = await buy();
      add().mockRejectedValueOnce(new AluntaApiError(429, "Alunta API 429"));
      expect(await one.deliver()).toBe(503);
      expect(await one.deliver()).toBe(200);
      expect(percents()).toEqual([20]);
      expect((await one.purchase())?.status).toBe("success");
      expect(adminMessages()).toEqual(["subscription_started"]);
    });

    it.each([
      ["et andet navn", { discount_name: "Aftale" }],
      ["en anden sats", { discount_value: 10 }],
      ["en anden type", { discount_type: "fixed" }],
    ])("venter kun en rabat med %s, er den ikke vores", async (_n, other) => {
      const one = await buy();
      expect((await one.failing("blip", 2)).status).toBe(503);
      discounts.push({
        discount_name: "Rabat 20%",
        discount_type: "percent",
        discount_value: 20,
        ...other,
      });
      expect(await one.deliver()).toBe(200);
      expect(add()).not.toHaveBeenCalled();
      expect((await one.purchase())?.status).toBe("needs_review");
      expect(captureRouteError).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("rabat") }),
        expect.anything(),
      );
    });

    it("kan listen ikke hentes, sættes rabatten næste gang", async () => {
      const one = await buy();
      expect((await one.failing("blip", 2)).status).toBe(503);
      vi.mocked(alunta.subscriptions.listDiscounts).mockRejectedValueOnce(
        new AluntaApiError(500, "Alunta API 500"),
      );
      expect(await one.deliver()).toBe(503);
      expect(await one.deliver()).toBe(200);
      expect(percents()).toEqual([20]);
    });

    it("svarer listen ikke efter et uvist forsøg, afgøres det næste gang", async () => {
      const one = await buy();
      add().mockRejectedValueOnce(new AluntaApiError(500, "Alunta API 500"));
      expect(await one.deliver()).toBe(503);
      vi.mocked(alunta.subscriptions.listDiscounts).mockRejectedValueOnce(
        new AluntaApiError(500, "Alunta API 500"),
      );
      expect(await one.deliver()).toBe(503);
      expect(await one.deliver()).toBe(200);
      expect((await one.purchase())?.status).toBe("needs_review");
    });

    it.each(["fejlet", "forældet"])(
      "to events tager samme køb op, der er %s: én besked",
      async (state) => {
        const one = await buy();
        add().mockRejectedValueOnce(new AluntaApiError(500, "Alunta API 500"));
        expect(await one.deliver()).toBe(503);
        if (state === "forældet") {
          await db
            .update(webhookEvents)
            .set({
              status: "processing",
              processedAt: new Date(Date.now() - CLAIM_STALE_MS - 1000),
            })
            .where(eq(webhookEvents.eventId, `alunta-purchase-${plan}`));
        }
        const two = send("subscription.started", plan, 2 * MINUTE);
        let second: number | undefined;
        vi.mocked(alunta.subscriptions.listDiscounts).mockImplementationOnce(
          async () => {
            second = await two.deliver();
            return { data: discounts } as never;
          },
        );
        expect(await one.deliver()).toBe(200);
        expect(second).toBe(503);
        expect(await two.deliver()).toBe(200);
        expect(adminMessages()).toEqual(["subscription_started"]);
      },
    );

    it("er købet afgjort, spørges Alunta ikke om rabatten igen", async () => {
      const one = await buy();
      expect(await one.deliver()).toBe(200);
      // Købet er gemt, men beskedens eget udfald gik tabt.
      const event = await one.event();
      await db
        .update(webhookEvents)
        .set({ status: "error" })
        .where(eq(webhookEvents.eventId, event?.eventId ?? ""));
      expect(await one.deliver()).toBe(200);
      expect(alunta.subscriptions.listDiscounts).not.toHaveBeenCalled();
      expect(percents()).toEqual([20]);
      expect(adminMessages()).toEqual(["subscription_started"]);
    });

    it("afviste Alunta den, leveres beskeden ikke igen", async () => {
      const one = await buy();
      add().mockRejectedValueOnce(new AluntaApiError(422, "Alunta API 422"));
      expect(await one.deliver()).toBe(200);
      expect((await one.purchase())?.status).toBe("needs_review");
    });
  });

  describe("noget nyere er sket, før beskeden kommer igen", () => {
    /** Databasen er nede, så eventet ikke engang bliver gemt. */
    const lost = async (event: string, ageMs = 2 * MINUTE) => {
      const one = send(event, plan, ageMs);
      expect((await one.failing("outage", 0)).status).toBe(500);
      return one;
    };

    it("en gammel opdatering åbner ikke et slut abonnement", async () => {
      addSub(plan);
      await onTeam();
      const old = await lost("subscription.updated");
      Object.assign(fake.sub(plan), {
        status: "cancelled",
        end_date: fake.inDays(-1),
      });
      expect(await send("subscription.ended", plan).deliver()).toBe(200);
      expect(await old.deliver()).toBe(200);
      expect((await row()).status).toBe("canceled");
    });

    it("en gammel opsigelse lukker ikke et genoptaget abonnement", async () => {
      addSub(plan);
      await onTeam();
      await fake.api.cancel(plan);
      const old = await lost("subscription.cancelled");
      await fake.api.resume(plan);
      expect(await old.deliver()).toBe(200);
      expect(await row()).toMatchObject({
        status: "active",
        cancelAtPeriodEnd: false,
      });
      expect(adminMessages()).toEqual([]);
    });

    it("et gammelt køb tager ikke kontoen fra et nyere", async () => {
      addSub(plan);
      await onTeam({ status: "canceled", aluntaSubscriptionId: null });
      const old = await lost("checkout.completed");
      addSub(other, { replaces: [] });
      expect(await send("checkout.completed", other).deliver()).toBe(200);
      expect(await old.deliver()).toBe(200);
      expect((await row()).aluntaSubscriptionId).toBe(other);
      expect((await old.event())?.status).toBe("needs_review");
      expect(adminMessages()).toContain("subscription_duplicate");
      expect(fake.sub(other).status).toBe("active");
    });

    it("er abonnementet slettet hos Alunta, ændres intet, og fejlen er varig", async () => {
      addSub(plan);
      await onTeam({ status: "past_due", pastDueSince: new Date() });
      const old = await lost("subscription.updated");
      fake.subs.delete(plan);
      expect(await old.deliver()).toBe(200);
      expect((await old.event())?.status).toBe("error");
      expect((await row()).status).toBe("past_due");
    });

    it("er prøven slut, sendes mailen om dens slutning ikke", async () => {
      addSub(plan);
      await onTeam();
      fake.sub(plan).end_date = new Date(Date.now() - MINUTE).toISOString();
      const old = await lost("subscription.trial_ending");
      expect(await old.deliver()).toBe(200);
      expect(sendTrialEndingEmail).not.toHaveBeenCalled();
    });
  });

  describe("betalingsbeskeder afgøres af fakturaerne", () => {
    /** Beskeden er afbrudt før den første skrivning og kendes igen. */
    const interrupted = async (event: string) => {
      const one = send(event, plan);
      expect((await one.failing("blip", 2)).status).toBe(503);
      return one;
    };
    const waitsForPerson = async (
      one: ReturnType<typeof send>,
      status: string,
    ) => {
      expect(await one.deliver()).toBe(200);
      expect((await one.event())?.status).toBe("needs_review");
      expect((await row()).status).toBe(status);
      expect(adminMessages()).toEqual(["seat_drift"]);
      expect(sendPaymentFailedEmail).not.toHaveBeenCalled();
    };
    beforeEach(async () => {
      addSub(plan);
      await onTeam();
    });

    it("fejlet betaling, og fakturaen er forfalden: restance og én mail", async () => {
      owes(plan);
      const one = await interrupted("subscription.payment_failed");
      expect(await one.deliver()).toBe(200);
      expect((await row()).status).toBe("past_due");
      expect(sendPaymentFailedEmail).toHaveBeenCalledTimes(1);
    });

    it("fejlet betaling, men der er betalt siden: ingen restance eller mail", async () => {
      const one = await interrupted("subscription.payment_failed");
      hasPaid(plan);
      expect(await one.deliver()).toBe(200);
      expect((await one.event())?.status).toBe("success");
      expect((await row()).status).toBe("active");
      expect(sendPaymentFailedEmail).not.toHaveBeenCalled();
      expect(adminMessages()).toEqual([]);
    });

    it.each([
      ["ingen", null],
      ["betalt før fejlen", { paid_at: "2026-01-01T00:00:00Z" }],
      ["åben, men ikke forfalden", { status: "issued", outstanding: 9900 }],
    ])(
      "fejlet betaling, og fakturaen er %s: et menneske ser",
      async (_n, invoice) => {
        fake.invoices.set(plan, invoice);
        const one = await interrupted("subscription.payment_failed");
        await waitsForPerson(one, "active");
      },
    );

    it("restancen er sat, men resten fejlede: mailen kommer én gang", async () => {
      // Intet om fejlen kan ses på fakturaerne.
      fake.invoices.set(plan, null);
      const one = send("subscription.payment_failed", plan);
      // 2 er opslaget, 3 er restancen, 4 er kunden.
      expect((await one.failing("blip", 4)).status).toBe(503);
      expect((await row()).status).toBe("past_due");
      expect(sendPaymentFailedEmail).not.toHaveBeenCalled();
      for (let i = 0; i < 2; i++) expect(await one.deliver()).toBe(200);
      expect(sendPaymentFailedEmail).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["forfalden", { status: "overdue", outstanding: 9900 }],
      ["uklar", null],
    ])(
      "har en anden besked rykket, og fakturaen er %s: ingen ny mail",
      async (_n, invoice) => {
        fake.invoices.set(plan, invoice);
        const old = await interrupted("subscription.payment_failed");
        const newer = send("subscription.payment_failed", plan);
        for (const one of [newer, old]) {
          expect(await one.deliver()).toBe(200);
          expect((await one.event())?.status).toBe("success");
        }
        expect((await row()).status).toBe("past_due");
        expect(sendPaymentFailedEmail).toHaveBeenCalledTimes(1);
        expect(adminMessages()).toEqual(["payment_failed"]);
      },
    );

    it("en langsom første levering virker som altid", async () => {
      fake.invoices.set(plan, null);
      const slow = send("subscription.payment_failed", plan, 10 * MINUTE);
      expect(await slow.deliver()).toBe(200);
      expect((await row()).status).toBe("past_due");
      expect(sendPaymentFailedEmail).toHaveBeenCalledTimes(1);
    });

    it("en almindelig første levering spørger ikke om fakturaerne", async () => {
      hasPaid(plan);
      const first = send("subscription.payment_failed", plan, 10_000);
      expect(await first.deliver()).toBe(200);
      expect((await row()).status).toBe("past_due");
      expect(sendPaymentFailedEmail).toHaveBeenCalledTimes(1);
      expect(alunta.invoices.list).not.toHaveBeenCalled();
    });

    describe("kunden betaler, mens databasen er nede", () => {
      const outage = async () => {
        const failed = send("subscription.payment_failed", plan, 6 * MINUTE);
        const paid = send("invoice.paid", plan, 4 * MINUTE);
        for (const one of [failed, paid]) {
          expect((await one.failing("outage", 0)).status).toBe(500);
        }
        fake.invoices.set(plan, {
          paid_at: new Date(Date.now() - 4 * MINUTE).toISOString(),
        });
        return { failed, paid };
      };
      const open = { status: "active", pastDueSince: null };

      it("fejlbeskeden kommer sidst", async () => {
        const { failed, paid } = await outage();
        expect(await paid.deliver()).toBe(200);
        expect(await failed.deliver()).toBe(200);
        expect(await row()).toMatchObject(open);
        expect(sendPaymentFailedEmail).not.toHaveBeenCalled();
      });

      it("betalingen kommer sidst", async () => {
        const { failed, paid } = await outage();
        expect(await failed.deliver()).toBe(200);
        expect(await row()).toMatchObject(open);
        expect(await paid.deliver()).toBe(200);
        expect(await row()).toMatchObject(open);
        expect(sendPaymentFailedEmail).not.toHaveBeenCalled();
      });

      it("svarer Alunta ikke, fjerner betalingen restancen bagefter", async () => {
        const { failed, paid } = await outage();
        fake.failOnce("invoices");
        expect(await failed.deliver()).toBe(200);
        expect((await row()).status).toBe("past_due");
        expect(await paid.deliver()).toBe(200);
        expect(await row()).toMatchObject(open);
        expect(adminMessages()).toEqual(["payment_failed"]);
      });

      it("er fornyelsen slået fra, bliver den betalte adgang", async () => {
        await fake.api.cancel(plan);
        await setRow({ cancelAtPeriodEnd: true });
        const { failed } = await outage();
        expect(await failed.deliver()).toBe(200);
        expect(await row()).toMatchObject(open);
      });
    });

    it("svarer Alunta ikke om fakturaerne, leveres beskeden igen", async () => {
      const one = await interrupted("subscription.payment_failed");
      fake.failOnce("invoices");
      expect(await one.deliver()).toBe(503);
      expect((await row()).status).toBe("active");
    });

    describe("en gammel betaling kommer efter en nyere, der fejlede", () => {
      let old: ReturnType<typeof send>;
      beforeEach(async () => {
        old = await interrupted("invoice.paid");
        expect(await send("subscription.payment_failed", plan).deliver()).toBe(
          200,
        );
        vi.mocked(notifyAdmin).mockClear();
        vi.mocked(sendPaymentFailedEmail).mockClear();
      });

      it("skylder kunden, bliver restancen", async () => {
        owes(plan);
        expect(await old.deliver()).toBe(200);
        expect((await row()).status).toBe("past_due");
        expect(adminMessages()).toEqual([]);
      });

      it("viser fakturaerne intet, bliver restancen, og et menneske ser", async () => {
        fake.invoices.set(plan, null);
        await waitsForPerson(old, "past_due");
      });

      it("er der kun betalt før fejlen, bliver restancen", async () => {
        hasPaid(plan);
        await setRow({ pastDueSince: new Date(Date.now() + MINUTE) });
        await waitsForPerson(old, "past_due");
      });

      it("er der betalt siden, fjernes restancen", async () => {
        hasPaid(plan);
        expect(await old.deliver()).toBe(200);
        expect(await row()).toMatchObject({
          status: "active",
          pastDueSince: null,
        });
      });
    });

    it("en gammel opdatering fjerner ikke en restance", async () => {
      const old = await interrupted("subscription.updated");
      await setRow({ status: "past_due", pastDueSince: new Date() });
      expect(await old.deliver()).toBe(200);
      expect((await row()).status).toBe("past_due");
      expect((await row()).pastDueSince).not.toBeNull();
    });
  });

  describe("et betalt køb kommer sent", () => {
    const upgrade = async (then: () => unknown) => {
      await SCENARIOS.opgradering.prepare();
      const one = send("checkout.completed", plan);
      expect((await one.failing("blip", 2)).status).toBe(503);
      await then();
      expect(await one.deliver()).toBe(200);
      return one;
    };

    it("fornyelsen er slået fra, men perioden er betalt: planen skifter", async () => {
      await upgrade(() => fake.api.cancel(plan));
      expect(await row()).toMatchObject({
        planTier: "team",
        aluntaSubscriptionId: plan,
        cancelAtPeriodEnd: true,
      });
      expect(fake.sub(other).status).toBe("under_cancellation");
    });

    it.each([
      ["koblet til den gamle plan", () => {}],
      ["ikke koblet", () => setRow({ aluntaSubscriptionId: null })],
    ])(
      "købet er slut, og kontoen er %s: admin får besked",
      async (_n, before) => {
        const one = await upgrade(async () => {
          await before();
          Object.assign(fake.sub(plan), {
            status: "cancelled",
            end_date: fake.inDays(-1),
          });
        });
        expect((await one.event())?.status).toBe("needs_review");
        expect((await row()).planTier).toBe("solo");
        expect(fake.sub(other).status).toBe("active");
        expect(adminMessages()).toEqual(["subscription_duplicate"]);
      },
    );
  });

  describe("samme plan købes igen, og det gamle har en slutdato", () => {
    const buyAgain = async (
      status: "canceled" | "active",
      { ageMs = 2 * MINUTE, oldRuns = false } = {},
    ) => {
      addSub(plan);
      if (!oldRuns) await fake.api.cancel(plan);
      await onTeam({ status, cancelAtPeriodEnd: status === "active" });
      // En lukket konto giver ingen erstatningsdata i checkouten.
      addSub(other).metadata = { seat_count: 2 };
      return send("checkout.completed", other, ageMs);
    };
    const opened = () => ({
      status: "active",
      planTier: "team",
      aluntaSubscriptionId: other,
      cancelAtPeriodEnd: false,
      ...hasSeats(2),
    });

    it.each(["intet er gemt", "forsøget er gemt"])(
      "kontoen er lukket, og %s: købet åbner den",
      async (state) => {
        const saved = state === "forsøget er gemt";
        const one = await buyAgain("canceled", saved ? { ageMs: 0 } : {});
        const failure = saved
          ? await one.failing("blip", 2)
          : await one.failing("outage", 0);
        expect(failure.status).toBeGreaterThan(499);
        expect(await one.deliver()).toBe(200);
        expect((await one.event())?.status).toBe("success");
        expect(await row()).toMatchObject(opened());
        // Det gamle fornyes ikke, så kun det nye trækker penge.
        expect(fake.sub(plan).status).toBe("under_cancellation");
        expect(adminMessages()).toEqual(["subscription_started"]);
      },
    );

    it("en første levering giver det samme", async () => {
      const one = await buyAgain("canceled", { ageMs: 0 });
      expect(await one.deliver()).toBe(200);
      expect(await row()).toMatchObject(opened());
    });

    it.each([
      ["kontoen er åben", "active", false],
      ["det gamle fornyes stadig", "canceled", true],
    ] as const)("%s: admin får besked", async (_n, status, oldRuns) => {
      const one = await buyAgain(status, { oldRuns });
      expect(await one.deliver()).toBe(200);
      expect((await one.event())?.status).toBe("needs_review");
      expect(await row()).toMatchObject({ status, aluntaSubscriptionId: plan });
      expect(adminMessages()).toEqual(["subscription_duplicate"]);
    });

    describe("tre events om samme køb", () => {
      const deliverAll = async () => {
        await buyAgain("active");
        for (const event of [
          "subscription.created",
          "subscription.started",
          "checkout.completed",
        ]) {
          const one = send(event, other, 2 * MINUTE);
          expect(await one.deliver()).toBe(200);
          expect((await one.event())?.status).toBe("needs_review");
        }
      };

      it("admin får én besked", async () => {
        await deliverAll();
        expect(notifyAdmin).toHaveBeenCalledTimes(1);
        expect(adminMessages()).toEqual(["subscription_duplicate"]);
      });

      it("kan den første besked ikke sendes, prøver det næste event", async () => {
        vi.mocked(notifyAdmin).mockResolvedValueOnce(false);
        await deliverAll();
        expect(notifyAdmin).toHaveBeenCalledTimes(2);
      });

      it("er det uvist, om den blev sendt, sendes den ikke igen", async () => {
        vi.mocked(notifyAdmin).mockRejectedValueOnce(new Error("afbrudt"));
        await deliverAll();
        expect(notifyAdmin).toHaveBeenCalledTimes(1);
      });
    });

    it("er købet anvendt og siden afløst, er der intet at melde", async () => {
      const one = await buyAgain("canceled");
      expect(await one.deliver()).toBe(200);
      const newest = `newest-${orgId}`;
      addSub(newest);
      await setRow({ aluntaSubscriptionId: newest });
      vi.mocked(notifyAdmin).mockClear();
      const sister = send("subscription.started", other, MINUTE);
      expect(await sister.deliver()).toBe(200);
      expect((await sister.event())?.status).toBe("success");
      expect((await row()).aluntaSubscriptionId).toBe(newest);
      expect(adminMessages()).toEqual([]);
    });
  });

  describe("et sent køb af en højere plan nævner ikke den koblede", () => {
    const late = async (linkedNow: () => unknown) => {
      await SCENARIOS.opgradering.prepare();
      // Købet blev begyndt, før den koblede plan fandtes.
      Object.assign(fake.sub(plan).metadata as object, {
        replaces_subscription_uuids: ["endnu-ældre"],
      });
      await linkedNow();
      const one = send("checkout.completed", plan, 2 * MINUTE);
      expect(await one.deliver()).toBe(200);
      return one;
    };

    it("løber den koblede, ændres intet, og admin får besked", async () => {
      const one = await late(() => {});
      expect((await one.event())?.status).toBe("needs_review");
      expect(await row()).toMatchObject({
        planTier: "solo",
        aluntaSubscriptionId: other,
      });
      expect(fake.writes).toEqual([]);
      expect(adminMessages()).toEqual(["subscription_duplicate"]);
    });

    describe("købet har ingen erstatningsdata", () => {
      const withoutData = (values: Row) =>
        late(async () => {
          vi.stubEnv("ALUNTA_PLAN_MONTHLY", SOLO_PLAN);
          fake.sub(plan).metadata = {};
          await setRow(values);
        });

      it("var kontoen i restance, skifter planen, og den gamle opsiges", async () => {
        const one = await withoutData(inArrears);
        expect((await one.event())?.status).toBe("success");
        expect(await row()).toMatchObject({
          status: "active",
          pastDueSince: null,
          planTier: "team",
          aluntaSubscriptionId: plan,
        });
        expect(fake.sub(other).status).toBe("under_cancellation");
      });

      it("var den ikke i restance, får admin besked", async () => {
        const one = await withoutData({ status: "active" });
        expect((await one.event())?.status).toBe("needs_review");
        expect((await row()).aluntaSubscriptionId).toBe(other);
      });
    });

    it.each([
      ["opsagt", () => fake.api.cancel(other)],
      ["slettet", () => fake.subs.delete(other)],
    ])("er den koblede %s, skifter planen", async (_n, linkedNow) => {
      const one = await late(linkedNow);
      expect((await one.event())?.status).toBe("success");
      expect(await row()).toMatchObject({
        planTier: "team",
        aluntaSubscriptionId: plan,
      });
      expect(adminMessages()).toEqual(["subscription_started"]);
    });
  });

  describe("en gammel besked om ekstra pladser", () => {
    let older: string;
    let newer: string;
    const seats = addSeats;
    const late = (event: string) => send(event, older, 2 * MINUTE);
    beforeEach(() => {
      older = `older-${orgId}`;
      newer = `newer-${orgId}`;
      addSub(plan);
    });

    it("er de opsagt og afløst, bliver det nye antal", async () => {
      seats(older, 3);
      await fake.api.cancel(older);
      seats(newer, 5, [older]);
      await onTeam({ seatCount: 7, maxSeats: 7 });
      expect(await late("checkout.completed").deliver()).toBe(200);
      expect(await row()).toMatchObject({ seatCount: 7, maxSeats: 7 });
    });

    it("løber de stadig, men er afløst, bliver det nye antal", async () => {
      seats(older, 3);
      seats(newer, 5, [older]);
      await onTeam({ seatCount: 7, maxSeats: 7 });
      expect(await late("subscription.updated").deliver()).toBe(200);
      expect(await row()).toMatchObject({ seatCount: 7, maxSeats: 7 });
    });

    it("nævner de ikke selv, hvad de afløste, løber det nyere køb videre", async () => {
      addSub(older, { plan: SEATS_PLAN, quantity: 3, replaces: null });
      await fake.api.cancel(older);
      seats(newer, 5, [older]);
      await onTeam(hasSeats(7));
      expect(await late("checkout.completed").deliver()).toBe(200);
      expect(await row()).toMatchObject(hasSeats(7));
      // Uden erstatningsdata opsiger et køb alle andre pladser, der løber.
      expect(fake.writes).toEqual([`cancel:${older}`]);
      expect(fake.sub(newer).status).toBe("active");
    });

    it.each(["checkout.completed", "subscription.updated"])(
      "%s: er de ikke afløst, tæller begge køb",
      async (event) => {
        seats(older, 1);
        seats(newer, 2);
        await onTeam({ seatCount: 4, maxSeats: 4 });
        expect(await late(event).deliver()).toBe(200);
        expect(await row()).toMatchObject({ seatCount: 5, maxSeats: 5 });
      },
    );

    it("er det nyere køb ikke betalt, gælder det ældre", async () => {
      seats(older, 3);
      seats(newer, 5, [older]).status = "pending";
      await onTeam();
      expect(await late("checkout.completed").deliver()).toBe(200);
      expect((await row()).seatCount).toBe(5);
    });

    it("svarer Alunta ikke, leveres beskeden igen", async () => {
      seats(older, 3);
      await onTeam();
      const one = late("checkout.completed");
      fake.failOnce("list");
      expect(await one.deliver()).toBe(503);
      expect((await row()).seatCount).toBe(2);
      expect(await one.deliver()).toBe(200);
      expect((await row()).seatCount).toBe(5);
    });

    it("fejlede betalingen for det nyere køb, gælder det stadig som afløser", async () => {
      seats(older, 3);
      await fake.api.cancel(older);
      seats(newer, 5, [older]);
      await fake.api.cancel(newer);
      fake.sub(newer).end_reason = "payment_failure";
      await onTeam(hasSeats(7));
      expect(await late("checkout.completed").deliver()).toBe(200);
      expect(await row()).toMatchObject(hasSeats(7));
    });

    it("er kontoen selv koblet til pladser, tæller de med", async () => {
      seats(older, 1);
      seats(newer, 2);
      await onTeam({ ...hasSeats(4), aluntaSubscriptionId: newer });
      expect(await late("checkout.completed").deliver()).toBe(200);
      expect(await row()).toMatchObject(hasSeats(5));
    });

    it("står pladserne på brugerens id, tæller de med", async () => {
      const { userId } = await row();
      addSub(newer, { plan: SEATS_PLAN, quantity: 2, externalId: userId });
      seats(older, 1);
      await onTeam(hasSeats(4));
      expect(await late("checkout.completed").deliver()).toBe(200);
      expect(await row()).toMatchObject(hasSeats(5));
    });

    describe("en anden organisation deler kunden hos Alunta", () => {
      const theirs = "seats-theirs";
      /** Dens plan og 9 pladser. `externalId` er pladsernes, ellers dens eget. */
      const neighbour = async (externalId?: string | null) => {
        const { orgId: id } = await seedAccount();
        const linked = `plan-${id}`;
        await db
          .update(subscriptions)
          .set({
            planTier: "team",
            aluntaSubscriptionId: linked,
            aluntaCustomerId: customer,
          })
          .where(eq(subscriptions.organizationId, id));
        addSub(linked, { externalId: id });
        addSub(theirs, {
          plan: SEATS_PLAN,
          quantity: 9,
          externalId: externalId === undefined ? id : externalId,
        });
      };
      const events = ["checkout.completed", "subscription.updated"];

      describe.each(events)("%s", (event) => {
        it("kun kontoens egne pladser tælles", async () => {
          seats(older, 1);
          seats(newer, 2);
          await neighbour();
          await onTeam(hasSeats(4));
          const one = late(event);
          expect(await one.deliver()).toBe(200);
          expect((await one.event())?.status).toBe("success");
          expect(await row()).toMatchObject(hasSeats(5));
        });

        it.each([
          ["står på brugerens id", async () => (await row()).userId],
          ["har et ukendt id", async () => "ukendt"],
          ["har intet id", async () => null],
        ])("det er uvist, hvis de er, når de %s", async (_n, externalId) => {
          seats(older, 1);
          seats(newer, 2);
          await neighbour(await externalId());
          await onTeam(hasSeats(4));
          const one = late(event);
          expect(await one.deliver()).toBe(200);
          const saved = await one.event();
          expect(saved?.status).toBe("needs_review");
          expect(saved?.errorMessage).toContain(`Alunta: ${theirs}.`);
          expect(await row()).toMatchObject(hasSeats(5));
          expect(adminMessages()).toEqual(["subscription_mismatch"]);
        });

        it("er de andre uvisse, sænkes antallet ikke", async () => {
          seats(older, 1);
          await neighbour(null);
          await onTeam(hasSeats(12));
          const one = late(event);
          expect(await one.deliver()).toBe(200);
          expect((await one.event())?.status).toBe("needs_review");
          expect(await row()).toMatchObject(hasSeats(12));
        });

        it("er beskedens egne pladser uvisse, ændres intet", async () => {
          addSub(older, { plan: SEATS_PLAN, quantity: 3, externalId: null });
          seats(newer, 4);
          await neighbour();
          await onTeam();
          const one = late(event);
          expect(await one.deliver()).toBe(200);
          const saved = await one.event();
          expect(saved?.status).toBe("needs_review");
          expect(saved?.errorMessage).toContain(`Alunta: ${older}.`);
          expect(await row()).toMatchObject(hasSeats(2));
          expect(fake.writes).toEqual([]);
        });
      });

      // Team har 2 med: 3 ekstra afløses af 8, og 9 er uvisse.
      it.each([
        ["checkout.completed", "under_cancellation"],
        ["subscription.updated", "active"],
      ])(
        "%s: et sent køb anvendes, selv om andre er uvisse",
        async (event, olderStatus) => {
          seats(older, 3);
          seats(newer, 8, [older]);
          await neighbour(null);
          await onTeam(hasSeats(5));
          const one = send(event, newer, 2 * MINUTE);
          expect(await one.deliver()).toBe(200);
          expect((await one.event())?.status).toBe("needs_review");
          expect(await row()).toMatchObject(hasSeats(10));
          expect(fake.sub(older).status).toBe(olderStatus);
          expect(fake.sub(newer).status).toBe("active");
          expect(fake.sub(theirs).status).toBe("active");
          expect(adminMessages()).toEqual(["subscription_mismatch"]);
        },
      );

      it("flere beskeder om samme køb melder kun de uvisse én gang", async () => {
        seats(older, 1);
        await neighbour(null);
        await onTeam();
        for (const event of ["checkout.completed", "subscription.started"]) {
          const one = late(event);
          expect(await one.deliver()).toBe(200);
          expect((await one.event())?.status).toBe("needs_review");
        }
        expect(await row()).toMatchObject(hasSeats(3));
        expect(adminMessages()).toEqual(["subscription_mismatch"]);
      });

      it("har en opgradering talt pladserne med, meldes kun de uvisse", async () => {
        seats(older, 8);
        addBusiness([plan, older], 10);
        await neighbour(null);
        await onTeam({
          ...hasSeats(10),
          planTier: "business",
          aluntaSubscriptionId: other,
        });
        const one = late("checkout.completed");
        expect(await one.deliver()).toBe(200);
        const saved = await one.event();
        expect(saved?.status).toBe("needs_review");
        expect(saved?.errorMessage).toContain(`Alunta: ${theirs}.`);
        expect(await row()).toMatchObject(hasSeats(10));
      });

      it("er de uvisse opsagt, men betalt endnu, afgør et menneske det", async () => {
        seats(older, 1);
        await neighbour(null);
        await fake.api.cancel(theirs);
        await onTeam();
        const one = late("checkout.completed");
        expect(await one.deliver()).toBe(200);
        expect((await one.event())?.status).toBe("needs_review");
        expect(await row()).toMatchObject(hasSeats(3));
      });

      it("er de uvisse aldrig betalt, tælles kontoens egne", async () => {
        seats(older, 1);
        await neighbour(null);
        fake.sub(theirs).status = "pending";
        await onTeam();
        const one = late("checkout.completed");
        expect(await one.deliver()).toBe(200);
        expect((await one.event())?.status).toBe("success");
        expect(await row()).toMatchObject(hasSeats(3));
      });

      it("er beskedens pladser afløst, er der intet at melde", async () => {
        seats(older, 3);
        await fake.api.cancel(older);
        seats(newer, 5, [older]);
        await neighbour(null);
        await onTeam(hasSeats(7));
        const one = late("checkout.completed");
        expect(await one.deliver()).toBe(200);
        expect((await one.event())?.status).toBe("success");
        expect(await row()).toMatchObject(hasSeats(7));
      });

      it("har købet selv afløst de uvisse, gælder det", async () => {
        addSub(older, { plan: SEATS_PLAN, quantity: 3, externalId: null });
        seats(newer, 5, [older]);
        await neighbour();
        await onTeam(hasSeats(5));
        const one = send("checkout.completed", newer, 2 * MINUTE);
        expect(await one.deliver()).toBe(200);
        expect((await one.event())?.status).toBe("success");
        expect(await row()).toMatchObject(hasSeats(7));
        expect(fake.sub(older).status).toBe("under_cancellation");
      });

      it("nævner et sent plankøb selv de uvisse, er der intet at melde", async () => {
        addBusiness([plan, theirs], 5);
        await neighbour(null);
        await onTeam(hasSeats(5));
        const upgrade = send("checkout.completed", other, 2 * MINUTE);
        expect(await upgrade.deliver()).toBe(200);
        expect((await upgrade.event())?.status).toBe("success");
        expect(await row()).toMatchObject(hasSeats(5));
      });

      // Virksomhed har 5 pladser med, og kontoen har selv købt 3.
      it.each([
        ["kendte", 5, 8, undefined, "success"],
        ["uvisse", 5, 8, null, "needs_review"],
        ["uvisse", 12, 12, null, "needs_review"],
      ])(
        "et sent plankøb tæller ikke de %s med: %i bliver til %i",
        async (_n, before, after, externalId, status) => {
          seats(newer, 3);
          addBusiness([plan], 5);
          await neighbour(externalId);
          await onTeam(hasSeats(before));
          const upgrade = send("checkout.completed", other, 2 * MINUTE);
          expect(await upgrade.deliver()).toBe(200);
          expect(await row()).toMatchObject({
            planTier: "business",
            aluntaSubscriptionId: other,
            ...hasSeats(after),
          });
          expect((await upgrade.event())?.status).toBe(status);
          expect(adminMessages().sort()).toEqual([
            ...(status === "success" ? [] : ["subscription_mismatch"]),
            "subscription_started",
          ]);
          expect(fake.sub(theirs).status).toBe("active");
        },
      );
    });

    describe("en opgradering har afløst dem", () => {
      const upgraded = async (seatCount: number) => {
        addBusiness([plan, older], seatCount);
        expect(await send("checkout.completed", other).deliver()).toBe(200);
        expect(await row()).toMatchObject({
          planTier: "business",
          ...hasSeats(seatCount),
        });
        vi.mocked(notifyAdmin).mockClear();
      };

      it.each([
        ["intet er gemt", 2 * MINUTE, "outage", 0],
        ["forsøget er gemt", 0, "blip", 2],
      ] as const)(
        "pladserne nåede ikke med, og %s: admin får besked",
        async (_n, ageMs, mode, at) => {
          seats(older, 8);
          await onTeam();
          const old = send("checkout.completed", older, ageMs);
          expect((await old.failing(mode, at)).status).toBeGreaterThan(499);
          // Vores række har stadig 2, så opgraderingen får kun sine egne 5.
          await upgraded(5);
          expect(fake.sub(older).status).toBe("under_cancellation");

          expect(await old.deliver()).toBe(200);
          const event = await old.event();
          expect(event?.status).toBe("needs_review");
          expect(event?.errorMessage).toContain("10 pladser i alt");
          expect(event?.errorMessage).toContain("har 5.");
          expect(await row()).toMatchObject(hasSeats(5));
          expect(adminMessages()).toEqual(["subscription_mismatch"]);
        },
      );

      it("løber de stadig, får admin også besked om en opdatering", async () => {
        seats(older, 8);
        await onTeam();
        await upgraded(5);
        await fake.api.resume(older);
        const one = late("subscription.updated");
        expect(await one.deliver()).toBe(200);
        expect((await one.event())?.status).toBe("needs_review");
        expect(await row()).toMatchObject(hasSeats(5));
      });

      it("nåede pladserne med, er der intet at melde", async () => {
        seats(older, 8);
        await onTeam(hasSeats(10));
        await upgraded(10);
        const one = late("checkout.completed");
        expect(await one.deliver()).toBe(200);
        expect((await one.event())?.status).toBe("success");
        expect(await row()).toMatchObject(hasSeats(10));
        expect(adminMessages()).toEqual([]);
      });

      it("slutter de, bliver de pladser, opgraderingen fik med", async () => {
        seats(older, 8);
        await onTeam(hasSeats(10));
        await upgraded(10);
        hasEndedAtAlunta(older);
        expect(await late("subscription.ended").deliver()).toBe(200);
        expect(await row()).toMatchObject(hasSeats(10));
      });
    });

    // Virksomhed har 5 pladser med. De nye fortsætter ved siden af.
    it.each([
      [12, 14, 17],
      [1, 3, 10],
    ])(
      "opgraderingen kommer sidst, efter køb af %i nye: %i bliver til %i",
      async (bought, before, after) => {
        seats(older, 8);
        addBusiness([plan, older], 10);
        await fake.api.cancel(older);
        seats(newer, bought, [older]);
        await onTeam(hasSeats(before));
        const upgrade = send("checkout.completed", other, 2 * MINUTE);
        expect(await upgrade.deliver()).toBe(200);
        expect(await row()).toMatchObject({
          planTier: "business",
          ...hasSeats(after),
        });
        expect(fake.sub(newer).status).toBe("active");
      },
    );

    it("er de nye pladser selv opsagt, tæller de til deres slutdato", async () => {
      seats(older, 8);
      addBusiness([plan, older], 10);
      await fake.api.cancel(older);
      seats(newer, 12, [older]);
      await fake.api.cancel(newer);
      await onTeam(hasSeats(14));
      const upgrade = send("checkout.completed", other, 2 * MINUTE);
      expect(await upgrade.deliver()).toBe(200);
      expect(await row()).toMatchObject(hasSeats(17));

      hasEndedAtAlunta(newer);
      const ended = send("subscription.ended", newer, 2 * MINUTE);
      expect(await ended.deliver()).toBe(200);
      expect(await row()).toMatchObject(hasSeats(10));
    });

    it.each([
      ["første gang", 0, 10],
      ["sent", 2 * MINUTE, 17],
    ])(
      "opgraderingen kom %s, og de nye pladsers besked kommer efter den",
      async (_n, ageMs, before) => {
        seats(older, 8);
        addBusiness([plan, older], 10);
        await fake.api.cancel(older);
        seats(newer, 12, [older]);
        // Købet af de 12 er ikke nået frem, så rækken har stadig de 8.
        await onTeam(hasSeats(10));
        const upgrade = send("checkout.completed", other, ageMs);
        expect(await upgrade.deliver()).toBe(200);
        expect(await row()).toMatchObject(hasSeats(before));

        const bought = send("checkout.completed", newer, 2 * MINUTE);
        expect(await bought.deliver()).toBe(200);
        expect((await bought.event())?.status).toBe("success");
        expect(await row()).toMatchObject({
          aluntaSubscriptionId: other,
          ...hasSeats(17),
        });
      },
    );

    it("kan pladserne ikke tælles, leveres opgraderingen igen", async () => {
      seats(newer, 3);
      addBusiness([plan], 5);
      await onTeam(hasSeats(5));
      const upgrade = send("checkout.completed", other, 2 * MINUTE);
      fake.failOnce("list");
      expect(await upgrade.deliver()).toBe(503);
      expect((await row()).planTier).toBe("team");
      expect(await upgrade.deliver()).toBe(200);
      expect(await row()).toMatchObject(hasSeats(8));
    });
  });

  describe("et ældre abonnement meldes løbende, og kontoens eget er opsagt", () => {
    const resumed = async (
      ageMs: number,
      linked: string,
      running: string,
      then: () => unknown = () => {},
    ) => {
      addSub(plan);
      addSub(other, { plan: SOLO_PLAN });
      await onTeam({
        planTier: linked === plan ? "team" : "solo",
        aluntaSubscriptionId: linked,
        cancelAtPeriodEnd: true,
      });
      await fake.api.cancel(linked);
      await then();
      const one = send("subscription.resumed", running, ageMs);
      expect(await one.deliver()).toBe(200);
      return (await one.event())?.status;
    };

    it("en sen besked tager ikke den betalte plan, og admin får besked", async () => {
      expect(await resumed(2 * MINUTE, plan, other)).toBe("needs_review");
      expect(await row()).toMatchObject({
        planTier: "team",
        aluntaSubscriptionId: plan,
        cancelAtPeriodEnd: true,
      });
      expect(adminMessages()).toEqual(["subscription_duplicate"]);
    });

    it("er planen slut, overtager det løbende", async () => {
      const status = await resumed(2 * MINUTE, plan, other, () =>
        hasEndedAtAlunta(plan),
      );
      expect(status).toBe("success");
      expect((await row()).aluntaSubscriptionId).toBe(other);
    });

    it("er kontoen lukket, åbner det løbende den", async () => {
      const status = await resumed(2 * MINUTE, plan, other, () =>
        setRow({ status: "canceled" }),
      );
      expect(status).toBe("success");
      expect(await row()).toMatchObject({
        status: "active",
        aluntaSubscriptionId: other,
      });
    });

    it("er det løbende en højere plan, overtager det", async () => {
      expect(await resumed(2 * MINUTE, other, plan)).toBe("success");
      expect(await row()).toMatchObject({
        planTier: "team",
        aluntaSubscriptionId: plan,
      });
    });

    it("en første levering virker som altid", async () => {
      expect(await resumed(0, plan, other)).toBe("success");
      expect((await row()).aluntaSubscriptionId).toBe(other);
    });
  });

  describe("rækken ændres, mens en sen besked behandles", () => {
    /** Ændrer rækken under det første opslag, `when` siger ja til. */
    const changesDuring = (
      method: "get" | "listAllForCustomer",
      values: Row,
      when: (arg: unknown) => boolean = () => true,
    ) => {
      let done = false;
      const change = async (arg: unknown) => {
        if (done || !when(arg)) return;
        done = true;
        await setRow({ ...values, updatedAt: new Date(Date.now() + 1000) });
      };
      if (method === "get") {
        vi.mocked(alunta.subscriptions.get).mockImplementation(async (uuid) => {
          await change(uuid);
          return fake.api.get(uuid);
        });
      } else {
        vi.mocked(alunta.subscriptions.listAllForCustomer).mockImplementation(
          async (ids, uuid) => {
            await change(ids);
            return fake.api.listAllForCustomer(ids, uuid);
          },
        );
      }
    };

    it("et andet køb blev koblet imens: ingen af dem går tabt", async () => {
      await SCENARIOS.opgradering.prepare();
      fake.sub(plan).metadata = { replaces_subscription_uuids: ["ældre"] };
      await fake.api.cancel(other);
      const third = `third-${orgId}`;
      addSub(third);
      changesDuring(
        "get",
        { aluntaSubscriptionId: third, planTier: "team" },
        (uuid) => uuid === other,
      );
      const one = send("checkout.completed", plan, 2 * MINUTE);
      expect(await one.deliver()).toBe(503);
      expect((await row()).aluntaSubscriptionId).toBe(third);
      expect(await one.deliver()).toBe(200);
      expect((await row()).aluntaSubscriptionId).toBe(third);
      expect((await one.event())?.status).toBe("needs_review");
    });

    it.each(["checkout.completed", "subscription.updated"])(
      "%s om pladser: antallet tælles forfra",
      async (event) => {
        addSub(plan);
        addSeats(seat, 3);
        await onTeam();
        changesDuring("listAllForCustomer", hasSeats(9));
        const one = send(event, seat, 2 * MINUTE);
        expect(await one.deliver()).toBe(503);
        expect(await row()).toMatchObject(hasSeats(9));
        expect(await one.deliver()).toBe(200);
        expect(await row()).toMatchObject(hasSeats(5));
      },
    );

    it("pladser slutter, mens nye bliver købt: de nye bliver", async () => {
      addSub(plan);
      addSeats(seat, 8);
      hasEndedAtAlunta(seat);
      await onTeam(hasSeats(10));
      const one = send("subscription.ended", seat, 2 * MINUTE);
      const lookup = vi.mocked(alunta.subscriptions.listAllForCustomer);
      lookup.mockImplementationOnce(async (ids, uuid) => {
        const before = await fake.api.listAllForCustomer(ids, uuid);
        addSeats(other, 4);
        await setRow({
          ...hasSeats(6),
          updatedAt: new Date(Date.now() + 1000),
        });
        return before;
      });
      expect(await one.deliver()).toBe(503);
      expect(await one.deliver()).toBe(200);
      expect(await row()).toMatchObject(hasSeats(6));
    });

    it("et gammelt opsigelsesmærke fjernes, når planen løber", async () => {
      addSub(plan);
      await onTeam({ cancelAtPeriodEnd: true });
      const one = send("subscription.updated", plan, 2 * MINUTE);
      expect(await one.deliver()).toBe(200);
      expect((await row()).cancelAtPeriodEnd).toBe(false);
    });
  });

  it.each([
    ["afgjort", "active"],
    ["ikke gjort færdigt", "under_cancellation"],
  ])(
    "et køb uden erstatningsdata er %s: det lavere abonnement er %s",
    async (state, status) => {
      vi.stubEnv("ALUNTA_PLAN_MONTHLY", SOLO_PLAN);
      addSub(plan, { replaces: null });
      const first = send("checkout.completed", plan);
      expect(await first.deliver()).toBe(200);
      if (state !== "afgjort") {
        await db
          .delete(webhookEvents)
          .where(eq(webhookEvents.eventId, `alunta-purchase-${plan}`));
      }
      addSub(other, { plan: SOLO_PLAN });
      const again = send("subscription.started", plan, 2 * MINUTE);
      expect(await again.deliver()).toBe(200);
      expect(fake.sub(other).status).toBe(status);
    },
  );

  it.each([
    [40 * MINUTE, "success", true],
    [47 * 60 * MINUTE, "success", true],
    [49 * 60 * MINUTE, "needs_review", false],
  ])("ukendt køb efter %i ms: %s", async (ageMs, status, linked) => {
    await SCENARIOS["køb med rabat"].prepare();
    const one = send("checkout.completed", plan, ageMs);
    expect(await one.deliver()).toBe(200);
    expect((await one.event())?.status).toBe(status);
    expect((await row()).aluntaSubscriptionId).toBe(linked ? plan : null);
  });

  it("en gemt fejl prøves igen efter 36 minutter", async () => {
    addSub(plan);
    hasPaid(plan);
    await onTeam(inArrears);
    const known = send("invoice.paid", plan);
    expect((await known.failing("blip", 2)).status).toBe(503);
    vi.useFakeTimers({ now: Date.now() + 36 * MINUTE, toFake: ["Date"] });
    expect(await known.deliver()).toBe(200);
    expect((await row()).status).toBe("active");
  });
});
