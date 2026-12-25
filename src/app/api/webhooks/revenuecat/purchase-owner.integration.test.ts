/**
 * INTEGRATION: det samme butikskøb dukker op på en anden konto. Hændelserne går
 * gennem webhook-ruten mod en rigtig Postgres med alle indekser og FK'er, og
 * uret stilles til det tidspunkt, hvor hver hændelse bliver leveret.
 *
 * Kører kun med TEST_DATABASE_URL sat (`npm run db:migrate`).
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as schema from "@/lib/db/schema";
import {
  members,
  organizations,
  storeBillingEvents,
  subscriptions,
  users,
} from "@/lib/db/schema";
import {
  connectTestDb,
  isolatedTestDatabase,
  testPostgres,
} from "@/test/test-db";

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  captureException: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@sentry/nextjs", () => ({ captureException: h.captureException }));
vi.mock("@/lib/notifications/admin", () => ({ notifyAdmin: vi.fn() }));
vi.mock("@/lib/store-billing/persist", { spy: true });

import type { AppleVerifier } from "@/lib/store-billing/apple";
import { applyStoreSnapshot } from "@/lib/store-billing/persist";
import { handleAppleNotification } from "@/lib/store-billing/service";
import { POST } from "./route";

const MINUTE = 60_000;
const DAY = 86_400_000;
const T0 = Date.parse("2026-06-01T12:00:00Z");
/** Den første periode slutter her. */
const END = T0 + 30 * DAY;

const STORES = [
  {
    store: "APP_STORE",
    provider: "apple",
    app_id: "ios",
    product_id: "dk.timetrack.app.solo.monthly",
    timewrenProduct: "timewren_solo_monthly",
    prefix: "",
  },
  {
    store: "PLAY_STORE",
    provider: "google",
    app_id: "android",
    product_id: "solo:monthly",
    timewrenProduct: "timewren_solo_monthly:monthly",
    prefix: "play:",
  },
] as const;

type SubscriptionValues = Partial<typeof subscriptions.$inferInsert>;

