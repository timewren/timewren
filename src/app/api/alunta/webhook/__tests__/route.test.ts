/**
 * Handler-tests for Alunta-webhookens penge-kritiske stier (#424):
 * - fund 5: fejlede events skal kunne replayes og seats-annullerings-fallbacken beholder pladser ved API-fejl.
 * - fund 6: payment_failed/invoice_paid fra en ikke-linket (erstattet) sub
 *   må ikke mutere den sunde række.
 * - fund 1/2/7/9: seats-aktivering annullerer PRÆCIS de metadata-udpegede
 *   sub-UUID'er.
 *
 * DB og Alunta-klienten mockes; payloads sendes gennem den rigtige POST.
 */
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  // Rækker som db-mockens findFirst returnerer
  webhookEventRow: undefined as unknown,
  subscriptionRow: undefined as Record<string, unknown> | undefined,
  // Optagede skrivninger
  updates: [] as Record<string, unknown>[],
  recordedEvents: [] as Record<string, unknown>[],
  // Alunta-mockens adfærd
  aluntaGet: undefined as
    | ((uuid: string) => Promise<{ data: Record<string, unknown> }>)
    | undefined,
  aluntaListAll: undefined as
    | ((externalId: string) => Promise<Record<string, unknown>[]>)
    | undefined,
  // Kundens faktura hos Alunta for base-1
  invoice: undefined as Record<string, unknown> | undefined,
  cancelled: [] as string[],
  // En låst UPDATE, der ikke rammer: rækken er ændret siden læsningen
  updateMisses: false,
  // Kravet er taget af en anden levering
  claimTaken: false,
  // Så mange skrivninger af udfaldet fejler
  failedRecords: 0,
  // Databasens svar, når medlemmerne hentes
  membersError: undefined as Error | undefined,
}));

vi.mock("@/lib/db", () => ({
  db: {
    query: {
      webhookEvents: {
        findFirst: vi.fn(async () => state.webhookEventRow),
      },
      subscriptions: {
        findFirst: vi.fn(async () => state.subscriptionRow),
        findMany: vi.fn(async () => []),
      },
      users: {
        findFirst: vi.fn(async () => ({
          name: "Test",
          email: "test@example.dk",
        })),
      },
      members: {
        findFirst: vi.fn(async () => null),
        findMany: vi.fn(async () => {
          if (state.membersError) throw state.membersError;
          return [];
        }),
      },
    },
    update: (table: object) => ({
      set: (values: Record<string, unknown>) => ({
        where: () => {
          // Sporet af stoppede pladser og købets egen række prøves mod
          // databasen (empty-seats og redelivery)
          if (!("identifier" in table || "eventId" in table)) {
            state.updates.push(values);
          }
          return Object.assign(Promise.resolve(), {
            returning: async () =>
              state.updateMisses ? [] : [{ id: "row-1" }],
          });
        },
      }),
    }),
    insert: () => ({
      values: (v: Record<string, unknown>) => ({
        // .returning(): kravet før behandling (claimWebhookEvent)
        onConflictDoUpdate: () => ({
          returning: async () => (state.claimTaken ? [] : [{ id: "claim" }]),
          // biome-ignore lint/suspicious/noThenProperty: drizzle-builder er thenable
          then: (
            resolve: (value: unknown) => unknown,
            reject: (error: unknown) => unknown,
          ) => {
            if (state.failedRecords > 0) {
              state.failedRecords--;
              return Promise.reject(new Error("database")).then(
                resolve,
                reject,
              );
            }
            state.recordedEvents.push(v);
            return Promise.resolve().then(resolve);
          },
        }),
        onConflictDoNothing: () => ({
          // Købets egen række (finishPurchase)
          returning: async () => [{ id: "purchase" }],
          // biome-ignore lint/suspicious/noThenProperty: drizzle-builder er thenable
          then: (resolve: (value: unknown) => unknown) => {
            state.recordedEvents.push(v);
            return Promise.resolve().then(resolve);
          },
        }),
      }),
    }),
  },
}));

vi.mock("@/lib/alunta", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/alunta")>();
  return {
    ...actual,
    alunta: {
      subscriptions: {
        get: vi.fn(async (uuid: string) => {
          if (!state.aluntaGet) throw new Error("aluntaGet not configured");
          return state.aluntaGet(uuid);
        }),
        cancel: vi.fn(async (uuid: string) => {
          state.cancelled.push(uuid);
          return { data: { uuid } };
        }),
        listAllByExternalCustomerId: vi.fn(async (externalId: string) => {
          if (!state.aluntaListAll)
            throw new Error("aluntaListAll not configured");
          return state.aluntaListAll(externalId);
        }),
        listAllForCustomer: vi.fn(async (externalIds: string[]) =>
          state.aluntaListAll ? state.aluntaListAll(externalIds[0]) : [],
        ),
        addDiscount: vi.fn(async () => ({ data: {} })),
        listDiscounts: vi.fn(async () => ({ data: [] })),
      },
      invoices: {
        list: vi.fn(async () => ({
          data: [
            {
              status: "overdue",
              outstanding: 9900,
              invoice_lines: [{ subscription_uuid: "base-1" }],
              ...state.invoice,
            },
          ],
        })),
      },
    },
  };
});

vi.mock("@/lib/email/billing", () => ({
  sendPaymentFailedEmail: vi.fn(async () => {}),
  sendTrialEndingEmail: vi.fn(async () => {}),
}));

vi.mock("@/lib/notifications/admin", () => ({
  notifyAdmin: vi.fn(async () => {}),
}));

const captureRouteError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/utils/sentry", () => ({ captureRouteError }));

import { AluntaApiError } from "@/lib/alunta";
import { db } from "@/lib/db";
import {
  sendPaymentFailedEmail,
  sendTrialEndingEmail,
} from "@/lib/email/billing";
import { notifyAdmin } from "@/lib/notifications/admin";
import { POST } from "../route";

const notifyAdminMock = vi.mocked(notifyAdmin);

