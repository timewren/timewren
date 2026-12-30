/**
 * Opsigelse og genoptagelse af en plan med ekstra pladser (#1683, #1679), fra
 * routeren over Aluntas webhook til den daglige pladsafstemning. Alunta er en
 * attrap i hukommelsen, og mails sendes aldrig.
 *
 * Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md).
 */
import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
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
    checkoutSessions: {
      create: vi.fn(async () => ({
        data: { id: "c", checkout_url: "https://alunta.test/c" },
      })),
    },
  },
}));
vi.mock("@/lib/email/billing", async (original) => ({
  ...(await original<typeof import("@/lib/email/billing")>()),
  sendCancellationConfirmedEmail: vi.fn(async () => {}),
}));
vi.mock("@/lib/notifications/admin", () => ({
  notifyAdmin: vi.fn(async () => {}),
}));
vi.mock("@/lib/storage/user-uploads", () => ({
  purgeUserUploads: vi.fn(async () => 0),
  collectUserStorageKeys: vi.fn(async () => []),
  purgeStorageKeys: vi.fn(async () => 0),
}));

import { POST } from "@/app/api/alunta/webhook/route";
import { GET as reconcile } from "@/app/api/cron/seat-reconciliation/route";
import { tr } from "@/i18n/server-text";
import { alunta } from "@/lib/alunta";
import {
  BASE_PLAN,
  FakeAlunta,
  SEATS_PLAN,
} from "@/lib/billing/__tests__/fake-alunta";
import { db } from "@/lib/db";
import {
  members,
  organizations,
  subscriptions,
  users,
  verifications,
} from "@/lib/db/schema";
import { sendCancellationConfirmedEmail } from "@/lib/email/billing";
import { notifyAdmin } from "@/lib/notifications/admin";
import { resolveOrgSeatPolicy } from "@/lib/org-seats";
import {
  type Account,
  seedAccount,
  seedMember,
  webCaller,
} from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";
const mail = vi.mocked(sendCancellationConfirmedEmail);
const admin = vi.mocked(notifyAdmin);