/** Fast talrække, så en fejlende rækkefølge kan gentages. */
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "RevenueCat: samme køb på en anden konto (integration)",
  () => {
    const testDb = isolatedTestDatabase();
    // Flere forbindelser: samtidige hændelser skal kunne vente på hinanden.
    const pg = testPostgres({ max: 8, database: testDb.name });
    const db = drizzle(pg, { schema });

    beforeAll(async () => {
      await testDb.create();
      await connectTestDb(pg);
      h.db = db;
    });
    afterAll(async () => {
      await pg.end();
      await testDb.drop();
    });
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"], now: T0 });
      h.captureException.mockReset();
      vi.stubEnv("STORE_BILLING_ENABLED", "1");
      for (const brand of ["TIMETRACK", "TIMEWREN"]) {
        vi.stubEnv(`REVENUECAT_${brand}_WEBHOOK_SECRET`, `secret-${brand}`);
        vi.stubEnv(`REVENUECAT_${brand}_IOS_APP_ID`, "ios");
        vi.stubEnv(`REVENUECAT_${brand}_ANDROID_APP_ID`, "android");
      }
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    /** En konto med egen organisation, evt. med en abonnementsrække. */
    async function account(sub?: SubscriptionValues, brand = "timetrack") {
      const id: string = randomUUID();
      const orgId = `org-${id}`;
      await db
        .insert(users)
        .values({ id, email: `${id}@example.test`, name: "Test", brand });
      await db
        .insert(organizations)
        .values({ id: orgId, slug: orgId, name: "Test", brand });
      await join(id, orgId, "owner");
      if (sub)
        await db.insert(subscriptions).values({
          userId: id,
          organizationId: orgId,
          billingCycle: "monthly",
          trialEndsAt: new Date(),
          ...sub,
        });
      return { id, orgId };
    }

    const join = (userId: string, organizationId: string, role: string) =>
      db
        .insert(members)
        .values({ id: randomUUID(), organizationId, userId, role });

    const row = async (userId: string) =>
      (
        await db
          .select()
          .from(subscriptions)
          .where(eq(subscriptions.userId, userId))
      )[0];

    const access = async (userId: string) =>
      (await row(userId))?.status === "active";

    const webPlan = (id: string): SubscriptionValues => ({
      status: "active",
      planTier: "team",
      maxSeats: 5,
      stripeSubscriptionId: `sub-${id}`,
      currentPeriodStart: new Date(T0 - 5 * DAY),
      currentPeriodEnd: new Date(T0 + 360 * DAY),
    });

    /** Kontoens plan: alt andet end butikkens egne kolonner. */
    const planOf = async (userId: string) => {
      const { status, planTier, maxSeats, currentPeriodStart, canceledAt } =
        await row(userId);
      return { status, planTier, maxSeats, currentPeriodStart, canceledAt };
    };

    /** Webplanen har afløst butikskøbet på kontoen og er selv opsagt. */
    const cancelWebPlan = (userId: string, id: string, start: number) =>
      db
        .update(subscriptions)
        .set({
          ...webPlan(id),
          status: "canceled",
          currentPeriodStart: new Date(start),
        })
        .where(eq(subscriptions.userId, userId));

    /** En besked fra Apple selv om en periode på 30 dage fra `start`. */
    async function sendApple(
      tx: string,
      notificationType: string,
      start: number,
      signedDate: number,
      over: Record<string, unknown> = {},
    ) {
      const read = async (value: string) => JSON.parse(value);
      return handleAppleNotification(
        db,
        JSON.stringify({
          notificationUUID: randomUUID(),
          notificationType,
          signedDate,
          data: {
            signedTransactionInfo: JSON.stringify({
              originalTransactionId: tx,
              productId: "dk.timetrack.app.solo.monthly",
              purchaseDate: start,
              expiresDate: start + 30 * DAY,
              environment: "Production",
              ...over,
            }),
          },
        }),
        {
          verifyNotification: read,
          verifyTransaction: read,
          verifyRenewalInfo: read,
        } as unknown as AppleVerifier,
        new Date(),
      );
    }

    /** Udfaldene af de alarmer, der er sendt siden sidst. */
    function alarms(): string[] {
      const sent = h.captureException.mock.calls.map(
        ([error, context]) => context?.extra?.outcome ?? error.message,
      );
      h.captureException.mockClear();
      return sent;
    }

    async function send(event: Record<string, unknown>, brand = "TIMETRACK") {
      const id = event.id ?? randomUUID();
      const response = await POST(
        new Request("http://t/api/webhooks/revenuecat", {
          method: "POST",
          headers: { authorization: `Bearer secret-${brand}` },
          body: JSON.stringify({ event: { ...event, id } }),
        }),
      );
      const saved = await db.query.storeBillingEvents.findFirst({
        where: eq(storeBillingEvents.eventId, `rc:${id}`),
      });
      return { status: response.status, outcome: saved?.outcome, saved };
    }

    describe.each(STORES)("$store", (shop) => {
      const { store, provider, app_id, product_id, prefix } = shop;
      const newTx = () => `GPA.${randomUUID()}`;
      const APPLIED = { status: 204, outcome: "applied" };

      /** En hændelse for en periode på 30 dage fra `start`, sendt `at`. */
      const event = (
        userId: string,
        tx: string,
        type: string,
        start: number,
        at: number,
        over: Record<string, unknown> = {},
      ) => ({
        id: randomUUID(),
        type,
        store,
        app_id,
        product_id,
        environment: "PRODUCTION",
        app_user_id: userId,
        original_transaction_id: tx,
        purchased_at_ms: start,
        expiration_at_ms: start + 30 * DAY,
        event_timestamp_ms: at,
        ...over,
      });
      type Event = ReturnType<typeof event>;

      /** Stil uret til hændelsens tidspunkt (eller `at`), og lever den. */
      function deliver(e: Event, at = e.event_timestamp_ms + 1000) {
        vi.setSystemTime(at);
        return send(e);
      }

      /** A køber ved T0; perioden slutter ved END. */
      async function boughtByA() {
        const tx = newTx();
        const [a, b] = [await account(), await account()];
        expect(
          await deliver(event(a.id, tx, "INITIAL_PURCHASE", T0, T0)),
        ).toMatchObject(APPLIED);
        return { tx, a, b };
      }

      async function expectOwner(owner: string, other: string, tx: string) {
        expect(await row(owner)).toMatchObject({
          status: "active",
          planTier: "solo",
          storeOriginalTransactionId: prefix + tx,
        });
        expect(await row(other)).toMatchObject({
          status: "canceled",
          storeStatus: "expired",
          storeOriginalTransactionId: null,
          storePurchaseToken: null,
        });
      }

      describe.each([
        ["5 minutter", 5 * MINUTE],
        ["30 minutter", 30 * MINUTE],
        ["40 dage", 40 * DAY],
      ])("genkøb på B %s efter udløb", (_, gap) => {
        it.each(["før købet", "efter købet", "aldrig"])(
          "udløbet på A kommer %s",
          async (expiry) => {
            const { tx, a, b } = await boughtByA();
            const start = END + gap;
            const expired = event(a.id, tx, "EXPIRATION", T0, END + 1000);
            if (expiry === "før købet") await deliver(expired);

            expect
              .soft(
                await deliver(
                  event(b.id, tx, "INITIAL_PURCHASE", start, start),
                ),
              )
              .toMatchObject(APPLIED);
            if (expiry === "efter købet")
              expect(await deliver(expired, start + 5 * MINUTE)).toMatchObject({
                status: 204,
                outcome: "past_period",
              });

            await expectOwner(b.id, a.id, tx);
            expect((await row(b.id)).organizationId).toBe(b.orgId);
            expect(alarms()).toEqual([]);
          },
        );
      });

      it("to fornyelser i træk på B: den første flytter købet, den anden fornyer det", async () => {
        const { tx, a, b } = await boughtByA();
        for (const start of [END, END + 30 * DAY]) {
          expect
            .soft(await deliver(event(b.id, tx, "RENEWAL", start, start)))
            .toMatchObject(APPLIED);
          await expectOwner(b.id, a.id, tx);
          expect((await row(b.id)).currentPeriodStart).toEqual(new Date(start));
        }
        expect(alarms()).toEqual([]);
      });

      it.each([
        ["betalingsfejl", "BILLING_ISSUE", null],
        ["udløb efter betalingsfejl", "EXPIRATION", "BILLING_ERROR"],
        ["pause", "EXPIRATION", "SUBSCRIPTION_PAUSED"],
      ])(
        "%s på A og senere betaling på B giver B adgang",
        async (_, type, expiration_reason) => {
          const { tx, a, b } = await boughtByA();
          await deliver(
            event(a.id, tx, type, T0, END + 1000, { expiration_reason }),
          );
          expect(await access(a.id)).toBe(false);

          const start = END + 6 * DAY;
          expect
            .soft(await deliver(event(b.id, tx, "RENEWAL", start, start)))
            .toMatchObject(APPLIED);
          await expectOwner(b.id, a.id, tx);
          expect(alarms()).toEqual([]);
        },
      );

      it("en betalingsfrist på B i en ny periode er et levende køb", async () => {
        const { tx, a, b } = await boughtByA();
        const at = END + 30 * DAY + 1000;
        expect
          .soft(
            await deliver(
              event(b.id, tx, "BILLING_ISSUE", END, at, {
                grace_period_expiration_at_ms: at + 6 * DAY,
              }),
            ),
          )
          .toMatchObject(APPLIED);
        expect(await row(b.id)).toMatchObject({ storeStatus: "grace_period" });
        expect(await access(a.id)).toBe(false);
      });

      it("A kan få købet tilbage med en nyere periode", async () => {
        const { tx, a, b } = await boughtByA();
        const [second, third] = [END + DAY, END + 40 * DAY];
        await deliver(event(b.id, tx, "INITIAL_PURCHASE", second, second));
        expect(
          await deliver(event(a.id, tx, "INITIAL_PURCHASE", third, third)),
        ).toMatchObject(APPLIED);
        await expectOwner(a.id, b.id, tx);
      });

      it("samme eller ældre periode på B ændrer ikke adgangen", async () => {
        const { tx, a, b } = await boughtByA();
        const before = await row(a.id);
        for (const start of [T0, T0 - DAY])
          expect(
            await deliver(
              event(b.id, tx, "CANCELLATION", start, T0 + DAY, {
                cancel_reason: "UNSUBSCRIBE",
              }),
            ),
          ).toMatchObject({ status: 204, outcome: "past_period" });
        // Kun tidspunktet for butikkens seneste besked om købet flytter sig.
        const after = await row(a.id);
        expect(after).toEqual({
          ...before,
          storeLastEventAt: after.storeLastEventAt,
          updatedAt: after.updatedAt,
        });
        expect(await row(b.id)).toBeUndefined();
        expect(alarms()).toEqual([]);
      });

      it("en periode, der får liv igen efter udløb, giver adgang på B", async () => {
        const { tx, a, b } = await boughtByA();
        await deliver(event(a.id, tx, "EXPIRATION", T0, END + 1000));
        expect
          .soft(
            await deliver(
              event(b.id, tx, "SUBSCRIPTION_EXTENDED", T0, END + DAY, {
                expiration_at_ms: END + 10 * DAY,
              }),
            ),
          )
          .toMatchObject(APPLIED);
        await expectOwner(b.id, a.id, tx);
      });

      it("får perioden liv igen på B, før A's udløb når frem, beholder A adgangen", async () => {
        const { tx, a, b } = await boughtByA();
        const longer = { expiration_at_ms: END + 10 * DAY };
        await deliver(
          event(b.id, tx, "SUBSCRIPTION_EXTENDED", T0, END + DAY, longer),
        );
        await deliver(
          event(a.id, tx, "EXPIRATION", T0, END + 1000),
          END + 2 * DAY,
        );
        expect(await access(a.id)).toBe(true);

        // Når forlængelsen slutter på B, mister A adgangen.
        await deliver(
          event(b.id, tx, "EXPIRATION", T0, END + 10 * DAY, longer),
        );
        expect(await access(a.id)).toBe(false);
      });

      it("et refunderet køb får ikke liv af en ældre hændelse på B", async () => {
        const { tx, a, b } = await boughtByA();
        await deliver(
          event(a.id, tx, "CANCELLATION", T0, T0 + 3 * DAY, {
            cancel_reason: "CUSTOMER_SUPPORT",
            expiration_at_ms: T0 + 3 * DAY,
          }),
        );
        expect(await access(a.id)).toBe(false);
        await deliver(
          event(b.id, tx, "UNCANCELLATION", T0, T0 + 2 * DAY),
          T0 + 4 * DAY,
        );
        expect(await access(a.id)).toBe(false);
        expect(await row(b.id)).toBeUndefined();
      });

      it.each([
        ["køb, refundering, omgjort", [0, 1, 2]],
        ["køb, omgjort, refundering", [0, 2, 1]],
        ["refundering, køb, omgjort", [1, 0, 2]],
        ["refundering, omgjort, køb", [1, 2, 0]],
        ["omgjort, køb, refundering", [2, 0, 1]],
        ["omgjort, refundering, køb", [2, 1, 0]],
      ])(
        "A har B's nye periode, og beskederne på B kommer som %s: B får adgang",
        async (_, order) => {
          const { tx, a, b } = await boughtByA();
          const start = END + DAY;
          await deliver(event(a.id, tx, "RENEWAL", start, start));
          const refundedAt = start + 3 * DAY;
          const events = [
            event(b.id, tx, "INITIAL_PURCHASE", start, start),
            event(b.id, tx, "CANCELLATION", start, refundedAt, {
              cancel_reason: "CUSTOMER_SUPPORT",
              expiration_at_ms: refundedAt,
            }),
            event(b.id, tx, "REFUND_REVERSED", start, start + 5 * DAY),
          ];
          for (const [n, index] of order.entries())
            await deliver(events[index], start + 6 * DAY + n * MINUTE);
          expect(await access(b.id)).toBe(true);
          expect(await access(a.id)).toBe(false);
          expect((await row(b.id)).storeLastEventAt).toEqual(
            new Date(start + 5 * DAY),
          );
          expect(alarms()).toEqual([]);
        },
      );

      it("en ny periode på B arver ikke tidspunktet for A's sene udløb", async () => {
        const { tx, a, b } = await boughtByA();
        const start = END + MINUTE;
        await deliver(event(a.id, tx, "EXPIRATION", T0, start + DAY));
        await deliver(
          event(b.id, tx, "INITIAL_PURCHASE", start, start),
          start + DAY + MINUTE,
        );
        expect(await access(b.id)).toBe(true);
        // Refunderet, før A's udløb blev meldt.
        await deliver(
          event(b.id, tx, "CANCELLATION", start, start + 5 * MINUTE, {
            cancel_reason: "CUSTOMER_SUPPORT",
            expiration_at_ms: start + 5 * MINUTE,
          }),
          start + DAY + 2 * MINUTE,
        );
        expect(await access(b.id)).toBe(false);
      });

      describe.each([
        ["udløb, refundering, køb", [0, 1, 2]],
        ["refundering, udløb, køb", [1, 0, 2]],
        ["refundering, køb, udløb", [1, 2, 0]],
        ["udløb, køb, refundering", [0, 2, 1]],
        ["køb, udløb, refundering", [2, 0, 1]],
        ["køb, refundering, udløb", [2, 1, 0]],
      ])(
        "B's nye periode er refunderet, og beskederne kommer som %s",
        (_, order) => {
          it.each(["før", "efter"])(
            "A's udløb er stemplet %s refunderingen: ingen får adgang",
            async (late) => {
              const { tx, a, b } = await boughtByA();
              const start = END + MINUTE;
              const refundedAt = start + 5 * MINUTE;
              const expiredAt = late === "før" ? END + 1000 : start + DAY;
              const events = [
                event(a.id, tx, "EXPIRATION", T0, expiredAt),
                event(b.id, tx, "CANCELLATION", start, refundedAt, {
                  cancel_reason: "CUSTOMER_SUPPORT",
                  expiration_at_ms: refundedAt,
                }),
                event(b.id, tx, "INITIAL_PURCHASE", start, start),
              ];
              const queue = order.map((index) => events[index]);
              let at = start + 2 * DAY;
              // Hver besked to gange i træk, så det hele igen, og til sidst med
              // nye id'er, som RevenueCat ikke har sendt før.
              for (const round of [
                queue.flatMap((x) => [x, x]),
                queue,
                queue.map((x) => ({ ...x, id: randomUUID() })),
              ]) {
                for (const e of round) {
                  at += MINUTE;
                  await deliver(e, at);
                }
                expect.soft(await access(a.id)).toBe(false);
                expect.soft(await access(b.id)).toBe(false);
              }

              // Omgøres refunderingen, får B sin betalte periode.
              await deliver(
                event(b.id, tx, "REFUND_REVERSED", start, start + 3 * DAY),
              );
              expect(await access(b.id)).toBe(true);
              expect(await access(a.id)).toBe(false);
            },
          );
        },
      );

      it("en forlængelse på B følger med på A, og B arver den med købet", async () => {
        const { tx, a, b } = await boughtByA();
        const start = END + DAY;
        await deliver(event(a.id, tx, "RENEWAL", start, start));
        const before = await row(a.id);
        const longer = start + 45 * DAY;
        await deliver(
          event(b.id, tx, "SUBSCRIPTION_EXTENDED", start, start + 2 * DAY, {
            expiration_at_ms: longer,
          }),
        );
        const after = await row(a.id);
        expect.soft(after).toEqual({
          ...before,
          currentPeriodEnd: new Date(longer),
          storeLastEventAt: new Date(start + 2 * DAY),
          updatedAt: after.updatedAt,
        });
        expect(await row(b.id)).toBeUndefined();

        // En ældre besked må ikke forkorte perioden igen.
        await deliver(
          event(b.id, tx, "UNCANCELLATION", start, start + DAY),
          start + 3 * DAY,
        );
        expect
          .soft((await row(a.id)).currentPeriodEnd)
          .toEqual(new Date(longer));

        await deliver(
          event(b.id, tx, "INITIAL_PURCHASE", start, start),
          start + 4 * DAY,
        );
        await expectOwner(b.id, a.id, tx);
        expect((await row(b.id)).currentPeriodEnd).toEqual(new Date(longer));
      });

      it.each([
        ["opsagt på A", ["A"], true],
        ["opsagt på A og genoptaget på A", ["A", "A"], false],
        ["opsagt på A og genoptaget på B", ["A", "B"], false],
        ["ikke opsagt", [], false],
      ])("samme periode flytter til B: %s", async (_, on, cancelled) => {
        const { tx, a, b } = await boughtByA();
        const start = END + DAY;
        await deliver(event(a.id, tx, "RENEWAL", start, start));
        const types = ["CANCELLATION", "UNCANCELLATION"];
        for (const [n, name] of on.entries())
          await deliver(
            event(
              name === "A" ? a.id : b.id,
              tx,
              types[n],
              start,
              start + (n + 1) * DAY,
              n === 0 ? { cancel_reason: "UNSUBSCRIBE" } : {},
            ),
          );
        await deliver(
          event(b.id, tx, "INITIAL_PURCHASE", start, start),
          start + 5 * DAY,
        );
        await expectOwner(b.id, a.id, tx);
        const moved = await row(b.id);
        expect(moved.cancelAtPeriodEnd).toBe(cancelled);
        expect(!!moved.canceledAt).toBe(cancelled);
        expect(moved.currentPeriodEnd).toEqual(new Date(start + 30 * DAY));
      });

      it.each(["A", "B"])(
        "en betalingsfrist meldt på %s følger med, når samme periode flytter til B",
        async (target) => {
          const { tx, a, b } = await boughtByA();
          const start = END + DAY;
          await deliver(event(a.id, tx, "RENEWAL", start, start));
          const grace = start + 36 * DAY;
          await deliver(
            event(
              target === "A" ? a.id : b.id,
              tx,
              "BILLING_ISSUE",
              start,
              start + 29 * DAY,
              { grace_period_expiration_at_ms: grace },
            ),
          );
          const state = {
            status: "active",
            storeStatus: "grace_period",
            currentPeriodEnd: new Date(grace),
          };
          expect(await row(a.id)).toMatchObject(state);
          await deliver(
            event(b.id, tx, "INITIAL_PURCHASE", start, start),
            start + 29 * DAY + MINUTE,
          );
          await expectOwner(b.id, a.id, tx);
          expect(await row(b.id)).toMatchObject(state);
        },
      );

      it("en opsigelse, der er ældre end købet på B, følger ikke med", async () => {
        const { tx, a, b } = await boughtByA();
        const start = END + DAY;
        await deliver(event(a.id, tx, "RENEWAL", start, start));
        await deliver(
          event(a.id, tx, "CANCELLATION", start, start + MINUTE, {
            cancel_reason: "UNSUBSCRIBE",
          }),
        );
        await deliver(
          event(b.id, tx, "INITIAL_PURCHASE", start, start + 2 * MINUTE),
        );
        await expectOwner(b.id, a.id, tx);
        expect((await row(b.id)).cancelAtPeriodEnd).toBe(false);
      });

      it.each([
        ["udløb", "EXPIRATION", { expiration_reason: "UNSUBSCRIBE" }],
        [
          "udløb efter betalingsfejl",
          "EXPIRATION",
          { expiration_reason: "BILLING_ERROR" },
        ],
        ["refundering", "CANCELLATION", { cancel_reason: "CUSTOMER_SUPPORT" }],
      ])("%s på B afslutter samme periode på A", async (_, type, over) => {
        const { tx, a, b } = await boughtByA();
        const { id: subscriptionId } = await row(a.id);
        expect
          .soft(await deliver(event(b.id, tx, type, T0, END + 1000, over)))
          .toMatchObject({ ...APPLIED, saved: { subscriptionId } });
        expect(await access(a.id)).toBe(false);
        expect(await row(b.id)).toBeUndefined();
        expect(alarms()).toEqual([]);
      });

      it("en betalingsfejl på B er ikke endelig og ændrer ingen", async () => {
        const { tx, a, b } = await boughtByA();
        const before = await row(a.id);
        await deliver(event(b.id, tx, "BILLING_ISSUE", T0, END + 1000));
        expect(await row(a.id)).toEqual(before);
        expect(await row(b.id)).toBeUndefined();
      });

      it("et udløb for en ældre periode på B rører ikke A's nye periode", async () => {
        const { tx, a, b } = await boughtByA();
        await deliver(event(a.id, tx, "RENEWAL", END, END));
        const before = await row(a.id);
        await deliver(event(b.id, tx, "EXPIRATION", T0, END + MINUTE));
        expect(await row(a.id)).toEqual(before);
      });

      it("et nyt køb på samme konto vinder over et udløb med senere tidsstempel", async () => {
        const { tx, a } = await boughtByA();
        const start = END + MINUTE;
        await deliver(event(a.id, tx, "EXPIRATION", T0, start + MINUTE));
        expect
          .soft(
            await deliver(
              event(a.id, tx, "RENEWAL", start, start),
              start + 5 * MINUTE,
            ),
          )
          .toMatchObject(APPLIED);
        expect(await access(a.id)).toBe(true);
      });

      it("B's eget udløbne køb med senere tidsstempel spærrer ikke for det nye", async () => {
        const { tx, a, b } = await boughtByA();
        const old = newTx();
        await deliver(event(b.id, old, "INITIAL_PURCHASE", T0, T0));
        const start = END + MINUTE;
        await deliver(event(b.id, old, "EXPIRATION", T0, start + MINUTE));
        expect
          .soft(
            await deliver(
              event(b.id, tx, "INITIAL_PURCHASE", start, start),
              start + 5 * MINUTE,
            ),
          )
          .toMatchObject(APPLIED);
        await expectOwner(b.id, a.id, tx);
      });

      it("har B et andet løbende køb, sendes alarmen, også når hændelsen er forsinket", async () => {
        const { tx, a, b } = await boughtByA();
        const start = END + DAY;
        await deliver(
          event(b.id, newTx(), "INITIAL_PURCHASE", start, start + DAY),
        );
        const before = await row(a.id);
        // En fornyelse: Google kan erstatte et køb med INITIAL_PURCHASE.
        await deliver(
          event(b.id, tx, "RENEWAL", start, start),
          start + 2 * DAY,
        );
        expect(alarms()).toEqual(["different_purchase"]);
        expect(await row(a.id)).toEqual(before);
      });

      it("kan B ikke få købet, beholder A det, og alarmen sendes én gang", async () => {
        const { tx, a, b: crowded } = await boughtByA();
        await join((await account()).id, crowded.orgId, "member");
        const web = await account(webPlan(tx));
        const webBefore = await row(web.id);
        const before = await row(a.id);
        const start = END + DAY;

        for (const [id, outcome] of [
          [web.id, "web_subscription"],
          [crowded.id, "multi_member"],
          ["missing", "unknown_account"],
        ]) {
          const bought = event(id, tx, "INITIAL_PURCHASE", start, start);
          for (let delivery = 0; delivery < 2; delivery++)
            expect
              .soft(await deliver(bought))
              .toMatchObject({ status: 204, outcome });
          expect(alarms()).toEqual([outcome]);
        }
        expect(await row(web.id)).toEqual(webBefore);
        expect(await row(crowded.id)).toBeUndefined();
        expect(await row(a.id)).toEqual(before);
      });

      it("A's webplan røres ikke, når det gamle købs-id frigives", async () => {
        const { tx, a, b } = await boughtByA();
        await deliver(event(a.id, tx, "EXPIRATION", T0, END + 1000));
        // Webplanen er købt på A, efter butikskøbet udløb.
        await db
          .update(subscriptions)
          .set({
            ...webPlan(tx),
            currentPeriodStart: new Date(END + 3 * DAY),
          })
          .where(eq(subscriptions.userId, a.id));
        const before = await row(a.id);

        // Butikkens køb begyndte før webplanens periode.
        const start = END + 2 * DAY;
        expect
          .soft(
            await deliver(
              event(b.id, tx, "INITIAL_PURCHASE", start, start),
              END + 4 * DAY,
            ),
          )
          .toMatchObject(APPLIED);
        const after = await row(a.id);
        expect(after).toEqual({
          ...before,
          storeOriginalTransactionId: null,
          updatedAt: after.updatedAt,
        });
        expect(await access(b.id)).toBe(true);
      });

      it("kan perioden ikke afgøres på grund af A's webplan, sendes alarmen", async () => {
        const { tx, a, b } = await boughtByA();
        await deliver(event(a.id, tx, "EXPIRATION", T0, T0 + 5 * DAY));
        await db
          .update(subscriptions)
          .set(webPlan(tx))
          .where(eq(subscriptions.userId, a.id));
        const before = await row(a.id);
        await deliver(event(b.id, tx, "UNCANCELLATION", T0, T0 + 6 * DAY));
        expect(alarms()).toEqual(["unclear_period"]);
        expect(await row(a.id)).toEqual(before);
        expect(await row(b.id)).toBeUndefined();
      });

      it("et udløb på B ændrer ikke A's webplan", async () => {
        const { tx, a, b } = await boughtByA();
        await deliver(event(a.id, tx, "EXPIRATION", T0, END));
        await db
          .update(subscriptions)
          .set(webPlan(tx))
          .where(eq(subscriptions.userId, a.id));
        const before = await row(a.id);
        await deliver(event(b.id, tx, "EXPIRATION", T0, END + DAY));
        const after = await row(a.id);
        expect(after).toEqual({
          ...before,
          storeLastEventAt: after.storeLastEventAt,
          updatedAt: after.updatedAt,
        });
      });

      describe.each([
        ["aktiv", { status: "active" }],
        ["opsagt", { status: "canceled" }],
      ])("A har en %s webplan i stedet for det udløbne køb", (_, plan) => {
        // Webplanen kan begynde på begge sider af B's nye periode.
        it.each([
          ["før", DAY],
          ["efter", 3 * DAY],
        ])(
          "der begyndte %s B's refunderede periode: planen røres ikke, og ingen får adgang til perioden",
          async (_, webStart) => {
            const { tx, a, b } = await boughtByA();
            await deliver(event(a.id, tx, "EXPIRATION", T0, END + 1000));
            await db
              .update(subscriptions)
              .set({
                ...webPlan(tx),
                ...plan,
                currentPeriodStart: new Date(END + webStart),
              })
              .where(eq(subscriptions.userId, a.id));
            /** Alt andet end butikkens egne kolonner. */
            const planOf = async () => ({
              ...(await row(a.id)),
              storeProductId: null,
              storeStatus: null,
              storeLastEventAt: null,
              storePeriodStart: null,
              updatedAt: null,
            });
            const before = await planOf();
            const start = END + 2 * DAY;
            const refundedAt = start + 2 * DAY;
            await deliver(
              event(b.id, tx, "CANCELLATION", start, refundedAt, {
                cancel_reason: "CUSTOMER_SUPPORT",
                expiration_at_ms: refundedAt,
              }),
            );
            // Samme periodes udløb, stemplet før, samtidig med og efter.
            for (const offset of [-MINUTE, 0, MINUTE])
              await deliver(
                event(b.id, tx, "EXPIRATION", start, refundedAt + offset, {
                  expiration_at_ms: refundedAt,
                }),
                refundedAt + 2 * MINUTE + offset,
              );
            expect.soft(await planOf()).toEqual(before);

            const purchase = event(b.id, tx, "INITIAL_PURCHASE", start, start);
            expect
              .soft(await deliver(purchase, refundedAt + 5 * MINUTE))
              .toMatchObject({ outcome: "unclear_period" });
            expect(await row(b.id)).toBeUndefined();
            expect(await planOf()).toEqual(before);

            // En sen besked om A's gamle periode spærrer ikke for et nyt køb,
            // heller ikke et, der begyndte, før refunderingen blev meldt.
            await deliver(event(b.id, tx, "EXPIRATION", T0, refundedAt + DAY));
            const next = start + DAY;
            expect(
              await deliver(
                event(b.id, tx, "INITIAL_PURCHASE", next, next),
                refundedAt + DAY + MINUTE,
              ),
            ).toMatchObject(APPLIED);
            expect(await access(b.id)).toBe(true);
            expect(await planOf()).toEqual({
              ...before,
              storeOriginalTransactionId: null,
            });
          },
        );
      });

      describe.each([
        ["før", DAY],
        ["efter", 3 * DAY],
      ])("A's opsagte webplan begyndte %s en refunderet periode", (_, web) => {
        const start = END + 2 * DAY;
        const refundedAt = start + 2 * DAY;
        const late = refundedAt + 2 * DAY;

        async function replacedByWeb() {
          const bought = await boughtByA();
          const { tx, a } = bought;
          await deliver(event(a.id, tx, "EXPIRATION", T0, END + 1000));
          await cancelWebPlan(a.id, tx, END + web);
          return { ...bought, before: await planOf(a.id) };
        }
        const refund = (userId: string, tx: string, at = refundedAt) =>
          event(userId, tx, "CANCELLATION", start, at, {
            cancel_reason: "CUSTOMER_SUPPORT",
            expiration_at_ms: at,
          });

        it.each(["A", "B"])(
          "refunderet på %s: ingen rækkefølge giver adgang til perioden",
          async (target) => {
            const names = ["refund", "expired", "old", "bought"] as const;
            const orders = names
              .flatMap((w) =>
                names.flatMap((x) =>
                  names.flatMap((y) => names.map((z) => [w, x, y, z])),
                ),
              )
              .filter(
                (order) =>
                  new Set(order).size === names.length &&
                  // Er købet det første, butikken melder, er det et ægte køb.
                  order.indexOf("bought") >
                    Math.min(order.indexOf("refund"), order.indexOf("expired")),
              );
            expect(orders).toHaveLength(16);
            for (const order of orders) {
              const { tx, a, b, before } = await replacedByWeb();
              const user = target === "A" ? a.id : b.id;
              const events = {
                refund: [refund(user, tx)],
                expired: [
                  event(user, tx, "EXPIRATION", start, refundedAt + MINUTE, {
                    expiration_at_ms: refundedAt,
                  }),
                ],
                // Den gamle periodes udløb, meldt efter refunderingen.
                old: [event(user, tx, "EXPIRATION", T0, refundedAt + DAY)],
                bought: [a.id, b.id].map((id) =>
                  event(id, tx, "INITIAL_PURCHASE", start, start + 5000),
                ),
              };
              let at = late;
              // Alt leveres to gange, anden gang med nye id'er.
              for (const again of [false, true])
                for (const name of order)
                  for (const e of events[name]) {
                    at += MINUTE;
                    const sent = again ? { ...e, id: randomUUID() } : e;
                    expect((await deliver(sent, at)).status).toBe(204);
                    const step = `${order} ${name} ${again}`;
                    expect(await planOf(a.id), step).toEqual(before);
                    expect(await row(b.id), step).toBeUndefined();
                  }
            }
          },
        );

        it.each(["A", "B"])(
          "et nyt køb på %s efter refunderingen giver adgang",
          async (target) => {
            const { tx, a, b } = await replacedByWeb();
            await deliver(refund(b.id, tx));
            // Begyndt, før en sen besked om den gamle periode blev meldt.
            await deliver(event(b.id, tx, "EXPIRATION", T0, late + DAY));
            const user = target === "A" ? a.id : b.id;
            expect(
              await deliver(
                event(user, tx, "INITIAL_PURCHASE", late, late),
                late + 2 * DAY,
              ),
            ).toMatchObject(APPLIED);
            expect(await access(user)).toBe(true);
            expect((await row(user)).currentPeriodStart).toEqual(
              new Date(late),
            );
            expect(alarms()).toEqual([]);
          },
        );

        it.each(["A", "B"])(
          "en omgjort refundering på %s giver A adgang og B alarmen, men ingen adgang, når perioden siden er refunderet igen",
          async (target) => {
            for (const again of [false, true]) {
              const { tx, a, b, before } = await replacedByWeb();
              const user = target === "A" ? a.id : b.id;
              await deliver(refund(user, tx));
              if (again) await deliver(refund(user, tx, late));
              await deliver(
                event(user, tx, "REFUND_REVERSED", start, refundedAt + DAY),
                late + MINUTE,
              );
              if (!again && target === "A")
                expect(await access(a.id)).toBe(true);
              if (again || target === "B")
                expect(await planOf(a.id)).toEqual(before);
              expect(await row(b.id)).toBeUndefined();
              // A har den eller har fået den afvist; B har betalt uden adgang.
              expect(alarms()).toEqual(
                target === "B" ? ["unclear_period"] : [],
              );
            }
          },
        );

        it("er butikkens periode ukendt (Googles egne beskeder nævner den ikke), giver den refunderede heller ikke adgang", async () => {
          const { tx, a, b, before } = await replacedByWeb();
          await db
            .update(subscriptions)
            .set({
              storePeriodStart: null,
              storeProductId: null,
              // Den gamle periodes udløb blev meldt efter den nye begyndte.
              storeLastEventAt: new Date(start + DAY),
            })
            .where(eq(subscriptions.userId, a.id));
          await deliver(refund(b.id, tx));
          for (const id of [a.id, b.id])
            await deliver(
              event(id, tx, "INITIAL_PURCHASE", start, start + 5000),
              late,
            );
          expect(await planOf(a.id)).toEqual(before);
          expect(await row(b.id)).toBeUndefined();
        });

        it.each(["CANCELLATION", "EXPIRATION"])(
          "%s på A, mens webplanen er aktiv, huskes, når planen siden opsiges",
          async (type) => {
            const { tx, a, b, before } = await replacedByWeb();
            const setStatus = (status: "active" | "canceled") =>
              db
                .update(subscriptions)
                .set({ status })
                .where(eq(subscriptions.userId, a.id));
            await setStatus("active");
            const plan = await planOf(a.id);
            await deliver({ ...refund(a.id, tx), type });
            expect(await planOf(a.id)).toEqual(plan);
            expect(alarms()).toEqual([]);

            await setStatus("canceled");
            for (const id of [a.id, b.id])
              await deliver(
                event(id, tx, "INITIAL_PURCHASE", start, start + 5000),
                late,
              );
            expect(await planOf(a.id)).toEqual(before);
            expect(await row(b.id)).toBeUndefined();

            // Et nyt køb giver stadig adgang.
            expect(
              await deliver(event(a.id, tx, "INITIAL_PURCHASE", late, late)),
            ).toMatchObject(APPLIED);
            expect(await access(a.id)).toBe(true);
          },
        );

        describe("butikkens periode er ukendt, og dens sidste besked er ældre end perioden", () => {
          async function unknownPeriod(status: "active" | "canceled") {
            const bought = await replacedByWeb();
            const { a } = bought;
            await db
              .update(subscriptions)
              .set({ status, storePeriodStart: null })
              .where(eq(subscriptions.userId, a.id));
            return { ...bought, before: await planOf(a.id) };
          }

          it.each([
            ["CANCELLATION", "active"],
            ["CANCELLATION", "canceled"],
            ["EXPIRATION", "active"],
            ["EXPIRATION", "canceled"],
          ] as const)(
            "%s på A huskes (webplanen er %s), og B får ikke adgang til perioden",
            async (type, status) => {
              const { tx, a, b, before } = await unknownPeriod(status);
              const ended = { ...refund(a.id, tx), type };
              expect.soft(await deliver(ended)).toMatchObject(APPLIED);
              // Gentaget: som en ny hændelse om det samme.
              await deliver({ ...ended, id: randomUUID() });
              expect
                .soft((await row(a.id)).storePeriodStart)
                .toEqual(new Date(start));
              await deliver(
                event(b.id, tx, "INITIAL_PURCHASE", start, start + 5000),
                late,
              );
              expect(await row(b.id)).toBeUndefined();
              expect(await planOf(a.id)).toEqual(before);
            },
          );

          it("et forsinket køb på A giver adgang, når webplanen er opsagt", async () => {
            const { tx, a } = await unknownPeriod("canceled");
            const bought = event(a.id, tx, "INITIAL_PURCHASE", start, start);
            expect(await deliver(bought, late)).toMatchObject(APPLIED);
            expect(await access(a.id)).toBe(true);
          });

          it("en besked om den gamle periode afvises stadig", async () => {
            const { tx, a, before } = await unknownPeriod("canceled");
            const old = event(a.id, tx, "EXPIRATION", T0, late);
            expect((await deliver(old)).outcome).toBe("past_period");
            expect(await planOf(a.id)).toEqual(before);
          });
        });

        it("en betalingsfejl i en ny periode på A rører ikke webplanen", async () => {
          const { tx, a, before } = await replacedByWeb();
          await deliver(
            event(a.id, tx, "BILLING_ISSUE", start, start + 31 * DAY),
          );
          expect(await planOf(a.id)).toEqual(before);
        });
      });

      it("et køb flytter aldrig mellem TimeTrack og TimeWren", async () => {
        const { tx, a } = await boughtByA();
        vi.stubEnv("MULTIBRAND_ENABLED", "1");
        vi.stubEnv("TIMEWREN_APP_ENABLED", "1");
        const b = await account(undefined, "timewren");
        const before = await row(a.id);
        const start = END + DAY;
        const product = { product_id: shop.timewrenProduct };

        vi.setSystemTime(start + 1000);
        expect
          .soft(
            await send(
              event(b.id, tx, "INITIAL_PURCHASE", start, start, product),
              "TIMEWREN",
            ),
          )
          .toMatchObject({ status: 204, outcome: "other_brand" });
        expect.soft(alarms()).toEqual(["other_brand"]);
        await send(
          event(b.id, tx, "EXPIRATION", T0, start, product),
          "TIMEWREN",
        );
        expect(alarms()).toEqual([]);
        expect(await row(a.id)).toEqual(before);
        expect(await row(b.id)).toBeUndefined();
      });

      it("et testkøb frigiver ikke et rigtigt køb", async () => {
        const { tx, a, b } = await boughtByA();
        vi.stubEnv("REVENUECAT_ALLOW_SANDBOX", "1");
        const before = await row(a.id);
        const start = END + DAY;
        expect
          .soft(
            await deliver(
              event(b.id, tx, "INITIAL_PURCHASE", start, start, {
                environment: "SANDBOX",
              }),
            ),
          )
          .toMatchObject({ status: 204, outcome: "other_environment" });
        expect(await row(a.id)).toEqual(before);
        expect(await row(b.id)).toBeUndefined();
      });

      it("et testkøb med kontoens eget købs-id sender alarmen", async () => {
        const { tx, a } = await boughtByA();
        vi.stubEnv("REVENUECAT_ALLOW_SANDBOX", "1");
        const before = await row(a.id);
        expect(
          await deliver(
            event(a.id, tx, "RENEWAL", END, END, { environment: "SANDBOX" }),
          ),
        ).toMatchObject({ status: 204, outcome: "other_environment" });
        expect(alarms()).toEqual(["other_environment"]);
        expect(await row(a.id)).toEqual(before);
      });

      it("kan købet ikke skrives på B, beholder A det, og RevenueCat prøver igen", async () => {
        const { tx, a, b } = await boughtByA();
        const before = await row(a.id);
        const start = END + DAY;
        const bought = event(b.id, tx, "INITIAL_PURCHASE", start, start);
        vi.mocked(applyStoreSnapshot).mockImplementationOnce(
          async (_db, current) => ({
            row: current,
            applied: false,
            outcome: "stale",
          }),
        );
        expect(await deliver(bought)).toMatchObject({
          status: 503,
          outcome: undefined,
        });
        expect(await row(a.id)).toEqual(before);
        expect(await row(b.id)).toBeUndefined();

        expect(await deliver(bought)).toMatchObject(APPLIED);
        await expectOwner(b.id, a.id, tx);
      });

      it("TRANSFER giver og fjerner intet, men gemmes", async () => {
        const { a, b } = await boughtByA();
        const before = await row(a.id);
        const result = await send({
          type: "TRANSFER",
          store,
          environment: "PRODUCTION",
          event_timestamp_ms: T0,
          transferred_from: [a.id],
          transferred_to: [b.id],
        });
        expect.soft(result.status).toBe(204);
        expect(await row(a.id)).toEqual(before);
        expect(await row(b.id)).toBeUndefined();
        expect(result.saved).toMatchObject({
          provider,
          notificationType: "TRANSFER",
          outcome: "transfer_ignored",
          subscriptionId: before.id,
        });
      });

      it("samtidige køb af samme periode på to konti: præcis én får adgang", async () => {
        for (let round = 0; round < 5; round++) {
          const { tx, a, b } = await boughtByA();
          const c = await account();
          const start = END + DAY;
          vi.setSystemTime(start + 1000);
          const results = await Promise.all(
            [b, c].map((x) =>
              send(event(x.id, tx, "INITIAL_PURCHASE", start, start)),
            ),
          );
          expect(results.map((r) => r.status)).toEqual([204, 204]);
          const has = await Promise.all([a, b, c].map((x) => access(x.id)));
          expect(has.filter(Boolean)).toHaveLength(1);
        }
      });

      it("samtidigt udløb på A og køb på B giver B adgang", async () => {
        for (let round = 0; round < 5; round++) {
          const { tx, a, b } = await boughtByA();
          const start = END + 5 * MINUTE;
          vi.setSystemTime(start + 1000);
          const results = await Promise.all([
            send(event(a.id, tx, "EXPIRATION", T0, END + 1000)),
            send(event(b.id, tx, "INITIAL_PURCHASE", start, start)),
          ]);
          expect(results.map((r) => r.status)).toEqual([204, 204]);
          await expectOwner(b.id, a.id, tx);
        }
      });

      it("to konti, der bytter køb samtidig, låser ikke hinanden", async () => {
        for (let round = 0; round < 10; round++) {
          const [x, y] = [newTx(), newTx()];
          const [a, b] = [await account(), await account()];
          for (const [id, tx] of [
            [a.id, x],
            [b.id, y],
          ]) {
            await deliver(event(id, tx, "INITIAL_PURCHASE", T0, T0));
            await deliver(event(id, tx, "EXPIRATION", T0, END));
          }
          const start = END + DAY;
          vi.setSystemTime(start + 1000);
          expect(
            await Promise.all([
              send(event(b.id, x, "INITIAL_PURCHASE", start, start)),
              send(event(a.id, y, "INITIAL_PURCHASE", start, start)),
            ]),
          ).toMatchObject([APPLIED, APPLIED]);
          expect(await access(a.id)).toBe(true);
          expect(await access(b.id)).toBe(true);
        }
      });

      /**
       * Et tilfældigt forløb, som butikken og RevenueCat kan lave det: hver
       * periode hører til én konto, og købet skifter kun konto, når den
       * forrige periode er slut.
       */
      function history(rnd: () => number, ids: string[], tx: string): Event[] {
        const pick = <T>(list: T[]) => list[Math.floor(rnd() * list.length)];
        const events: Event[] = [];
        let start = T0;
        let owner = ids[0];
        const add = (
          type: string,
          at: number,
          over?: Record<string, unknown>,
        ) => events.push(event(owner, tx, type, start, at, over));

        const periods = 2 + Math.floor(rnd() * 3);
        for (let n = 1; n <= periods; n++) {
          const end = start + 30 * DAY;
          add(n === 1 ? "INITIAL_PURCHASE" : "RENEWAL", start);
          if (rnd() < 0.3) {
            add("CANCELLATION", start + 5 * DAY, {
              cancel_reason: "UNSUBSCRIBE",
            });
            if (rnd() < 0.5) add("UNCANCELLATION", start + 6 * DAY);
          }
          // Refundering, som kan blive omgjort, evt. efter købet er flyttet.
          // Ikke i den første periode: kender ingen konto købet endnu, gemmes
          // en refundering, der kommer før købet, ikke.
          if (n > 1 && rnd() < 0.3) {
            const at = start + DAY;
            add("CANCELLATION", at, {
              cancel_reason: "CUSTOMER_SUPPORT",
              expiration_at_ms: at,
            });
            if (rnd() < 0.5) {
              if (rnd() < 0.5) owner = pick(ids);
              add("REFUND_REVERSED", at + DAY);
            }
          }
          if (n === periods) break;
          const ending = pick(["renewed", "expired", "billing", "late"]);
          if (ending === "renewed") {
            start = end;
            continue;
          }
          const gap = pick([5 * MINUTE, 30 * MINUTE, 3 * DAY, 40 * DAY]);
          // Et sent udløb har et tidsstempel efter det næste køb.
          const at = ending === "late" ? end + gap + MINUTE : end + 1000;
          if (ending === "billing") add("BILLING_ISSUE", at);
          // Købet kan være flyttet, allerede når udløbet meldes.
          const next = pick(ids);
          if (rnd() < 0.3) owner = next;
          add("EXPIRATION", at, {
            expiration_reason:
              ending === "billing" ? "BILLING_ERROR" : "UNSUBSCRIBE",
          });
          owner = next;
          start = end + gap;
        }
        return events;
      }

      it.each(Array.from({ length: 25 }, (_, i) => i + 1))(
        "tilfældig rækkefølge %i: højst én har adgang, og et levende køb giver adgang eller alarm",
        async (seed) => {
          const rnd = random(seed);
          /** Den sidste konto kan aldrig få købet: den har en webplan. */
          const setup = async () => {
            const accounts = [
              await account(),
              await account(),
              await account(webPlan(randomUUID())),
            ];
            return accounts.map((x) => x.id);
          };
          const run = async (
            [a, b, web]: string[],
            queue: { e: Event; at: number }[],
          ) => {
            const webBefore = await row(web);
            const holders = async () => [await access(a), await access(b)];
            for (const { e, at } of queue) {
              const step = `seed ${seed}: ${e.type} ${new Date(at).toISOString()}`;
              expect((await deliver(e, at)).status, step).toBe(204);
              const alarmed = alarms().length > 0;
              const has = (await holders()).filter(Boolean).length;
              expect(has, step).toBeLessThan(2);
              const sofar = queue.slice(
                0,
                queue.findIndex((x) => x.at === at),
              );
              const isLive = (x: Event) =>
                x.expiration_at_ms > at && x.type !== "EXPIRATION";
              // Gentaget (alarmen er sendt første gang), eller allerede
              // meldt slut af en senere hændelse.
              const settled = sofar.some(
                ({ e: x }) =>
                  x.id === e.id ||
                  (!isLive(x) &&
                    (x.purchased_at_ms > e.purchased_at_ms ||
                      (x.purchased_at_ms === e.purchased_at_ms &&
                        x.event_timestamp_ms >= e.event_timestamp_ms))),
              );
              if (isLive(e) && !settled)
                expect(alarmed || has === 1, step).toBe(true);
              expect(await row(web), step).toEqual(webBefore);
            }
            return holders();
          };

          const [first, second] = [await setup(), await setup()];
          const events = history(rnd, first, newTx());
          const expected = await run(
            first,
            events
              .map((e) => ({ e, at: e.event_timestamp_ms + 1000 }))
              .sort((x, y) => x.at - y.at),
          );

          // Samme forløb på nye konti: forsinket op til to døgn og gentaget.
          const tx = newTx();
          const queue = events
            .flatMap((e) => {
              const copy = {
                ...e,
                id: randomUUID(),
                app_user_id: second[first.indexOf(e.app_user_id)],
                original_transaction_id: tx,
              };
              return Array.from({ length: rnd() < 0.4 ? 2 : 1 }, () => ({
                e: copy,
                at: Math.floor(e.event_timestamp_ms + 1000 + rnd() * 2 * DAY),
              }));
            })
            .sort((x, y) => x.at - y.at);
          const result = await run(second, queue);
          // En omgjort refundering kan nå frem før refunderingen. Så beholder
          // den gamle konto perioden, men adgangen er der stadig.
          if (events.some((e) => e.type === "REFUND_REVERSED"))
            expect(result.some(Boolean), `seed ${seed}`).toBe(
              expected.some(Boolean),
            );
          else expect(result, `seed ${seed}`).toEqual(expected);
        },
      );
    });

    describe("Apples egen besked", () => {
      const APPLE = "dk.timetrack.app.solo.monthly";
      const appleEvent = (
        userId: string,
        tx: string,
        type: string,
        start: number,
        at: number,
        over: Record<string, unknown> = {},
      ) => ({
        type,
        store: "APP_STORE",
        app_id: "ios",
        product_id: APPLE,
        environment: "PRODUCTION",
        app_user_id: userId,
        original_transaction_id: tx,
        purchased_at_ms: start,
        expiration_at_ms: start + 30 * DAY,
        event_timestamp_ms: at,
        ...over,
      });
      const refund = (userId: string, tx: string, start: number, at: number) =>
        appleEvent(userId, tx, "CANCELLATION", start, at, {
          cancel_reason: "CUSTOMER_SUPPORT",
          expiration_at_ms: at,
        });

      /**
       * A har købt ved T0. Et køb gennem RevenueCat har ingen konto i Apples
       * egen besked, så den nye periode rammer den række, der har købs-id'et.
       */
      async function renewedByApple(purchaseDate: number) {
        const tx: string = randomUUID();
        const [a, b] = [await account(), await account()];
        await send(appleEvent(a.id, tx, "INITIAL_PURCHASE", T0, T0));
        vi.setSystemTime(purchaseDate + 1000);
        await sendApple(tx, "SUBSCRIBED", purchaseDate, purchaseDate + 100);
        expect((await row(a.id)).currentPeriodStart).toEqual(
          new Date(purchaseDate),
        );
        return { tx, a, b };
      }
      const start = END + DAY;

      it("må ikke holde B's nye køb på A", async () => {
        const { tx, a, b } = await renewedByApple(start + 400);
        await send(appleEvent(b.id, tx, "INITIAL_PURCHASE", start, start));
        expect(await access(b.id)).toBe(true);
        expect(await access(a.id)).toBe(false);
      });

      it.each(["A", "B"])(
        "en refundering på %s afslutter perioden, også når tidspunktet er afrundet",
        async (target) => {
          const { tx, a, b } = await renewedByApple(start + 400);
          const at = start + 3 * DAY;
          vi.setSystemTime(at + 1000);
          await send(refund(target === "A" ? a.id : b.id, tx, start, at));
          expect(await access(a.id)).toBe(false);
          expect(await row(b.id)).toBeUndefined();
        },
      );

      it.each([
        ["Apple senere", start + 1200, start + 900],
        ["RevenueCat senere", start + 900, start + 1200],
      ])(
        "tidspunkter på hver sin side af et sekundskift er samme periode (%s)",
        async (_, apple, revenueCat) => {
          const at = start + 3 * DAY;
          for (const target of ["A", "B"]) {
            vi.setSystemTime(T0);
            const { tx, a, b } = await renewedByApple(apple);
            vi.setSystemTime(at + 1000);
            await send(
              refund(target === "A" ? a.id : b.id, tx, revenueCat, at),
            );
            expect.soft(await access(a.id)).toBe(false);
            await send(appleEvent(b.id, tx, "RENEWAL", revenueCat, revenueCat));
            expect.soft(await access(a.id)).toBe(false);
            expect.soft(await row(b.id)).toBeUndefined();
          }
          vi.setSystemTime(T0);
          const { tx, a, b } = await renewedByApple(apple);
          await send(
            appleEvent(b.id, tx, "INITIAL_PURCHASE", revenueCat, revenueCat),
          );
          expect(await access(b.id)).toBe(true);
          expect(await access(a.id)).toBe(false);
        },
      );

      describe.each([
        ["før", DAY],
        ["efter", 3 * DAY],
      ])("A's opsagte webplan begyndte %s B's periode", (_, web) => {
        const period = END + 2 * DAY;
        const refundedAt = period + 2 * DAY;
        const late = refundedAt + 2 * DAY;

        async function replacedByWeb(expiredAt = END + 1000) {
          const tx: string = randomUUID();
          const [a, b] = [await account(), await account()];
          await send(appleEvent(a.id, tx, "INITIAL_PURCHASE", T0, T0));
          vi.setSystemTime(END + 2000);
          await send(appleEvent(a.id, tx, "EXPIRATION", T0, expiredAt));
          await cancelWebPlan(a.id, tx, END + web);
          vi.setSystemTime(late);
          return { tx, a, b, before: await planOf(a.id) };
        }

        it.each([
          ["RevenueCat", 0],
          ["RevenueCat", 400],
          ["RevenueCat", -400],
          ["Apple", 0],
        ])(
          "refunderet via %s: Apples forsinkede købsbesked (%i ms afrundet) giver ingen adgang",
          async (source, rounding) => {
            const { tx, a, b, before } = await replacedByWeb();
            const old = appleEvent(
              b.id,
              tx,
              "EXPIRATION",
              T0,
              refundedAt + DAY,
            );
            // Den gamle periodes udløb kan være meldt senere og nå frem først.
            await send(old);
            if (source === "Apple")
              await sendApple(tx, "REFUND", period, refundedAt, {
                revocationDate: refundedAt,
              });
            else await send(refund(b.id, tx, period, refundedAt));
            const bought = () =>
              sendApple(
                tx,
                "SUBSCRIBED",
                period + rounding,
                period + rounding + 5000,
              );
            for (let delivery = 0; delivery < 2; delivery++) {
              expect.soft((await bought()).outcome).not.toBe("applied");
              expect.soft(await planOf(a.id)).toEqual(before);
              await send(old);
            }
            await send(
              appleEvent(b.id, tx, "INITIAL_PURCHASE", period, period + 5000),
            );
            expect(await planOf(a.id)).toEqual(before);
            expect(await row(b.id)).toBeUndefined();
          },
        );

        // Butikkens sidste besked er meldt efter det nye køb: tidsstemplet må
        // ikke spærre for det.
        it.each(["refunderingen", "det gamle udløb"])(
          "en ny periode giver adgang, også når %s er meldt senere",
          async (reported) => {
            const refunded = reported === "refunderingen";
            const { tx, a, b } = await replacedByWeb(
              refunded ? undefined : late + DAY,
            );
            vi.setSystemTime(late + 2 * DAY);
            if (refunded) await send(refund(b.id, tx, period, late + DAY));
            expect((await row(a.id)).storeLastEventAt).toEqual(
              new Date(late + DAY),
            );
            expect(
              await sendApple(tx, "SUBSCRIBED", late, late + 5000),
            ).toMatchObject({ outcome: "applied" });
            expect(await access(a.id)).toBe(true);
            expect((await row(a.id)).currentPeriodStart).toEqual(
              new Date(late),
            );
          },
        );

        it.each([
          ["samme periode", 0],
          ["en nyere periode", 2 * DAY],
        ])(
          "refunderingen gemmes, mens Apples købsbesked om %s behandles",
          async (_, later) => {
            const { tx, a, b, before } = await replacedByWeb();
            const actual = await vi.importActual<
              typeof import("@/lib/store-billing/persist")
            >("@/lib/store-billing/persist");
            // Rækken er læst; refunderingen når at blive gemt før skrivningen.
            vi.mocked(applyStoreSnapshot).mockImplementationOnce(
              async (...args) => {
                await send(refund(b.id, tx, period, refundedAt));
                return actual.applyStoreSnapshot(...args);
              },
            );
            const bought = period + later;
            const { outcome } = await sendApple(
              tx,
              "SUBSCRIBED",
              bought,
              bought + 5000,
            );
            expect(outcome).toBe(later ? "applied" : "stale");
            if (later) expect(await access(a.id)).toBe(true);
            else expect(await planOf(a.id)).toEqual(before);
          },
        );

        it("købet gemmes, mens Apples refundering af samme periode behandles: adgangen slutter", async () => {
          const { tx, a } = await replacedByWeb();
          const actual = await vi.importActual<
            typeof import("@/lib/store-billing/persist")
          >("@/lib/store-billing/persist");
          vi.mocked(applyStoreSnapshot).mockImplementationOnce(
            async (...args) => {
              await sendApple(tx, "SUBSCRIBED", period, period + 5000);
              expect(await access(a.id)).toBe(true);
              return actual.applyStoreSnapshot(...args);
            },
          );
          await sendApple(tx, "REFUND", period, refundedAt, {
            revocationDate: refundedAt,
          });
          expect(await row(a.id)).toMatchObject({
            status: "canceled",
            storeStatus: "revoked",
            storePeriodStart: new Date(period),
          });
        });

        it("en omgjort refundering giver adgang", async () => {
          const { tx, a, b } = await replacedByWeb();
          await send(refund(b.id, tx, period, refundedAt));
          await sendApple(tx, "REFUND_REVERSED", period, late);
          expect(await access(a.id)).toBe(true);
        });
      });

      it.each(["A", "B"])(
        "uden webplan: Apples refundering kommer først, og en omgjort refundering på %s giver adgang",
        async (target) => {
          const tx: string = randomUUID();
          const [a, b] = [await account(), await account()];
          await send(appleEvent(a.id, tx, "INITIAL_PURCHASE", T0, T0));
          const at = start + 3 * DAY;
          vi.setSystemTime(at + 1000);
          await send(appleEvent(a.id, tx, "EXPIRATION", T0, END + 1000));
          await sendApple(tx, "REFUND", start, at, { revocationDate: at });
          await send(appleEvent(b.id, tx, "INITIAL_PURCHASE", start, start));
          expect(await access(a.id)).toBe(false);
          expect(await row(b.id)).toBeUndefined();

          const user = target === "A" ? a : b;
          vi.setSystemTime(at + DAY + 1000);
          await send(
            appleEvent(user.id, tx, "REFUND_REVERSED", start, at + DAY),
          );
          expect(await access(user.id)).toBe(true);
          expect(alarms()).toEqual([]);
        },
      );

      describe("uden webplan: refunderingen af P1 er signeret efter fornyelsen P2", () => {
        const [p1, p2, p3] = [T0, END, END + 30 * DAY];
        const refundedAt = p2 + 2 * DAY;

        async function bought() {
          const tx: string = randomUUID();
          const a = await account();
          vi.setSystemTime(p1 + 1000);
          await send(appleEvent(a.id, tx, "INITIAL_PURCHASE", p1, p1));
          vi.setSystemTime(refundedAt + 1000);
          return {
            tx,
            a,
            refund: (start = p1, at = refundedAt) =>
              sendApple(tx, "REFUND", start, at, { revocationDate: at }),
            renew: (start = p2) =>
              sendApple(tx, "DID_RENEW", start, start + 5000),
          };
        }

        /** Gem `during`, efter den næste besked har læst rækken. */
        async function whileHandling(during: () => Promise<unknown>) {
          const actual = await vi.importActual<
            typeof import("@/lib/store-billing/persist")
          >("@/lib/store-billing/persist");
          vi.mocked(applyStoreSnapshot).mockImplementationOnce(
            async (...args) => {
              await during();
              return actual.applyStoreSnapshot(...args);
            },
          );
        }

        const expectPeriod = async (
          userId: string,
          start: number,
          status: string,
        ) =>
          expect(await row(userId)).toMatchObject({
            status,
            currentPeriodStart: new Date(start),
            storePeriodStart: new Date(start),
          });

        it.each([
          ["refunderingen først", ["refund", "renew"]],
          ["fornyelsen først", ["renew", "refund"]],
        ] as const)("%s: P2 giver adgang, også gentaget", async (_, order) => {
          const messages = await bought();
          for (const name of [...order, ...order]) await messages[name]();
          await expectPeriod(messages.a.id, p2, "active");
        });

        it("en betalingsfejl i P1 meldt efter fornyelsen spærrer heller ikke", async () => {
          const { tx, a, renew } = await bought();
          await send(
            appleEvent(a.id, tx, "BILLING_ISSUE", p1, refundedAt, {
              expiration_at_ms: p2,
            }),
          );
          expect((await row(a.id)).storeStatus).toBe("billing_retry");
          expect((await renew()).outcome).toBe("applied");
          await expectPeriod(a.id, p2, "active");
        });

        it("en refunderet P2 huskes, når P1's udløb er meldt senere", async () => {
          const { tx, a, refund, renew } = await bought();
          await sendApple(tx, "EXPIRED", p1, refundedAt + DAY);
          await refund(p2);
          await renew();
          await expectPeriod(a.id, p2, "canceled");
        });

        it("samtidig leveret: P2 giver altid adgang", async () => {
          for (let round = 0; round < 10; round++) {
            const { a, refund, renew } = await bought();
            await Promise.all(
              round % 2 ? [refund(), renew()] : [renew(), refund()],
            );
            await expectPeriod(a.id, p2, "active");
          }
        });

        it("P1's refundering gemmes, mens P2 behandles: P2 giver adgang", async () => {
          const { a, refund, renew } = await bought();
          await whileHandling(refund);
          expect((await renew()).outcome).toBe("applied");
          await expectPeriod(a.id, p2, "active");
        });

        it("P2 gemmes, mens P1's refundering behandles: P2 beholder adgangen", async () => {
          const { a, refund, renew } = await bought();
          await whileHandling(renew);
          expect((await refund()).outcome).toBe("stale");
          await expectPeriod(a.id, p2, "active");
        });

        it.each([
          ["refunderingen af P2", "canceled", p2],
          ["fornyelsen P3", "active", p3],
        ])(
          "%s gemmes, mens P2 behandles, og overskrives ikke",
          async (_, status, start) => {
            const { a, refund, renew } = await bought();
            await refund();
            await whileHandling(() =>
              start === p2 ? refund(p2, p2 + DAY) : renew(p3),
            );
            expect((await renew()).outcome).toBe("stale");
            await expectPeriod(a.id, start, status);
          },
        );

        // Beskeden er nyere end den, der bliver gemt imens, og må ikke gå tabt.
        describe.each([
          ["løber", false],
          ["er refunderet", true],
        ])("P1 %s, og fornyelsen P2 gemmes imens", (_, ended) => {
          it.each([
            ["refunderingen af P2", "REFUND", p2],
            ["udløbet af P2", "EXPIRED", p2],
            ["refunderingen af P3", "REFUND", p3],
          ])("%s afslutter adgangen", async (_, type, start) => {
            const { tx, a, refund, renew } = await bought();
            if (ended) await refund();
            const at = start + 3 * DAY;
            vi.setSystemTime(at + 1000);
            await whileHandling(async () => {
              // P2 løber stadig, når fornyelsen bliver gemt.
              vi.setSystemTime(p2 + 3 * DAY);
              await renew();
              expect(await access(a.id)).toBe(true);
              vi.setSystemTime(at + 1000);
            });
            await sendApple(tx, type, start, at, {
              expiresDate: at,
              ...(type === "REFUND" ? { revocationDate: at } : {}),
            });
            await expectPeriod(a.id, start, "canceled");
            // Den ældre fornyelse genåbner den ikke.
            await renew(start);
            await expectPeriod(a.id, start, "canceled");
          });

          it("samtidig leveret: refunderingen af P2 afslutter altid adgangen", async () => {
            for (let round = 0; round < 10; round++) {
              const { a, refund, renew } = await bought();
              if (ended) await refund();
              const later = () => refund(p2, refundedAt + 500);
              await Promise.all(
                round % 2 ? [later(), renew()] : [renew(), later()],
              );
              await expectPeriod(a.id, p2, "canceled");
            }
          });
        });

        it("en webplan, der overtager rækken, mens P2 behandles, røres ikke", async () => {
          const { tx, a, refund, renew } = await bought();
          // Webplanen begyndte før P2, og butikkens periode er slut.
          const plan = { ...webPlan(tx), currentPeriodStart: new Date(p1) };
          await whileHandling(async () => {
            await refund(p1, p2 + 1000);
            await db
              .update(subscriptions)
              .set(plan)
              .where(eq(subscriptions.userId, a.id));
          });
          // Kunden betaler to steder: en admin får besked.
          expect((await renew()).outcome).toBe("conflict_web_subscription");
          expect(await row(a.id)).toMatchObject(plan);
        });
      });

      describe("butikkens periode er ukendt, og en webplan har afløst den", () => {
        const refundedAt = start + 2 * DAY;

        async function unknownPeriod(over: SubscriptionValues) {
          const tx: string = randomUUID();
          const [a, b] = [await account(), await account()];
          await send(appleEvent(a.id, tx, "INITIAL_PURCHASE", T0, T0));
          vi.setSystemTime(refundedAt + 1000);
          await send(appleEvent(a.id, tx, "EXPIRATION", T0, END + 1000));
          await db
            .update(subscriptions)
            .set({
              ...webPlan(tx),
              currentPeriodStart: new Date(start + DAY),
              storePeriodStart: null,
              ...over,
            })
            .where(eq(subscriptions.userId, a.id));
          return { tx, a, b, before: await planOf(a.id) };
        }

        it.each([
          ["REFUND", "active"],
          ["REFUND", "canceled"],
          ["EXPIRED", "active"],
          ["EXPIRED", "canceled"],
        ] as const)(
          "%s af en periode fra før webplanen (%s) huskes, og B får ikke adgang",
          async (type, status) => {
            const { tx, a, b, before } = await unknownPeriod({ status });
            for (let delivery = 0; delivery < 2; delivery++)
              await sendApple(tx, type, start, refundedAt, {
                expiresDate: refundedAt,
                ...(type === "REFUND" ? { revocationDate: refundedAt } : {}),
              });
            expect
              .soft((await row(a.id)).storePeriodStart)
              .toEqual(new Date(start));
            await send(
              appleEvent(b.id, tx, "INITIAL_PURCHASE", start, start + 5000),
            );
            expect(await row(b.id)).toBeUndefined();
            expect(await planOf(a.id)).toEqual(before);
          },
        );

        it("en periode, der er begyndt efter webplanen, giver adgang, også når den gamles udløb er meldt senere", async () => {
          const { tx, a } = await unknownPeriod({
            status: "canceled",
            currentPeriodStart: new Date(END + 2000),
            storeProductId: null,
            storeLastEventAt: new Date(refundedAt),
          });
          expect(
            await sendApple(tx, "SUBSCRIBED", start, start + 5000),
          ).toMatchObject({ outcome: "applied" });
          expect(await access(a.id)).toBe(true);
        });

        it("en plan, en admin har givet, overskrives ikke af et forsinket køb", async () => {
          const { tx, a, before } = await unknownPeriod({
            stripeSubscriptionId: null,
          });
          await send(appleEvent(a.id, tx, "RENEWAL", start, start + 5000));
          expect(await planOf(a.id)).toEqual(before);
        });
      });

      it("en webplan, der overtager rækken, mens Apples refundering behandles, røres ikke", async () => {
        const tx: string = randomUUID();
        const a = await account();
        await send(appleEvent(a.id, tx, "INITIAL_PURCHASE", T0, T0));
        const at = start + 3 * DAY;
        vi.setSystemTime(at + 1000);
        await send(appleEvent(a.id, tx, "EXPIRATION", T0, END + 1000));
        const actual = await vi.importActual<
          typeof import("@/lib/store-billing/persist")
        >("@/lib/store-billing/persist");
        vi.mocked(applyStoreSnapshot).mockImplementationOnce(
          async (...args) => {
            await db
              .update(subscriptions)
              .set({ ...webPlan(tx), currentPeriodStart: new Date(at) })
              .where(eq(subscriptions.userId, a.id));
            return actual.applyStoreSnapshot(...args);
          },
        );
        await sendApple(tx, "REFUND", start, at, { revocationDate: at });
        expect(await row(a.id)).toMatchObject({
          ...webPlan(tx),
          currentPeriodStart: new Date(at),
        });
      });

      it("en forsinket fornyelse genåbner ikke en refunderet periode, når tidspunktet er afrundet", async () => {
        const { tx, a } = await renewedByApple(start);
        const at = start + 3 * DAY;
        vi.setSystemTime(at + 1000);
        await send(refund(a.id, tx, start, at));
        expect(await access(a.id)).toBe(false);
        await send(appleEvent(a.id, tx, "RENEWAL", start + 400, start + 400));
        expect(await access(a.id)).toBe(false);
      });
    });

    it("TRANSFER uden butik og med et anonymt id gemmes også, én gang", async () => {
      const event = {
        id: randomUUID(),
        type: "TRANSFER",
        event_timestamp_ms: T0,
        transferred_from: ["$RCAnonymousID:1"],
        transferred_to: ["$RCAnonymousID:2"],
      };
      for (let delivery = 0; delivery < 2; delivery++)
        expect(await send(event)).toMatchObject({
          status: 204,
          saved: {
            provider: "revenuecat",
            outcome: "transfer_ignored",
            subscriptionId: null,
          },
        });
    });
  },
);