const TEAM_SEATS = "plan-team-seats";
const TEAM_MONTHLY = "plan-team-monthly";

const WEBHOOK_SECRET = "test-webhook-secret";

function sign(body: string, secret = WEBHOOK_SECRET): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}

function makeRequest(
  payload: Record<string, unknown>,
  { signed = true }: { signed?: boolean } = {},
): Request {
  const body = JSON.stringify({
    timestamp: new Date().toISOString(),
    ...payload,
  });
  return new Request("http://localhost/api/alunta/webhook", {
    method: "POST",
    headers: signed ? { Signature: sign(body) } : {},
    body,
  });
}

/** Standard-række: team-abonnement linket til base-subben "base-1". */
function makeSubRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "row-1",
    userId: "user-1",
    organizationId: "org-1",
    aluntaSubscriptionId: "base-1",
    aluntaCustomerId: "cust-1",
    status: "active",
    isTrial: false,
    trialEndsAt: new Date(Date.now() + 86400000),
    planTier: "team",
    updatedAt: new Date(),
    seatCount: 5,
    maxSeats: 5,
    discountPercent: 0,
    foundingTier: null,
    pastDueSince: null,
    cancelAtPeriodEnd: false,
    ...overrides,
  };
}

beforeEach(() => {
  state.webhookEventRow = undefined;
  state.subscriptionRow = undefined;
  state.updates = [];
  state.recordedEvents = [];
  state.aluntaGet = undefined;
  state.aluntaListAll = undefined;
  state.cancelled = [];
  state.invoice = undefined;
  state.updateMisses = false;
  state.claimTaken = false;
  state.failedRecords = 0;
  state.membersError = undefined;
  captureRouteError.mockClear();
  vi.mocked(sendTrialEndingEmail).mockClear();
  vi.mocked(sendPaymentFailedEmail).mockClear();
  notifyAdminMock.mockClear();
  // Alunta slået til med secret; makeRequest signerer som Alunta gør
  vi.stubEnv("ALUNTA_API_KEY", "test-alunta-key");
  vi.stubEnv("ALUNTA_WEBHOOK_SECRET", WEBHOOK_SECRET);
  vi.stubEnv("ALUNTA_WEBHOOK_ALLOW_UNSIGNED", "");
  vi.stubEnv("ALUNTA_PLAN_TEAM_SEATS", TEAM_SEATS);
  vi.stubEnv("ALUNTA_PLAN_TEAM_MONTHLY", TEAM_MONTHLY);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

it("passes the subscription organization to the trial-ending sender", async () => {
  state.subscriptionRow = makeSubRow({ organizationId: "subscription-org" });
  const res = await POST(
    makeRequest({
      event: "subscription.trial_ending",
      data: { external_customer_id: "user-1" },
    }),
  );

  expect(res.status).toBe(200);
  expect(sendTrialEndingEmail).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      organizationId: "subscription-org",
      userId: "user-1",
    }),
  );
});

describe("signaturtjek fejler lukket (#1103)", () => {
  const event = {
    event: "subscription.payment_failed",
    data: { subscription: { uuid: "base-1", status: "past_due" } },
  };

  it("svarer 404 og rører intet, når Alunta ikke er slået til", async () => {
    vi.stubEnv("ALUNTA_API_KEY", "");
    vi.stubEnv("ALUNTA_WEBHOOK_SECRET", "");
    state.subscriptionRow = makeSubRow();
    const res = await POST(makeRequest(event, { signed: false }));
    expect(res.status).toBe(404);
    expect(state.updates).toEqual([]);
    expect(state.recordedEvents).toEqual([]);
  });

  it("svarer 503 og rører intet uden ALUNTA_WEBHOOK_SECRET", async () => {
    vi.stubEnv("ALUNTA_WEBHOOK_SECRET", "");
    state.subscriptionRow = makeSubRow();
    const res = await POST(makeRequest(event, { signed: false }));
    expect(res.status).toBe(503);
    expect(state.updates).toEqual([]);
    expect(state.recordedEvents).toEqual([]);
  });

  it("ALLOW_UNSIGNED åbner ikke for manglende secret", async () => {
    vi.stubEnv("ALUNTA_WEBHOOK_SECRET", "");
    vi.stubEnv("ALUNTA_WEBHOOK_ALLOW_UNSIGNED", "1");
    state.subscriptionRow = makeSubRow();
    const res = await POST(makeRequest(event, { signed: false }));
    expect(res.status).toBe(503);
    expect(state.updates).toEqual([]);
  });

  it("afviser usigneret request med 401", async () => {
    state.subscriptionRow = makeSubRow();
    const res = await POST(makeRequest(event, { signed: false }));
    expect(res.status).toBe(401);
    expect(state.updates).toEqual([]);
  });

  it("afviser forkert signatur med 401", async () => {
    state.subscriptionRow = makeSubRow();
    const body = JSON.stringify({
      timestamp: new Date().toISOString(),
      ...event,
    });
    const res = await POST(
      new Request("http://localhost/api/alunta/webhook", {
        method: "POST",
        headers: { Signature: sign(body, "forkert-secret") },
        body,
      }),
    );
    expect(res.status).toBe(401);
    expect(state.updates).toEqual([]);
  });

  it("ALLOW_UNSIGNED virker ikke med NODE_ENV=production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ALUNTA_WEBHOOK_ALLOW_UNSIGNED", "1");
    state.subscriptionRow = makeSubRow();
    const res = await POST(makeRequest(event, { signed: false }));
    expect(res.status).toBe(401);
    expect(state.updates).toEqual([]);
  });

  it("ALLOW_UNSIGNED accepterer usigneret request uden for production", async () => {
    vi.stubEnv("ALUNTA_WEBHOOK_ALLOW_UNSIGNED", "1");
    state.subscriptionRow = makeSubRow();
    const res = await POST(makeRequest(event, { signed: false }));
    expect(res.status).toBe(200);
    expect(state.updates.some((u) => u.status === "past_due")).toBe(true);
  });

  it("korrekt signatur behandles som før", async () => {
    state.subscriptionRow = makeSubRow();
    const res = await POST(makeRequest(event));
    expect(res.status).toBe(200);
    expect(state.updates.some((u) => u.status === "past_due")).toBe(true);
  });
});