describe.skipIf(!enabled)("opsigelse af plan med ekstra pladser", () => {
  let acc: Account;
  let api: ReturnType<typeof webCaller>["subscription"];
  let fake: FakeAlunta;
  let base: string;
  let seats: string;

  const row = async () => {
    const found = await db.query.subscriptions.findFirst({
      where: eq(subscriptions.userId, acc.userId),
    });
    if (!found) throw new Error("rækken mangler");
    return found;
  };
  const reason = () => ({
    organizationId: acc.orgId,
    reason: "too_expensive" as const,
  });
  const org = () => ({ organizationId: acc.orgId });
  const reactivate = () => api.reactivate({ ...org(), includeSeats: true });
  let eventNo = 0;
  const webhook = async (event: string, uuid: string) => {
    const sub = fake.sub(uuid);
    const body = JSON.stringify({
      event: `subscription.${event}`,
      // Eventets id er type, tid og abonnement: to forskellige leveringer.
      timestamp: new Date(Date.now() - eventNo++).toISOString(),
      data: { external_customer_id: acc.orgId, subscription: sub },
    });
    const res = await POST(
      new Request("http://test/api/alunta/webhook", {
        method: "POST",
        headers: {
          Signature: createHmac("sha256", "hemmelig")
            .update(body)
            .digest("hex"),
        },
        body,
      }),
    );
    expect(await res.json()).toEqual({ received: true });
  };
  const cron = () =>
    reconcile(
      new Request("http://test/cron", {
        headers: { authorization: "Bearer cron" },
      }),
    );
  const adminCalls = (type: string) =>
    admin.mock.calls.filter(([t]) => t === type);

  beforeEach(async () => {
    for (const [name, value] of Object.entries({
      ALUNTA_API_KEY: "attrap",
      ALUNTA_WEBHOOK_SECRET: "hemmelig",
      ALUNTA_PLAN_TEAM_MONTHLY: BASE_PLAN,
      ALUNTA_PLAN_TEAM_SEATS: SEATS_PLAN,
      CRON_SECRET: "cron",
    })) {
      vi.stubEnv(name, value);
    }
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mail.mockClear();
    admin.mockClear();
    acc = await seedAccount();
    api = webCaller(acc).subscription;
    base = `base-${acc.userId}`;
    seats = `seats-${acc.userId}`;
    const customer = `cust-${acc.userId}`;
    await db
      .update(subscriptions)
      .set({
        planTier: "team",
        seatCount: 5,
        maxSeats: 5,
        aluntaSubscriptionId: base,
        aluntaCustomerId: customer,
        aluntaPlanId: BASE_PLAN,
      })
      .where(eq(subscriptions.userId, acc.userId));
    fake = new FakeAlunta();
    fake.add(base, {
      plan: BASE_PLAN,
      paidDays: 20,
      externalId: acc.orgId,
      customer,
    });
    fake.add(seats, {
      quantity: 3,
      paidDays: 5,
      externalId: acc.orgId,
      customer,
    });
    holder.api = fake.api as never;
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("opsiger begge, viser datoerne og sender én bekræftelse", async () => {
    const preview = await api.cancellationPreview();
    expect(preview).toEqual({
      planEndsAt: new Date(fake.inDays(20)),
      seats: [
        {
          quantity: 3,
          endsAt: new Date(fake.inDays(5)),
          usableAfterPlan: true,
        },
      ],
      unpaid: false,
    });
    expect(await api.cancel(reason())).toEqual({
      success: true,
      needsReview: false,
      seatsStopping: false,
      unpaid: false,
    });
    expect(mail.mock.lastCall?.[0].unpaid).toBeUndefined();
    const first = await row();
    expect(first).toMatchObject({
      status: "active",
      cancelAtPeriodEnd: true,
      cancellationReason: "too_expensive",
      currentPeriodEnd: preview?.planEndsAt,
      maxSeats: 5,
    });
    // Ekkoet fra Alunta og endnu et klik ændrer ikke dato, årsag eller mail
    await webhook("cancelled", seats);
    await webhook("cancelled", base);
    await api.cancel(undefined);
    expect(await row()).toMatchObject({
      canceledAt: first.canceledAt,
      cancellationReason: "too_expensive",
      maxSeats: 5,
    });
    expect(mail).toHaveBeenCalledTimes(1);
    expect(fake.writes).toEqual([`cancel:${seats}`, `cancel:${base}`]);
    expect(adminCalls("subscription_mismatch")).toEqual([]);
    expect(await api.cancellationPreview()).toBeNull();
  });

  describe("med en ubetalt faktura (#1763)", () => {
    const unpaidMail = (canKeepAccess: boolean) => ({
      canKeepAccess,
      subscriptionUrl: expect.stringContaining(
        "/dashboard/settings/subscription",
      ),
    });
    const setRow = (values: Partial<typeof subscriptions.$inferInsert>) =>
      db
        .update(subscriptions)
        .set(values)
        .where(eq(subscriptions.userId, acc.userId));
    /** Ændr rækken, mens Alunta behandler opsigelsen af planen. */
    const meanwhile = (values: Parameters<typeof setRow>[0]) => {
      const cancel = fake.api.cancel;
      fake.api.cancel = async (uuid: string) => {
        const answer = await cancel(uuid);
        if (uuid === base) await setRow(values);
        return answer;
      };
    };
    beforeEach(async () => {
      await setRow({ status: "past_due", pastDueSince: new Date() });
    });

    it("får kunden ikke lovet slutdatoen, og kontoen går til Gratis som før", async () => {
      expect(await api.cancellationPreview()).toMatchObject({ unpaid: true });
      expect(await api.cancel(reason())).toMatchObject({
        success: true,
        unpaid: true,
      });
      expect(mail).toHaveBeenCalledTimes(1);
      expect(mail.mock.lastCall?.[0].unpaid).toEqual(unpaidMail(true));
      // Pladserne slutter før planen, men Gratis begynder nu
      expect(mail.mock.lastCall?.[0].paidSeats).toMatchObject([
        { quantity: 3, endsAt: new Date(fake.inDays(5)) },
      ]);
      expect(await row()).toMatchObject({
        status: "past_due",
        cancelAtPeriodEnd: true,
      });
      await webhook("cancelled", base);
      expect(await row()).toMatchObject({
        status: "canceled",
        pastDueSince: null,
      });
      expect((await api.getDetails())?.isFree).toBe(true);
    });

    it("betales den før Aluntas besked, varer adgangen til slutdatoen", async () => {
      await api.cancel(reason());
      // Som invoice.paid gemmer rækken
      await setRow({ status: "active", pastDueSince: null });
      await webhook("cancelled", base);
      expect(await row()).toMatchObject({
        status: "active",
        cancelAtPeriodEnd: true,
        currentPeriodEnd: new Date(fake.inDays(20)),
      });
    });

    it("er Aluntas besked kommet først, loves der intet ved at betale", async () => {
      meanwhile({ status: "canceled", pastDueSince: null });
      expect(await api.cancel(reason())).toMatchObject({ unpaid: true });
      expect(mail.mock.lastCall?.[0].unpaid).toEqual(unpaidMail(false));
    });

    it("er den betalt, mens kunden siger op, gælder slutdatoen", async () => {
      meanwhile({ status: "active", pastDueSince: null });
      expect(await api.cancel(reason())).toMatchObject({ unpaid: false });
      expect(mail.mock.lastCall?.[0].unpaid).toBeUndefined();
    });
  });

  it("to samtidige klik giver én bekræftelse", async () => {
    await Promise.all([api.cancel(reason()), api.cancel(reason())]);
    expect(mail).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["pladserne", () => seats, "cancelSeatsFailed"],
    ["planen", () => base, "cancelPlanFailedSeatsStopped"],
  ] as const)(
    "fejler %s, får kunden ikke at vide, at alt er opsagt",
    async (_n, uuid, key) => {
      fake.failOnce("cancel", uuid());
      await expect(api.cancel(reason())).rejects.toMatchObject({
        message: await tr("serverErrors", `subscription.${key}`),
      });
      expect((await row()).cancelAtPeriodEnd).toBeFalsy();
      expect(mail).not.toHaveBeenCalled();
      expect(adminCalls("subscription_mismatch")).toHaveLength(1);

      expect(await api.cancel(reason())).toMatchObject({ success: true });
      expect((await row()).cancelAtPeriodEnd).toBe(true);
      expect(mail).toHaveBeenCalledTimes(1);
    },
  );

  it("når svaret går tabt, og webhooken kommer først, sendes bekræftelsen ved nyt klik", async () => {
    fake.before("cancel", base, () => {
      Object.assign(fake.sub(base), {
        status: "under_cancellation",
        end_date: fake.inDays(20),
      });
    });
    fake.failOnce("cancel", base);
    await expect(api.cancel(reason())).rejects.toThrow();
    await webhook("cancelled", base);
    await api.cancel(reason());
    expect(mail).toHaveBeenCalledTimes(1);
  });

  it("pladserne beholdes til deres slutdato, og deres afslutning lukker ikke planen", async () => {
    const member = await seedMember(acc);
    await seedMember(acc);
    await seedMember(acc);
    await api.cancel(reason());
    await webhook("cancelled", seats);
    await webhook("updated", seats);
    await cron();
    expect(await row()).toMatchObject({ status: "active", maxSeats: 5 });

    fake.advance(6);
    vi.useFakeTimers({ now: fake.now, toFake: ["Date"] });
    try {
      await webhook("ended", seats);
      // Gentaget og forsinket: samme resultat
      await webhook("ended", seats);
      await webhook("cancelled", seats);
      await cron();
      expect(await row()).toMatchObject({
        status: "active",
        cancelAtPeriodEnd: true,
        planTier: "team",
        maxSeats: 2,
      });
      // Fire medlemmer på to pladser: ingen fjernes, og ingen låses ude,
      // mens planen løber.
      const left = await db
        .select()
        .from(members)
        .where(eq(members.organizationId, acc.orgId));
      expect(left).toHaveLength(4);
      for (const who of [acc, member]) {
        expect(
          (await webCaller(who).subscription.getDetails())?.memberLocked,
        ).toBe(false);
      }

      fake.advance(20);
      vi.setSystemTime(fake.now);
      await webhook("ended", base);
      expect((await row()).status).toBe("canceled");
      expect(fake.charges).toEqual([]);
      // Gratis: ejeren beholder altid adgang.
      expect((await api.getDetails())?.memberLocked).toBe(false);
      expect(
        await db
          .select()
          .from(members)
          .where(eq(members.organizationId, acc.orgId)),
      ).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("er pladserne betalt længere end planen, kan de bruges på Gratis til deres slutdato", async () => {
    // Månedlig plan med 20 dage tilbage, årlige pladser med 200
    fake.sub(seats).current_period_end = fake.inDays(200);
    const people = [acc];
    for (let i = 0; i < 6; i++) people.push(await seedMember(acc));
    const locked = async () => {
      let count = 0;
      for (const who of people) {
        const details = await webCaller(who).subscription.getDetails();
        if (details?.memberLocked) count++;
      }
      return count;
    };
    const seatRow = eq(verifications.identifier, `paid-seats:${acc.orgId}`);
    await api.cancel(reason());
    // Bekræftelsen nævner de pladser, der følger med på Gratis
    expect(mail.mock.lastCall?.[0].paidSeats).toMatchObject([
      { quantity: 3, endsAt: new Date(fake.inDays(200)) },
    ]);
    // Planen løber: ingen er låst, og pladserne lægges ikke oven i den
    expect(await locked()).toBe(0);
    expect((await resolveOrgSeatPolicy(acc.orgId)).maxSeats).toBe(5);

    fake.advance(21);
    vi.useFakeTimers({ now: fake.now, toFake: ["Date"] });
    try {
      await webhook("ended", base);
      expect((await row()).status).toBe("canceled");
      // Tre på Gratis og tre betalte: kun den sidste af syv er låst
      expect(await locked()).toBe(1);
      expect(await resolveOrgSeatPolicy(acc.orgId)).toMatchObject({
        maxSeats: 6,
        isFree: true,
      });
      // Planens øvrige funktioner følger ikke med
      expect(await api.getDetails()).toMatchObject({
        isFree: true,
        limits: { maxActiveClients: 3, maxSeats: 6 },
      });
      expect(
        await webCaller(acc).organization.checkSeatAvailability(),
      ).toMatchObject({
        planTier: "free",
        maxSeats: 6,
        seatsUsed: 7,
        canInvite: false,
      });

      // Opsagt mellem de to udgivelser: retten mangler, til afstemningen kører
      await db.delete(verifications).where(seatRow);
      expect(await locked()).toBe(4);
      const before = structuredClone([...fake.subs.values()]);
      await cron();
      await cron();
      expect(await locked()).toBe(1);
      expect([...fake.subs.values()]).toEqual(before);
      expect(await db.select().from(verifications).where(seatRow)).toHaveLength(
        1,
      );

      fake.advance(180);
      vi.setSystemTime(fake.now);
      expect(await locked()).toBe(4);
      await webhook("ended", seats);
      expect((await row()).status).toBe("canceled");
      expect(await db.select().from(verifications).where(seatRow)).toEqual([]);
      expect(fake.charges).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("er fornyelsen ubetalt, får kunden ingen ret, og tilfældet tælles", async () => {
    fake.sub(seats).current_period_end = fake.inDays(200);
    fake.invoices.set(seats, { status: "overdue", outstanding: 500 });
    expect((await api.cancellationPreview())?.seats).toMatchObject([
      { quantity: 3, usableAfterPlan: false },
    ]);
    await api.cancel(reason());
    expect(mail.mock.lastCall?.[0].paidSeats).toEqual([]);
    expect(
      await db
        .select()
        .from(verifications)
        .where(eq(verifications.identifier, `paid-seats:${acc.orgId}`)),
    ).toEqual([]);
  });

  it("genoptagelse fortsætter begge og en ny opsigelse bekræftes igen", async () => {
    await api.cancel(reason());
    expect(await api.seatAddOns()).toMatchObject({
      onReactivate: {
        continuing: { quantity: 3, endsAt: new Date(fake.inDays(5)) },
        leftOut: [],
      },
    });
    expect(await reactivate()).toEqual({
      success: true,
      seatsGone: 0,
      seatsUnknown: false,
    });
    expect(await row()).toMatchObject({
      cancelAtPeriodEnd: false,
      canceledAt: null,
      cancellationReasonAt: null,
    });
    expect(fake.sub(seats).status).toBe("active");
    // Planen er fornyet imens: dialogen og rækken får den nye dato
    fake.sub(base).current_period_end = fake.inDays(50);
    expect((await api.cancellationPreview())?.planEndsAt).toEqual(
      new Date(fake.inDays(50)),
    );
    await api.cancel(reason());
    expect((await row()).currentPeriodEnd).toEqual(new Date(fake.inDays(50)));
    expect(mail).toHaveBeenCalledTimes(2);
    await reactivate();
    expect(fake.sub(seats).status).toBe("active");
  });

  it("dobbelttryk på fortryd giver samme svar og ét skift hos Alunta", async () => {
    await api.cancel(reason());
    fake.writes = [];
    for (const res of await Promise.all([reactivate(), reactivate()])) {
      expect(res).toMatchObject({ seatsGone: 0, seatsUnknown: false });
    }
    expect(fake.writes.sort()).toEqual(
      [`resume:${base}`, `resume:${seats}`].sort(),
    );
  });

  it("en ældre klient uden input genaktiverer kun planen og får det at vide", async () => {
    await api.cancel(reason());
    expect(await api.reactivate(undefined)).toMatchObject({ seatsGone: 3 });
    expect(fake.sub(seats).status).toBe("under_cancellation");
  });

  it("kan pladsernes status ikke læses, genaktiveres kun planen, og det siges", async () => {
    await api.cancel(reason());
    fake.failOnce("list");
    expect(await reactivate()).toMatchObject({ seatsUnknown: true });
    expect((await row()).cancelAtPeriodEnd).toBe(false);
    expect(fake.sub(seats).status).toBe("under_cancellation");
  });

  it("knapperne i en forældet fane rører aldrig planen", async () => {
    await api.stopSeats(org());
    expect(fake.sub(base).status).toBe("active");
    expect(fake.sub(seats).status).toBe("under_cancellation");
    expect((await row()).cancelAtPeriodEnd).toBeFalsy();
    expect(mail).not.toHaveBeenCalled();

    await api.cancel(reason());
    await expect(api.keepSeats(org())).rejects.toMatchObject({
      message: await tr("serverErrors", "subscription.seatsNotResumable"),
    });
    expect(fake.sub(base).status).toBe("under_cancellation");
    for (const call of [api.stopSeats, api.keepSeats]) {
      await expect(call({ organizationId: "en-anden" })).rejects.toThrow();
    }
    await expect(
      api.reactivate({ organizationId: "en-anden", includeSeats: true }),
    ).rejects.toThrow();
  });

  it("kan pladserne ikke genoptages, siges det, og de kan genoptages bagefter", async () => {
    await api.cancel(reason());
    fake.failOnce("resume", seats);
    await expect(reactivate()).rejects.toMatchObject({
      message: await tr("serverErrors", "subscription.reactivateSeatsFailed"),
    });
    expect((await row()).cancelAtPeriodEnd).toBe(false);
    expect(await api.seatAddOns()).toMatchObject({ resumable: 3 });
    await api.keepSeats(org());
    expect(fake.sub(seats).status).toBe("active");
  });

  it("kan pladserne ikke læses igen efter opsigelsen, siges det, og et nyt klik gør den færdig", async () => {
    fake.before("cancel", base, () => fake.failOnce("list"));
    await expect(api.cancel(reason())).rejects.toMatchObject({
      message: await tr("serverErrors", "subscription.stopSeatsFailed"),
    });
    expect((await row()).cancelAtPeriodEnd).toBe(true);
    expect(mail).not.toHaveBeenCalled();
    expect(await api.cancel(reason())).toMatchObject({ success: true });
    expect(mail).toHaveBeenCalledTimes(1);
  });

  it("opsiges planen under en genaktivering, meldes den ikke som genaktiveret", async () => {
    await api.cancel(reason());
    fake.before("resume", seats, () => {
      Object.assign(fake.sub(base), {
        status: "under_cancellation",
        end_date: fake.inDays(5),
      });
    });
    await expect(reactivate()).rejects.toMatchObject({
      message: await tr("serverErrors", "subscription.reactivateFailed"),
    });
    expect((await row()).cancelAtPeriodEnd).toBe(true);
    expect(fake.sub(seats).status).toBe("under_cancellation");
  });

  it("genaktiveres planen, mens fakturaerne hentes efter opsigelsen, står den ikke som opsagt", async () => {
    const listInvoices = fake.api.listInvoices;
    const during = vi
      .spyOn(fake.api, "listInvoices")
      .mockImplementationOnce(async (...args) => {
        await reactivate();
        return listInvoices(...args);
      });
    await api.cancel(reason());
    expect(during).toHaveBeenCalled();
    expect(fake.sub(base).status).toBe("active");
    expect(fake.sub(seats).status).toBe("active");
    expect(await row()).toMatchObject({
      cancelAtPeriodEnd: false,
      canceledAt: null,
      cancellationReasonAt: null,
    });
    expect(mail).not.toHaveBeenCalled();
    // En senere opsigelse bekræftes som normalt
    await api.cancel(reason());
    expect((await row()).cancelAtPeriodEnd).toBe(true);
    expect(mail).toHaveBeenCalledTimes(1);
  });

  it("genoptages pladser uden om appen, gælder kundens gamle opsigelse ikke længere", async () => {
    await api.stopSeats(org());
    expect(await api.seatAddOns()).toMatchObject({ resumable: 3 });
    await fake.api.resume(seats);
    await webhook("resumed", seats);
    // Support opsiger dem igen med samme slutdato
    await fake.api.cancel(seats);
    expect(await api.seatAddOns()).toMatchObject({ resumable: 0 });
    await expect(api.keepSeats(org())).rejects.toThrow();
    expect(fake.sub(seats).status).toBe("under_cancellation");
  });

  it("slutter planen uden om appen, får admin besked, og pladserne opsiges ikke", async () => {
    Object.assign(fake.sub(base), { status: "cancelled", end_date: null });
    await webhook("ended", base);
    expect((await row()).status).toBe("canceled");
    expect(fake.writes).toEqual([]);
    expect(adminCalls("subscription_mismatch")).toHaveLength(1);
    // Kunden kan selv stoppe dem bagefter uden at åbne planen igen
    expect(await api.seatAddOns()).toMatchObject({ renewing: 3 });
    await api.stopSeats(org());
    expect(fake.writes).toEqual([`cancel:${seats}`]);
    expect((await row()).status).toBe("canceled");
    expect(mail).not.toHaveBeenCalled();
  });

  it("der kan ikke købes pladser til en opsagt plan, og opsagte pladser erstattes af et nyt køb", async () => {
    await api.cancel(reason());
    await expect(
      api.purchaseExtraSeats({ totalExtraSeats: 4 }),
    ).rejects.toMatchObject({
      message: await tr("serverErrors", "subscription.extraSeatsPlanCancelled"),
    });
    await reactivate();
    await fake.api.cancel(seats);
    await api.purchaseExtraSeats({ totalExtraSeats: 4 });
    expect(
      vi.mocked(alunta.checkoutSessions.create).mock.lastCall?.[0].metadata,
    ).toMatchObject({ replaces_subscription_uuids: [seats] });
  });

  describe("samme antal pladser betales ikke to gange (#1770)", () => {
    const create = vi.mocked(alunta.checkoutSessions.create);
    const buy = (totalExtraSeats: number) =>
      api.purchaseExtraSeats({ totalExtraSeats });
    /** Kunden betaler den side, der sidst blev åbnet. */
    const pay = (uuid: string) => {
      const page = create.mock.lastCall?.[0];
      const sub = fake.add(uuid, {
        plan: page?.plan_id,
        quantity: page?.quantity,
        paidDays: 30,
        externalId: page?.external_customer_id,
        customer: `cust-${acc.userId}`,
      });
      sub.metadata = page?.metadata ?? null;
    };
    const refused = async (quantity: number) => {
      create.mockClear();
      await expect(buy(quantity)).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: await tr(
          "serverErrors",
          "subscription.extraSeatsAlreadyBought",
        ),
      });
      expect(create).not.toHaveBeenCalled();
    };
    const sold = async (quantity: number) => {
      create.mockClear();
      expect(await buy(quantity)).toEqual({ url: "https://alunta.test/c" });
      expect(create).toHaveBeenCalledTimes(1);
    };

    it.each([
      ["det første køb, før Aluntas besked", false, false],
      ["det første køb, efter Aluntas besked", false, true],
      ["et køb, der erstatter 3, før Aluntas besked", true, false],
      ["et køb, der erstatter 3, efter Aluntas besked", true, true],
    ])("%s", async (_n, hadSeats, delivered) => {
      if (!hadSeats) fake.subs.delete(seats);
      await sold(2);
      const bought = `nye-${acc.userId}`;
      pay(bought);
      if (delivered) {
        await webhook("started", bought);
        if (hadSeats) expect(fake.sub(seats).status).not.toBe("active");
      }
      expect(fake.sub(bought).status).toBe("active");
      await refused(2);
      // Både flere og færre kan stadig købes straks
      await sold(4);
      await sold(1);
    });

    const setRow = (values: Partial<typeof subscriptions.$inferInsert>) =>
      db
        .update(subscriptions)
        .set(values)
        .where(eq(subscriptions.userId, acc.userId));
    /** En gammel række mere i samme organisation, på samme Alunta-kunde. */
    const secondRow = async (linkedTo: string) => {
      const member = await seedMember(acc);
      await db.insert(subscriptions).values({
        userId: member.userId,
        organizationId: acc.orgId,
        billingCycle: "monthly",
        status: "canceled",
        planTier: "team",
        trialEndsAt: new Date(),
        aluntaSubscriptionId: linkedTo,
        aluntaCustomerId: `cust-${acc.userId}`,
      });
    };

    describe.each<[string, () => unknown]>([
      ["rækken har en organisation", () => {}],
      [
        "rækken er fra før organisationen",
        () => setRow({ organizationId: null }),
      ],
      [
        "to rækker i organisationen, pladserne på ejerens bruger-id",
        async () => {
          await secondRow(`gammel-${acc.userId}`);
          fake.sub(seats).external_customer_id = acc.userId;
        },
      ],
      [
        "to rækker i organisationen, pladserne kun på Alunta-kunden",
        async () => {
          await secondRow(`gammel-${acc.userId}`);
          fake.sub(seats).external_customer_id = null;
        },
      ],
      [
        "pladserne er koblet til en anden række i organisationen",
        () => secondRow(seats),
      ],
      [
        "rækken er koblet til pladserne",
        () => setRow({ aluntaSubscriptionId: seats }),
      ],
    ])("%s", (_n, prepare) => {
      beforeEach(async () => {
        await prepare();
      });

      it("samme antal afvises, flere og færre kan købes", async () => {
        await refused(3);
        await sold(4);
        await sold(1);
      });

      it("opsagte og udløbne pladser kan købes igen", async () => {
        await fake.api.cancel(seats);
        await sold(3);
        fake.advance(60);
        expect(fake.sub(seats).status).toBe("cancelled");
        await sold(3);
      });

      it("har et køb erstattet dem, er det købets antal, der tæller", async () => {
        await sold(2);
        pay(`nye-${acc.userId}`);
        await refused(2);
        await sold(3);
      });
    });

    it("åbnes to køb samtidig, spærrer det første betalte for et nyt", async () => {
      fake.subs.delete(seats);
      create.mockClear();
      await Promise.all([buy(2), buy(2)]);
      expect(create).toHaveBeenCalledTimes(2);
      pay(`nye-${acc.userId}`);
      await refused(2);
      await sold(3);
    });

    it("løber to abonnementer med rette, er det summen, der tæller", async () => {
      fake.add("ekstra", {
        quantity: 2,
        externalId: acc.orgId,
        customer: `cust-${acc.userId}`,
      });
      await refused(5);
      await sold(3);
      await sold(2);
    });

    it("opsagte pladser kan købes igen", async () => {
      await fake.api.cancel(seats);
      expect(await api.seatAddOns()).toMatchObject({
        renewing: 0,
        stopping: null,
      });
      await sold(3);
    });

    it("pladser, hvis stop mangler at lande, kan købes igen", async () => {
      await db.insert(verifications).values({
        id: `seat-stop:${seats}`,
        identifier: `seat-stop:${base}`,
        value: `seats-only-resuming:${acc.orgId}`,
        expiresAt: new Date(Date.now() + 36_505 * 86_400_000),
      });
      expect(await api.seatAddOns()).toMatchObject({ stopping: "underway" });
      await sold(3);
    });

    it("en anden organisations pladser spærrer ikke", async () => {
      fake.sub(seats).external_customer_id = "en-anden-organisation";
      await sold(3);
    });

    it("samme antal på en anden pladsplan kan købes", async () => {
      vi.stubEnv("ALUNTA_PLAN_BUSINESS_SEATS", "plan-business-seats");
      Object.assign(fake.sub(seats), {
        plan: { uuid: "plan-business-seats", name: "Plan" },
      });
      await sold(3);
    });

    it("kan det ikke slås op, om pladserne er ved at stoppe, sælges der stadig", async () => {
      const stops = vi
        .spyOn(db.query.verifications, "findMany")
        .mockRejectedValue(new Error("databasen svarer ikke"));
      await sold(3);
      expect(stops).toHaveBeenCalledTimes(1);
      stops.mockRestore();
      await refused(3);
    });
  });

  describe("et køb afløser kun kontoens egne abonnementer", () => {
    const BUSINESS_PLAN = "plan-business-monthly";
    const create = vi.mocked(alunta.checkoutSessions.create);
    const upgrade = () => api.createCheckoutSession({ planTier: "business" });
    const buySeats = () => api.purchaseExtraSeats({ totalExtraSeats: 4 });
    const metadata = () => create.mock.lastCall?.[0].metadata;
    /** Kunden betaler den side, der sidst blev åbnet, og Alunta fortæller det. */
    const pay = async () => {
      const page = create.mock.lastCall?.[0];
      const bought = `købt-${acc.userId}`;
      const sub = fake.add(bought, {
        plan: page?.plan_id,
        quantity: page?.quantity,
        paidDays: 30,
        externalId: page?.external_customer_id,
        customer: `cust-${acc.userId}`,
      });
      sub.metadata = page?.metadata ?? null;
      await webhook("started", bought);
    };
    const cancels = () =>
      fake.writes.filter((w) => w.startsWith("cancel:")).sort();

    beforeEach(() => {
      vi.stubEnv("ALUNTA_PLAN_BUSINESS_MONTHLY", BUSINESS_PLAN);
      create.mockClear();
    });

    describe("to organisationer har samme kunde hos Alunta", () => {
      let other: Account;
      let otherBase: string;
      let otherSeats: string;

      beforeEach(async () => {
        other = await seedAccount();
        otherBase = `base-${other.userId}`;
        otherSeats = `seats-${other.userId}`;
        const customer = `cust-${acc.userId}`;
        await db
          .update(subscriptions)
          .set({
            planTier: "team",
            seatCount: 4,
            maxSeats: 4,
            aluntaSubscriptionId: otherBase,
            aluntaCustomerId: customer,
            aluntaPlanId: BASE_PLAN,
          })
          .where(eq(subscriptions.userId, other.userId));
        fake.add(otherBase, {
          plan: BASE_PLAN,
          externalId: other.orgId,
          customer,
        });
        fake.add(otherSeats, {
          quantity: 2,
          externalId: other.orgId,
          customer,
        });
      });

      const othersUntouched = async () => {
        expect(fake.sub(otherBase).status).toBe("active");
        expect(fake.sub(otherSeats)).toMatchObject({
          status: "active",
          quantity: 2,
        });
        expect(
          await db.query.subscriptions.findFirst({
            where: eq(subscriptions.userId, other.userId),
          }),
        ).toMatchObject({ status: "active", maxSeats: 4 });
      };

      it("en opgradering opsiger ikke den andens plan og pladser", async () => {
        expect(await upgrade()).toEqual({ url: "https://alunta.test/c" });
        expect(metadata()?.replaces_subscription_uuids).toEqual([base, seats]);
        await pay();
        expect(cancels()).toEqual([`cancel:${base}`, `cancel:${seats}`]);
        await othersUntouched();
        expect(adminCalls("subscription_mismatch")).toEqual([]);
      });

      it("et køb af pladser opsiger ikke den andens pladser", async () => {
        expect(await buySeats()).toEqual({ url: "https://alunta.test/c" });
        expect(metadata()?.replaces_subscription_uuids).toEqual([seats]);
        await pay();
        expect(cancels()).toEqual([`cancel:${seats}`]);
        await othersUntouched();
        expect(adminCalls("subscription_mismatch")).toEqual([]);
      });

      it("den andens opsagte pladser følger ikke med opgraderingen", async () => {
        await fake.api.cancel(otherSeats);
        await upgrade();
        expect(metadata()).toMatchObject({
          replaces_subscription_uuids: [base, seats],
        });
        expect(metadata()).not.toHaveProperty("ending_seat_uuids");
      });

      it.each([
        ["en opgradering", () => upgrade(), () => [base, seats]],
        ["et køb af pladser", () => buySeats(), () => [seats]],
      ] as const)(
        "%s går igennem, selv om det er uvist, hvis nogle pladser er, og vi får besked",
        async (_n, buy, replaced) => {
          fake.sub(otherSeats).external_customer_id = null;
          expect(await buy()).toEqual({ url: "https://alunta.test/c" });
          expect(metadata()?.replaces_subscription_uuids).toEqual(replaced());
          const alarms = JSON.stringify(adminCalls("subscription_mismatch"));
          expect(alarms).toContain(otherSeats);
          expect(alarms).not.toContain(otherBase);
          await pay();
          await othersUntouched();
        },
      );

      it("pladser på ejerens bruger-id er også uvisse, når kunden deles", async () => {
        fake.sub(otherSeats).external_customer_id = acc.userId;
        await buySeats();
        expect(metadata()?.replaces_subscription_uuids).toEqual([seats]);
        expect(JSON.stringify(adminCalls("subscription_mismatch"))).toContain(
          otherSeats,
        );
      });

      it.each([null, "en-anden-kunde"])(
        "står kunden som %s på den andens række, er koblingen stadig bevis",
        async (aluntaCustomerId) => {
          await db
            .update(subscriptions)
            .set({ aluntaCustomerId })
            .where(eq(subscriptions.userId, other.userId));
          fake.sub(otherBase).external_customer_id = null;
          fake.sub(otherSeats).external_customer_id = null;
          await upgrade();
          expect(metadata()?.replaces_subscription_uuids).toEqual([
            base,
            seats,
          ]);
          await buySeats();
          expect(metadata()?.replaces_subscription_uuids).toEqual([seats]);
        },
      );

      it("købet venter ikke på beskeden til os", async () => {
        fake.sub(otherSeats).external_customer_id = null;
        admin.mockImplementationOnce(() => new Promise(() => {}));
        expect(await buySeats()).toEqual({ url: "https://alunta.test/c" });
        admin.mockRejectedValueOnce(new Error("Discord svarer ikke"));
        expect(await buySeats()).toEqual({ url: "https://alunta.test/c" });
      });
    });

    describe("kontoens egne afløses stadig, så kunden ikke betaler for begge", () => {
      const replacesBoth = async () => {
        await upgrade();
        expect(metadata()?.replaces_subscription_uuids).toEqual([base, seats]);
        await buySeats();
        expect(metadata()?.replaces_subscription_uuids).toEqual([seats]);
        expect(adminCalls("subscription_mismatch")).toEqual([]);
      };

      it.each([
        ["på organisationens id", () => acc.orgId],
        ["på ejerens bruger-id", () => acc.userId],
        ["kun på Alunta-kunden", () => null],
      ])("pladserne står %s", async (_n, externalId) => {
        fake.sub(seats).external_customer_id = externalId();
        await replacesBoth();
      });

      it("rækken er ældre end organisationen", async () => {
        await db
          .update(subscriptions)
          .set({ organizationId: null })
          .where(eq(subscriptions.userId, acc.userId));
        await replacesBoth();
      });

      it("en anden række i samme organisation er koblet til et gammelt abonnement", async () => {
        const old = `gammel-${acc.userId}`;
        const member = await seedMember(acc);
        await db.insert(subscriptions).values({
          userId: member.userId,
          organizationId: acc.orgId,
          billingCycle: "monthly",
          status: "canceled",
          planTier: "team",
          trialEndsAt: new Date(),
          aluntaSubscriptionId: old,
          aluntaCustomerId: `cust-${acc.userId}`,
        });
        fake.add(old, {
          plan: BASE_PLAN,
          externalId: acc.orgId,
          customer: `cust-${acc.userId}`,
        });
        await upgrade();
        expect(metadata()?.replaces_subscription_uuids).toEqual([
          base,
          seats,
          old,
        ]);
      });
    });
  });

  describe("sporet af opsagte pladser slettes sammen med data", () => {
    const traces = async (uuid = seats) =>
      (
        await db
          .select({ id: verifications.id })
          .from(verifications)
          .where(eq(verifications.id, `seat-stop:${uuid}`))
      ).length;
    const deleteOrg = async () => {
      await webCaller(acc).organization.deleteOrganization({
        organizationId: acc.orgId,
        confirmName: "Enhed Org",
      });
      expect(
        await db.query.organizations.findFirst({
          where: eq(organizations.id, acc.orgId),
        }),
      ).toBeUndefined();
    };
    const deleteAccount = async () => {
      await webCaller(acc).user.deleteAccount({
        confirmEmail: `${acc.userId}@device.test`,
      });
      expect(
        await db.query.users.findFirst({ where: eq(users.id, acc.userId) }),
      ).toBeUndefined();
    };

    describe.each([
      ["organisationen", deleteOrg],
      ["kontoen", deleteAccount],
    ] as const)("%s", (_n, remove) => {
      it("efter en opsigelse, og kun det egne spor", async () => {
        await api.cancel(reason());
        expect(await traces()).toBe(1);
        const other = `anden-${acc.userId}`;
        await db.insert(verifications).values({
          id: `seat-stop:${other}`,
          identifier: `seat-stop:plan-${other}`,
          value: `with-plan:org-${other}`,
          expiresAt: new Date(fake.inDays(5)),
        });
        await remove();
        expect(await traces()).toBe(0);
        expect(await traces(other)).toBe(1);
      });

      it("efter et planskift, hvor rækken har fået et nyt abonnement", async () => {
        await api.cancel(reason());
        await db
          .update(subscriptions)
          .set({ aluntaSubscriptionId: `ny-${base}` })
          .where(eq(subscriptions.userId, acc.userId));
        await remove();
        expect(await traces()).toBe(0);
      });

      it("når pladserne er opsagt, men planen ikke", async () => {
        fake.failOnce("cancel", base);
        await expect(api.cancel(reason())).rejects.toThrow();
        expect(await traces()).toBe(1);
        // Alunta fejler også ved sletningen
        fake.failOnce("cancel", base);
        await remove();
        expect(await traces()).toBe(0);
      });

      it("når planen er opsagt, men pladserne ikke, og der intet spor er", async () => {
        await fake.api.cancel(base);
        fake.failOnce("cancel", seats);
        await expect(api.cancel(reason())).rejects.toThrow();
        expect(await traces()).toBe(0);
        await remove();
        expect(await traces()).toBe(0);
      });
    });
  });
});