describe("dedup + replay (fund 5)", () => {
  it("skipper et event dedup'en finder som allerede behandlet", async () => {
    state.webhookEventRow = { id: "evt-1", status: "success" };
    const res = await POST(
      makeRequest({
        event: "subscription.payment_failed",
        data: { subscription: { uuid: "base-1", status: "past_due" } },
      }),
    );
    const body = await res.json();
    expect(body.duplicate).toBe(true);
    expect(state.updates).toEqual([]);
  });

  it.each([
    ["error", 49, "success"],
    ["success", 24, null],
    [undefined, 24, "success"],
    [undefined, 49, "needs_review"],
  ])(
    "gammel signeret levering med status %s efter %i timer",
    async (status, hours, outcome) => {
      state.webhookEventRow = status ? { id: "evt-old", status } : undefined;
      state.subscriptionRow = makeSubRow();
      const res = await POST(
        makeRequest({
          timestamp: new Date(Date.now() - hours * 3_600_000).toISOString(),
          event: "subscription.payment_failed",
          data: { subscription: { uuid: "base-1", status: "past_due" } },
        }),
      );
      expect(res.status).toBe(200);
      expect(state.updates.some((u) => u.status === "past_due")).toBe(
        outcome === "success",
      );
      // Er den ældre end Aluntas egne forsøg, gemmes den til et menneske.
      expect(state.recordedEvents).toEqual(
        outcome ? [expect.objectContaining({ status: outcome })] : [],
      );
    },
  );

  it("ignores an old payment failure if the period has been paid since", async () => {
    state.webhookEventRow = { id: "evt-old", status: "error" };
    state.subscriptionRow = makeSubRow();
    const today = new Date().toISOString();
    state.invoice = {
      status: "paid",
      outstanding: 0,
      paid_at: today,
      invoice_lines: [
        {
          subscription_uuid: "base-1",
          period_start: "2020-01-01T00:00:00Z",
          period_end: "2100-01-01T00:00:00Z",
        },
      ],
    };
    const res = await POST(
      makeRequest({
        timestamp: new Date(Date.now() - 86_400_000).toISOString(),
        event: "subscription.payment_failed",
        data: { subscription: { uuid: "base-1", status: "past_due" } },
      }),
    );
    expect(res.status).toBe(200);
    expect(state.updates).toEqual([]);
  });

  it("genkører en registreret fejl og upserter resultatet", async () => {
    state.webhookEventRow = { id: "evt-1", status: "error" };
    state.subscriptionRow = makeSubRow();
    const res = await POST(
      makeRequest({
        event: "subscription.payment_failed",
        data: { subscription: { uuid: "base-1", status: "past_due" } },
      }),
    );
    expect((await res.json()).received).toBe(true);
    // Behandlet: rækken sat past_due, og eventet registreret via upsert
    expect(state.updates.some((u) => u.status === "past_due")).toBe(true);
    expect(state.recordedEvents).toHaveLength(1);
    expect(state.recordedEvents[0].status).toBe("success");
  });
});

describe("svaret afgør, om Alunta leverer igen (#1737)", () => {
  const deliver = () => {
    state.subscriptionRow = makeSubRow();
    return POST(
      makeRequest({
        event: "subscription.payment_failed",
        data: { subscription: { uuid: "base-1", status: "past_due" } },
      }),
    );
  };

  it.each([
    ["i gang", "processing", 503],
    ["fejlet", "error", 503],
    ["færdig", "success", 200],
  ])(
    "en anden levering tog beskeden, og den er %s",
    async (_n, status, expected) => {
      state.claimTaken = true;
      vi.mocked(db.query.webhookEvents.findFirst)
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ status } as never);
      expect((await deliver()).status).toBe(expected);
      expect(state.updates).toEqual([]);
      expect(sendPaymentFailedEmail).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["midlertidig", "CONNECTION_CLOSED", 503],
    ["varig", "42703", 200],
  ])("%s databasefejl", async (_n, code, expected) => {
    state.membersError = new Error("query", {
      cause: Object.assign(new Error(), { code }),
    });
    expect((await deliver()).status).toBe(expected);
    expect(state.recordedEvents).toEqual([
      expect.objectContaining({ status: "error" }),
    ]);
    expect(sendPaymentFailedEmail).not.toHaveBeenCalled();
  });

  it.each([
    ["to gange", 2, 200, 1],
    ["hver gang", 3, 503, 0],
  ])("udfaldet kan ikke gemmes, %s", async (_n, failures, expected, mails) => {
    state.failedRecords = failures;
    expect((await deliver()).status).toBe(expected);
    expect(sendPaymentFailedEmail).toHaveBeenCalledTimes(mails);
  });
});

describe("payment_failed/invoice_paid fra ikke-linket sub (fund 6)", () => {
  it("payment_failed fra en erstattet sub rører ikke den sunde række", async () => {
    state.subscriptionRow = makeSubRow(); // linket til base-1
    await POST(
      makeRequest({
        event: "subscription.payment_failed",
        data: {
          external_customer_id: "org-1",
          subscription: { uuid: "old-replaced-sub", status: "past_due" },
        },
      }),
    );
    expect(state.updates).toEqual([]);
  });

  it("invoice.paid fra en erstattet sub flipper ikke status/trial", async () => {
    state.subscriptionRow = makeSubRow({ status: "trialing", isTrial: true });
    await POST(
      makeRequest({
        event: "invoice.paid",
        data: {
          customer: { uuid: "cust-1", name: "Test", email: "t@e.dk" },
          invoice: {
            uuid: "inv-1",
            status: "paid",
            amount_due: 19900,
            subscription_uuid: "old-replaced-sub",
          },
        },
      }),
    );
    expect(state.updates).toEqual([]);
  });

  it("payment_failed på den LINKEDE sub opdaterer stadig rækken", async () => {
    state.subscriptionRow = makeSubRow();
    await POST(
      makeRequest({
        event: "subscription.payment_failed",
        data: { subscription: { uuid: "base-1", status: "past_due" } },
      }),
    );
    expect(state.updates.some((u) => u.status === "past_due")).toBe(true);
  });
});

describe("seats-aktivering annullerer præcis metadata-UUID'erne (fund 1)", () => {
  it("annullerer de udpegede live subs og opdaterer kun pladstal", async () => {
    state.subscriptionRow = makeSubRow();
    state.aluntaGet = async (uuid) => ({
      data: { uuid, status: "active", plan: { uuid: TEAM_SEATS } },
    });
    await POST(
      makeRequest({
        event: "checkout.completed",
        data: {
          external_customer_id: "org-1",
          customer: { uuid: "cust-1", name: "Test", email: "t@e.dk" },
          subscription: {
            uuid: "new-seats",
            status: "active",
            quantity: 5,
            plan: { name: "Team Ekstra pladser", uuid: TEAM_SEATS },
            metadata: {
              seats_replacement: true,
              replaces_subscription_uuids: ["old-seats"],
            },
          },
        },
      }),
    );
    // Præcis den udpegede sub annulleres — intet klassificerings-gæt
    expect(state.cancelled).toEqual(["old-seats"]);
    // Rækken beholder base-linket; kun pladstallet justeres (2 inkl. + 5)
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0].seatCount).toBe(7);
    expect(state.updates[0].maxSeats).toBe(7);
    expect(state.updates[0].aluntaSubscriptionId).toBeUndefined();
  });

  it("annullerer IKKE en udpeget sub der ikke længere er live, og alarmerer ved tom liste", async () => {
    state.subscriptionRow = makeSubRow();
    state.aluntaGet = async (uuid) => ({
      data: { uuid, status: "cancelled", plan: { uuid: TEAM_SEATS } },
    });
    await POST(
      makeRequest({
        event: "checkout.completed",
        data: {
          external_customer_id: "org-1",
          subscription: {
            uuid: "new-seats",
            status: "active",
            quantity: 3,
            plan: { name: "Team Ekstra pladser", uuid: TEAM_SEATS },
            metadata: {
              seats_replacement: true,
              replaces_subscription_uuids: ["already-dead"],
            },
          },
        },
      }),
    );
    expect(state.cancelled).toEqual([]);

    // Tom udpeget liste → høj alarm, aldrig tavs no-op
    captureRouteError.mockClear();
    await POST(
      makeRequest({
        event: "subscription.started",
        data: {
          external_customer_id: "org-1",
          subscription: {
            uuid: "new-seats-2",
            status: "active",
            quantity: 3,
            plan: { name: "Team Ekstra pladser", uuid: TEAM_SEATS },
            metadata: {
              seats_replacement: true,
              replaces_subscription_uuids: [],
            },
          },
        },
      }),
    );
    expect(captureRouteError).toHaveBeenCalled();
  });
});

describe("seats-annullerings-ekko: sikker fallback ved API-fejl (fund 5)", () => {
  it("beholder nuværende pladser og alarmerer når Alunta-opslaget fejler", async () => {
    state.subscriptionRow = makeSubRow(); // linket til base-1, 5 pladser
    state.aluntaListAll = async () => {
      throw new Error("Alunta API 500");
    };
    await POST(
      makeRequest({
        event: "subscription.cancelled",
        data: {
          external_customer_id: "org-1",
          subscription: {
            uuid: "old-seats",
            status: "cancelled",
            plan: { name: "Team Ekstra pladser", uuid: TEAM_SEATS },
          },
        },
      }),
    );
    // Ingen reduktion af pladser — og høj alarm i stedet for et kast
    expect(state.updates).toEqual([]);
    expect(captureRouteError).toHaveBeenCalled();
    // Eventet registreres som succes (fallbacken er den besluttede handling)
    expect(state.recordedEvents[0]?.status).toBe("success");
  });
});

describe("opsagte ekstra pladser løber deres betalte periode ud (#1679)", () => {
  const inDays = (days: number) =>
    new Date(Date.now() + days * 86_400_000).toISOString();
  const base = {
    uuid: "base-1",
    status: "active",
    external_customer_id: "org-1",
    metadata: null,
    plan: { uuid: TEAM_MONTHLY },
  };
  const seatsSub = (uuid: string, over: Record<string, unknown> = {}) => ({
    uuid,
    status: "active",
    quantity: 3,
    external_customer_id: "org-1",
    metadata: { replaces_subscription_uuids: [] },
    plan: { uuid: TEAM_SEATS, name: "Team Ekstra pladser" },
    ...over,
  });
  const ending = { status: "under_cancellation", end_date: inDays(5) };
  const send = (event: string, subscription: Record<string, unknown>) => {
    state.subscriptionRow = makeSubRow();
    return POST(
      makeRequest({
        event,
        data: { external_customer_id: "org-1", subscription },
      }),
    );
  };

  it.each(["subscription.cancelled", "subscription.updated"])(
    "%s med fremtidig slutdato ændrer ikke pladserne",
    async (event) => {
      state.aluntaListAll = async () => [base, seatsSub("seats", ending)];
      await send(event, seatsSub("seats", ending));
      expect(state.updates).toEqual([]);
    },
  );

  it.each([
    ["ingen andre pladser", [], 2],
    ["andre opsagte, betalte pladser", [seatsSub("b", ending)], 5],
    ["andre pladser, der fornyes", [seatsSub("b")], null],
  ])("subscription.ended med %s", async (_n, others, seats) => {
    const ended = seatsSub("a", {
      status: "cancelled",
      end_date: inDays(-1),
    });
    state.aluntaListAll = async () => [base, ended, ...others];
    await send("subscription.ended", ended);
    expect(state.updates.map((u) => u.maxSeats)).toEqual(
      seats === null ? [] : [seats],
    );
    expect(state.updates.every((u) => !("status" in u))).toBe(true);
  });

  it("slutter et tilkøb, tæller det, det erstattede, ikke igen", async () => {
    const ended = seatsSub("new", {
      status: "cancelled",
      end_date: inDays(-1),
      metadata: { replaces_subscription_uuids: ["old"] },
    });
    state.aluntaListAll = async () => [base, ended, seatsSub("old", ending)];
    await send("subscription.ended", ended);
    expect(state.updates.map((u) => u.maxSeats)).toEqual([2]);
  });

  it("opsagt på grund af manglende betaling sænker med det samme", async () => {
    const unpaid = seatsSub("a", { ...ending, end_reason: "payment_failure" });
    state.aluntaListAll = async () => [base, unpaid];
    await send("subscription.cancelled", unpaid);
    expect(state.updates[0]?.maxSeats).toBe(2);
  });

  it.each([
    ["fornyes pladserne, får admin besked uden persondata", [seatsSub("s")], 1],
    ["er pladserne opsagt, er der intet at melde", [seatsSub("s", ending)], 0],
  ])("planen slutter: %s", async (_n, seats, alerts) => {
    state.aluntaListAll = async () => [base, ...seats];
    await send("subscription.ended", {
      ...base,
      status: "cancelled",
      end_date: inDays(-1),
    });
    const calls = notifyAdminMock.mock.calls.filter(
      ([type]) => type === "subscription_mismatch",
    );
    expect(calls).toHaveLength(alerts);
    for (const [, data] of calls) expect(Object.keys(data)).toEqual(["reason"]);
    expect(state.recordedEvents.at(-1)?.status).toBe(
      alerts ? "needs_review" : "success",
    );
    expect(state.cancelled).toEqual([]);
  });

  it("planen slutter, og opslaget fejler: admin skal kigge", async () => {
    state.aluntaListAll = async () => {
      throw new Error("Alunta API 500");
    };
    await send("subscription.ended", { ...base, status: "cancelled" });
    expect(state.recordedEvents.at(-1)?.status).toBe("needs_review");
  });
});

describe("dobbelt-abonnement-vagt: fallback på customer.uuid (kunde B 1/9-2026)", () => {
  /** Alunta-mock: begge subs live — den linkede base-1 og den fremmede. */
  const bothLive = async (uuid: string) => ({
    data: { uuid, status: "active", plan: { uuid: TEAM_MONTHLY } },
  });

  it("subscription.started uden external_customer_id på kendt kunde → Discord-alarm + needs_review, ingen mutation", async () => {
    state.subscriptionRow = makeSubRow(); // linket til base-1, kunde cust-1
    state.aluntaGet = bothLive;
    const res = await POST(
      makeRequest({
        event: "subscription.started",
        data: {
          customer: {
            uuid: "cust-1",
            name: "Eksempel ApS",
            email: "b@example.dk",
          },
          subscription: {
            uuid: "foreign-1",
            status: "active",
            plan: { uuid: TEAM_MONTHLY, name: "Team" },
            customer: { uuid: "cust-1", name: "Eksempel ApS" },
          },
        },
      }),
    );
    expect((await res.json()).received).toBe(true);
    // Den linkede række må ikke rykkes (ingen re-link, ingen statusflip)
    expect(state.updates).toEqual([]);
    // Ingen auto-annullering
    expect(state.cancelled).toEqual([]);
    // Alarm med begge UUID'er og manuel instruktion
    expect(notifyAdminMock).toHaveBeenCalledTimes(1);
    const [event, payload] = notifyAdminMock.mock.calls[0];
    expect(event).toBe("subscription_duplicate");
    expect(payload.userEmail).toBe("test@example.dk");
    expect(payload.reason).toContain("base-1");
    expect(payload.reason).toContain("foreign-1");
    expect(payload.reason).toContain("annullér manuelt");
    expect(captureRouteError).toHaveBeenCalled();
    // Eventet gemmes så det kan findes — ikke som stille success
    expect(state.recordedEvents).toHaveLength(1);
    expect(state.recordedEvents[0].status).toBe("needs_review");
    expect(String(state.recordedEvents[0].errorMessage)).toContain(
      "dobbelt-abonnement",
    );
  });

  it("subscription.started uden external_customer_id og uden kunde-match → uændret adfærd (log, success, ingen alarm)", async () => {
    state.subscriptionRow = undefined;
    const res = await POST(
      makeRequest({
        event: "subscription.started",
        data: {
          customer: { uuid: "unknown-cust", name: "X", email: "x@x.dk" },
          subscription: { uuid: "foreign-1", status: "active" },
        },
      }),
    );
    expect((await res.json()).received).toBe(true);
    expect(state.updates).toEqual([]);
    expect(notifyAdminMock).not.toHaveBeenCalled();
    expect(state.recordedEvents[0].status).toBe("success");
  });

  it("alarmerer IKKE når den linkede sub er bekræftet død (erstatning, ikke duplikat)", async () => {
    state.subscriptionRow = makeSubRow();
    state.aluntaGet = async (uuid) => ({
      data: { uuid, status: uuid === "base-1" ? "cancelled" : "active" },
    });
    await POST(
      makeRequest({
        event: "subscription.started",
        data: {
          customer: { uuid: "cust-1", name: "T", email: "t@e.dk" },
          subscription: { uuid: "foreign-1", status: "active" },
        },
      }),
    );
    expect(state.updates).toEqual([]);
    expect(notifyAdminMock).not.toHaveBeenCalled();
    expect(state.recordedEvents[0].status).toBe("success");
  });

  it("invoice.paid fra en fremmed LIVE sub → alarm; fra en annulleret sub → ingen alarm", async () => {
    state.subscriptionRow = makeSubRow();
    state.aluntaGet = bothLive;
    await POST(
      makeRequest({
        event: "invoice.paid",
        data: {
          customer: { uuid: "cust-1", name: "T", email: "t@e.dk" },
          invoice: {
            uuid: "inv-1",
            status: "paid",
            subscription_uuid: "foreign-1",
          },
        },
      }),
    );
    expect(state.updates).toEqual([]);
    expect(notifyAdminMock).toHaveBeenCalledTimes(1);
    expect(state.recordedEvents[0].status).toBe("needs_review");

    notifyAdminMock.mockClear();
    state.recordedEvents = [];
    state.aluntaGet = async (uuid) => ({
      data: { uuid, status: uuid === "foreign-1" ? "cancelled" : "active" },
    });
    await POST(
      makeRequest({
        event: "invoice.paid",
        data: {
          customer: { uuid: "cust-1", name: "T", email: "t@e.dk" },
          invoice: {
            uuid: "inv-2",
            status: "paid",
            subscription_uuid: "foreign-1",
          },
        },
      }),
    );
    expect(notifyAdminMock).not.toHaveBeenCalled();
    expect(state.recordedEvents[0].status).toBe("success");
  });

  it("payment_failed uden external_customer_id fra fremmed sub → alarm, rækken rykkes ikke", async () => {
    state.subscriptionRow = makeSubRow();
    state.aluntaGet = bothLive;
    await POST(
      makeRequest({
        event: "subscription.payment_failed",
        data: {
          customer: { uuid: "cust-1", name: "T", email: "t@e.dk" },
          subscription: { uuid: "foreign-1", status: "past_due" },
        },
      }),
    );
    expect(state.updates).toEqual([]);
    expect(notifyAdminMock).toHaveBeenCalledTimes(1);
    expect(state.recordedEvents[0].status).toBe("needs_review");
  });
});

describe("genkøb rydder den gamle opsigelse (#1298)", () => {
  const flags = {
    cancelAtPeriodEnd: true,
    canceledAt: new Date(Date.now() - 20 * 86_400_000),
    cancellationReason: "too_expensive",
  };
  const cleared = {
    cancelAtPeriodEnd: false,
    canceledAt: null,
    cancellationReason: null,
    cancellationFeedback: null,
    cancellationReasonAt: null,
  };
  const send = (event: string, uuid: string) =>
    POST(
      makeRequest({
        event,
        data: {
          external_customer_id: "org-1",
          customer: { uuid: "cust-1", name: "Test", email: "t@e.dk" },
          subscription: {
            uuid,
            status: "active",
            plan: { name: "Team", uuid: TEAM_MONTHLY },
          },
        },
      }),
    );

  beforeEach(() => {
    state.aluntaGet = async (uuid) => ({
      data: { uuid, status: "cancelled" },
    });
  });

  it.each(["checkout.completed", "subscription.updated"])(
    "%s for a new base subscription clears the cancellation",
    async (event) => {
      state.subscriptionRow = makeSubRow({ ...flags, status: "canceled" });
      await send(event, "base-2");
      expect(state.updates[0]).toMatchObject({
        aluntaSubscriptionId: "base-2",
        ...cleared,
      });
    },
  );

  it("subscription.resumed for the linked subscription clears it", async () => {
    state.subscriptionRow = makeSubRow(flags);
    await send("subscription.resumed", "base-1");
    expect(state.updates[0]).toMatchObject(cleared);
  });

  it("a plain update of a cancelled, still running subscription keeps it", async () => {
    state.subscriptionRow = makeSubRow(flags);
    await send("subscription.updated", "base-1");
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]).not.toHaveProperty("cancelAtPeriodEnd");
    expect(state.updates[0]).not.toHaveProperty("canceledAt");
  });
});

describe("canceledAt er dagen, kunden sagde op (#1298)", () => {
  const before = new Date(Date.now() - 20 * 86_400_000);
  const cancel = async (event: string, row: Record<string, unknown>) => {
    state.subscriptionRow = makeSubRow({ canceledAt: before, ...row });
    await POST(
      makeRequest({
        event,
        data: {
          external_customer_id: "org-1",
          subscription: {
            uuid: "base-1",
            status: "cancelled",
            plan: { name: "Team", uuid: TEAM_MONTHLY },
          },
        },
      }),
    );
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0].status).toBe("canceled");
    return state.updates[0].canceledAt as Date;
  };

  it.each([
    ["a repeated webhook", "subscription.cancelled", { status: "canceled" }],
    ["the end of the period", "subscription.ended", { status: "canceled" }],
    [
      "a cancellation made in the app",
      "subscription.cancelled",
      { cancelAtPeriodEnd: true },
    ],
  ])("keeps the date on %s", async (_name, event, row) => {
    expect(await cancel(event, row)).toEqual(before);
  });

  it.each([
    ["a first cancellation", { canceledAt: null }],
    ["a leftover date on a subscription that is not cancelled", {}],
    [
      "a cancelled row without a date",
      { status: "canceled", canceledAt: null },
    ],
  ])("sets the date on %s", async (_name, row) => {
    const at = await cancel("subscription.cancelled", row);
    expect(Date.now() - at.getTime()).toBeLessThan(60_000);
  });
});

describe("opsagt abonnement beholder betalt adgang til end_date", () => {
  const paidUntil = new Date(Date.now() + 20 * 86_400_000);
  const passed = new Date(Date.now() - 86_400_000);
  const send = (
    event: string,
    subscription: Record<string, unknown> = {},
    row: Record<string, unknown> = {},
  ) => {
    state.subscriptionRow = makeSubRow({ canceledAt: null, ...row });
    return POST(
      makeRequest({
        event,
        data: {
          external_customer_id: "org-1",
          subscription: {
            uuid: "base-1",
            status: "under_cancellation",
            end_date: paidUntil.toISOString(),
            plan: { name: "Team", uuid: TEAM_MONTHLY },
            ...subscription,
          },
        },
      }),
    );
  };

  it("subscription.cancelled med fremtidig end_date lukker ikke adgangen", async () => {
    await send("subscription.cancelled");
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]).toMatchObject({
      cancelAtPeriodEnd: true,
      canceledAt: expect.any(Date),
      currentPeriodEnd: paidUntil,
    });
    expect(state.updates[0]).not.toHaveProperty("status");
    expect(state.updates[0]).not.toHaveProperty("pastDueSince");
    expect(notifyAdminMock).toHaveBeenCalledTimes(1);
  });

  it("samme regel, når eventet ikke bærer en status", async () => {
    await send("subscription.cancelled", { status: undefined });
    expect(state.updates[0]).not.toHaveProperty("status");
  });

  it("subscription.ended lukker uden at melde opsigelsen igen", async () => {
    const canceledAt = new Date(Date.now() - 20 * 86_400_000);
    await send(
      "subscription.ended",
      { status: "cancelled" },
      { cancelAtPeriodEnd: true, canceledAt },
    );
    expect(state.updates[0]).toMatchObject({ status: "canceled", canceledAt });
    expect(notifyAdminMock).not.toHaveBeenCalled();
  });

  it("subscription.ended uden forudgående opsigelse meldes", async () => {
    await send("subscription.ended", { status: "cancelled" });
    expect(state.updates[0]?.status).toBe("canceled");
    expect(notifyAdminMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["passeret", passed.toISOString()],
    ["manglende", null],
    ["ugyldig", "ikke-en-dato"],
  ])("subscription.cancelled med %s end_date lukker", async (_n, end_date) => {
    await send("subscription.cancelled", { status: "cancelled", end_date });
    expect(state.updates[0]?.status).toBe("canceled");
  });

  it("subscription.cancelled åbner ikke en række, der allerede er afsluttet", async () => {
    await send("subscription.cancelled", {}, { status: "canceled" });
    expect(state.updates[0]?.status).toBe("canceled");
  });

  it.each([
    ["aktiv", {}, {}, "active"],
    ["prøveperiode", { trial: { is_active: true } }, {}, "trialing"],
    [
      "ubetalt",
      {},
      { status: "past_due", pastDueSince: new Date() },
      "past_due",
    ],
    ["passeret slutdato", { end_date: passed.toISOString() }, {}, "canceled"],
  ])(
    "subscription.updated med under_cancellation: %s",
    async (_n, subscription, row, status) => {
      await send("subscription.updated", subscription, row);
      expect(state.updates[0]?.status).toBe(status);
      if (status !== "canceled") {
        expect(state.updates[0]).toMatchObject({
          cancelAtPeriodEnd: true,
          currentPeriodEnd: paidUntil,
        });
      }
    },
  );

  it.each([
    ["cancelled, ended", ["cancelled", "ended"], "canceled"],
    ["ended, cancelled", ["ended", "cancelled"], "canceled"],
    ["ended, updated", ["ended", "updated"], "canceled"],
    ["cancelled to gange", ["cancelled", "cancelled"], "active"],
    ["ended to gange", ["ended", "ended"], "canceled"],
    [
      "begge to gange i omvendt rækkefølge",
      ["ended", "ended", "cancelled", "cancelled"],
      "canceled",
    ],
  ])("rækkefølge: %s", async (_n, events, status) => {
    let row: Record<string, unknown> = { canceledAt: null };
    let firstCanceledAt: unknown;
    for (const event of events) {
      state.updates = [];
      await send(`subscription.${event}`, {}, row);
      row = { ...(state.subscriptionRow ?? {}), ...state.updates[0] };
      firstCanceledAt ??= row.canceledAt;
    }
    expect(row.status).toBe(status);
    expect(row.canceledAt).toEqual(firstCanceledAt);
  });

  it("opsagt med ubetalt faktura går til Gratis med det samme", async () => {
    await send(
      "subscription.cancelled",
      {},
      { status: "past_due", pastDueSince: new Date() },
    );
    expect(state.updates[0]).toMatchObject({
      status: "canceled",
      pastDueSince: null,
    });
  });

  it("opsagt af Alunta på grund af manglende betaling lukker", async () => {
    await send("subscription.cancelled", { end_reason: "payment_failure" });
    expect(state.updates[0]?.status).toBe("canceled");
  });

  it("fejlet betaling efter opsigelsen lukker uden rykker", async () => {
    await send("subscription.payment_failed", {}, { cancelAtPeriodEnd: true });
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]).toMatchObject({
      status: "canceled",
      pastDueSince: null,
    });
    expect(sendPaymentFailedEmail).not.toHaveBeenCalled();
  });

  describe("forsinket fejlet betaling efter opsigelsen", () => {
    const replay = () => {
      state.webhookEventRow = { id: "evt-old", status: "error" };
      state.subscriptionRow = makeSubRow({ cancelAtPeriodEnd: true });
      return POST(
        makeRequest({
          timestamp: new Date(Date.now() - 2 * 86_400_000).toISOString(),
          event: "subscription.payment_failed",
          data: {
            subscription: {
              uuid: "base-1",
              status: "under_cancellation",
              end_date: paidUntil.toISOString(),
            },
          },
        }),
      );
    };
    const remote = (data: Record<string, unknown>) => {
      state.aluntaGet = async () => ({
        data: {
          status: "under_cancellation",
          end_date: paidUntil.toISOString(),
          end_reason: "customer_cancellation",
          ...data,
        },
      });
    };

    it("lukker ikke, når abonnementet stadig løber, men giver besked", async () => {
      remote({});
      expect((await replay()).status).toBe(200);
      expect(state.updates).toEqual([]);
      expect(state.recordedEvents[0]?.status).toBe("needs_review");
      expect(notifyAdminMock).toHaveBeenCalledTimes(1);
      expect(Object.keys(notifyAdminMock.mock.calls[0][1])).toEqual([
        "userId",
        "reason",
      ]);
    });

    it("gør intet, når opsigelsen er trukket tilbage", async () => {
      remote({ status: "active", end_date: null, end_reason: null });
      await replay();
      expect(state.updates).toEqual([]);
      expect(notifyAdminMock).not.toHaveBeenCalled();
    });

    it.each([
      ["slut", { status: "cancelled", end_date: passed.toISOString() }],
      ["stoppet på grund af betalingen", { end_reason: "payment_failure" }],
    ])("lukker, når abonnementet er %s", async (_n, data) => {
      remote(data);
      await replay();
      expect(state.updates).toEqual([
        expect.objectContaining({ status: "canceled", pastDueSince: null }),
      ]);
    });

    it("fejler opslaget, ændres intet, og Alunta bliver bedt om at levere igen", async () => {
      state.aluntaGet = async () => {
        throw new Error("503");
      };
      expect((await replay()).status).toBe(503);
      expect(state.updates).toEqual([]);
      expect(state.recordedEvents[0]?.status).toBe("error");
      expect(notifyAdminMock).not.toHaveBeenCalled();
    });

    it("er rækken ændret imens, leveres beskeden igen", async () => {
      remote({ end_reason: "payment_failure" });
      state.updateMisses = true;
      expect((await replay()).status).toBe(503);
      expect(state.recordedEvents[0]?.status).toBe("error");
    });
  });

  describe("betaling på en lukket række", () => {
    const pay = (row: Record<string, unknown> = {}) => {
      state.subscriptionRow = makeSubRow({ status: "canceled", ...row });
      return POST(
        makeRequest({
          event: "invoice.paid",
          data: {
            customer: { uuid: "cust-1" },
            invoice: { uuid: "inv-1", status: "paid", amount_due: 9900 },
          },
        }),
      );
    };
    const running = {
      status: "under_cancellation",
      end_date: paidUntil.toISOString(),
    };

    it.each([
      ["opsagt, men løber", running],
      ["løber uden slutdato", { status: "active", end_date: null }],
    ])("%s: åbner ikke, men giver besked", async (_n, data) => {
      state.aluntaGet = async () => ({ data });
      expect((await pay()).status).toBe(200);
      expect(state.updates).toEqual([]);
      expect(state.recordedEvents[0]?.status).toBe("needs_review");
      expect(notifyAdminMock).toHaveBeenCalledTimes(1);
      expect(Object.keys(notifyAdminMock.mock.calls[0][1])).toEqual([
        "userId",
        "reason",
      ]);
    });

    it("slutfaktura på et afsluttet abonnement giver ingen besked", async () => {
      state.aluntaGet = async () => ({
        data: { status: "cancelled", end_date: passed.toISOString() },
      });
      await pay();
      expect(state.updates).toEqual([]);
      expect(notifyAdminMock).not.toHaveBeenCalled();
    });

    it("slettet hos Alunta giver ingen besked og ingen ny levering", async () => {
      state.aluntaGet = async () => {
        throw new AluntaApiError(404, "Alunta API 404");
      };
      expect((await pay()).status).toBe(200);
      expect(notifyAdminMock).not.toHaveBeenCalled();
    });

    it("fejler opslaget, leveres beskeden igen", async () => {
      state.aluntaGet = async () => {
        throw new AluntaApiError(500, "Alunta API 500");
      };
      expect((await pay()).status).toBe(503);
      expect(state.updates).toEqual([]);
    });

    it("rører ikke et butikskøb", async () => {
      await pay({ storeProvider: "app_store", storeStatus: "billing_retry" });
      expect(state.updates).toEqual([]);
      expect(notifyAdminMock).not.toHaveBeenCalled();
    });
  });

  describe("gammelt opsagt-flag på et løbende abonnement", () => {
    const active = { status: "active", end_date: null };
    const cleared = () =>
      state.updates.filter((u) => u.cancelAtPeriodEnd === false);

    it("ryddes, når Alunta bekræfter, at der ingen opsigelse er", async () => {
      state.aluntaGet = async () => ({ data: active });
      await send("subscription.updated", active, { cancelAtPeriodEnd: true });
      expect(cleared()).toEqual([
        expect.objectContaining({ canceledAt: null, cancellationReason: null }),
      ]);
      expect(state.updates.at(-1)?.status).toBe("active");
    });

    it.each([
      ["er opsagt imens", async () => ({ data: { ...running() } })],
      [
        "ikke svarer",
        async () => {
          throw new Error("503");
        },
      ],
    ])("bliver, når Alunta %s", async (_n, get) => {
      state.aluntaGet = get;
      const res = await send("subscription.updated", active, {
        cancelAtPeriodEnd: true,
      });
      expect(res.status).toBe(200);
      expect(cleared()).toEqual([]);
      // Resten af opdateringen anvendes stadig.
      expect(state.updates).toHaveLength(1);
    });

    it.each([
      ["prøveperiode", { status: "trialing", end_date: null }],
      ["uden slutdato i beskeden", { status: "active", end_date: undefined }],
    ])("bliver uden opslag: %s", async (_n, subscription) => {
      await send("subscription.updated", subscription, {
        cancelAtPeriodEnd: true,
      });
      expect(cleared()).toEqual([]);
    });

    function running() {
      return {
        status: "under_cancellation",
        end_date: paidUntil.toISOString(),
      };
    }
  });

  it("fejlet betaling på et løbende abonnement med et gammelt opsagt-flag rykkes stadig", async () => {
    await send(
      "subscription.payment_failed",
      { status: "past_due", end_date: null },
      { cancelAtPeriodEnd: true },
    );
    expect(state.updates[0]?.status).toBe("past_due");
    expect(sendPaymentFailedEmail).toHaveBeenCalledTimes(1);
  });

  it("en ældre subs afslutning lukker ikke en opsagt, løbende række", async () => {
    state.aluntaGet = async (uuid) => ({
      data: {
        uuid,
        status: "under_cancellation",
        end_date: paidUntil.toISOString(),
      },
    });
    await send(
      "subscription.ended",
      { uuid: "gammel", status: "cancelled" },
      { cancelAtPeriodEnd: true },
    );
    expect(state.updates).toEqual([]);
  });
});
