/**
 * INTEGRATION: de tre startdatoer for betalingsmails sammen
 * (FIRST_PAYMENT_NOTICE_FROM, PLAN_END_NOTICE_FROM og
 * DUNNING_INVOICE_LINK_FROM), og varslet før første betaling, når noget går
 * galt undervejs. De tre job køres med de rigtige afsendere i simuleret tid,
 * en falsk mailtransport og et falsk Alunta (fetch). Der sendes og hentes intet
 * udefra.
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
  addDaysToDateStr,
  addMonthsToDateStr,
  copenhagenToday,
  copenhagenWallTime,
} from "@/lib/time/copenhagen";
import { isolatedTestDatabase, testPostgres } from "@/test/test-db";

const h = vi.hoisted(() => ({
  db: undefined as unknown,
  /** Svaret fra mailtjenesten; kan også ændre noget imens. */
  send: undefined as
    | ((to: string) => Promise<{ statusCode: number } | null>)
    | undefined,
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return h.db;
  },
}));
vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: unknown) => handler,
}));
vi.mock("@/lib/resend", async (original) => ({
  ...(await original<typeof import("@/lib/resend")>()),
  resend: {
    emails: {
      send: async ({ to }: { to: string }) => {
        const error = (await h.send?.(to)) ?? null;
        return {
          data: error ? null : { id: randomUUID() },
          error,
          headers: null,
        };
      },
    },
  },
}));

// Dag 0 er 11. januar 2027. Prøven slutter på dag 12, og kortet trækkes på 13.
const at = (day: number, hour = 9) =>
  copenhagenWallTime(2027, 1, 11 + day, hour);
const dateOf = (day: number) => addDaysToDateStr("2027-01-11", day);
const dayOf = (instant: Date) =>
  Math.round(
    (Date.parse(copenhagenToday(instant)) - Date.parse(dateOf(0))) / 86_400_000,
  );
const TRIAL_END = 12;

const WEEK = "first_payment_7d";
const DAY = "first_payment_1d";
const DRIP = "drip_upgrade_reminder";
const TYPES = [
  WEEK,
  DAY,
  DRIP,
  "plan_ending",
  "plan_ended",
  "dunning_warning",
  "dunning_urgent",
];
type Sent = (string | number)[][];

interface AluntaState {
  status: string;
  end_date: string | null;
  trial?: { end_date: string; is_active: boolean };
}
const running: AluntaState = { status: "active", end_date: null };
const endsOn = (day: number) => `${dateOf(day)}T22:59:59.999999Z`;

const database = isolatedTestDatabase();
const pg = testPostgres({ database: database.name, max: 6 });
const db = drizzle(pg, { schema });
const fake = new Map<string, AluntaState>();
let down = false;
/** Så meget lægges til uret ved hvert opslag hos Alunta. */
let slowMs = 0;
let elapsed = 0;

const answer = (url: string): Response => {
  if (down) return new Response("nede", { status: 503 });
  const id =
    /(?:subscriptions\/sub|customers\/cust|customer_uuid=cust)-([\w-]+?)(?:[/?&]|$)/.exec(
      url,
    )?.[1];
  const state = fake.get(id ?? "");
  // Ingen åben faktura: rykkeren linker til abonnementssiden.
  if (url.includes("/invoices?")) return Response.json({ data: [] });
  if (!state) return Response.json({}, { status: 404 });
  const customer = { uuid: `cust-${id}` };
  const sub = {
    uuid: `sub-${id}`,
    ...state,
    start_date: `${dateOf(0)}T00:00:00.000000Z`,
    interval: 1,
    currency: "DKK",
    binding_months: null,
    trial: state.trial ?? {
      end_date: dateOf(TRIAL_END),
      is_active: copenhagenToday() <= dateOf(TRIAL_END),
    },
    customer,
  };
  if (url.includes("/subscriptions?")) return Response.json({ data: [sub] });
  if (url.includes("/subscriptions/")) return Response.json({ data: sub });
  const start = dateOf(TRIAL_END + 1);
  return Response.json({
    data: {
      estimated: false,
      invoices: [
        {
          collection: "automatic",
          estimated: false,
          invoice: {
            currency: "DKK",
            total: 9900,
            vat: 2475,
            total_with_vat: 12375,
            invoice_lines: [
              {
                type: "subscription",
                is_proration: false,
                subscription_uuid: sub.uuid,
                plan_uuid: "plan-solo",
                period_start: start,
                period_end: addDaysToDateStr(addMonthsToDateStr(start, 1), -1),
              },
            ],
          },
        },
      ],
      charges: [{ currency: "DKK", amount: 12375, charge_date: start }],
    },
  });
};

type Local = Partial<typeof schema.subscriptions.$inferInsert>;
async function addCustomer(id: string) {
  fake.set(id, running);
  await db.insert(schema.users).values({
    id,
    name: "Kim",
    email: `${id}@kunde-post.dk`,
    emailVerified: true,
    brand: "timetrack",
    createdAt: at(-20),
  });
  await db
    .insert(schema.organizations)
    .values({ id: `org-${id}`, name: "Org", slug: id, brand: "timetrack" });
  await db.insert(schema.members).values({
    id: `m-${id}`,
    organizationId: `org-${id}`,
    userId: id,
    role: "owner",
    createdAt: at(-20),
  });
  const [{ subId }] = await db
    .insert(schema.subscriptions)
    .values({
      userId: id,
      organizationId: `org-${id}`,
      billingCycle: "monthly",
      status: "trialing",
      isTrial: true,
      trialStartsAt: at(0, 10),
      trialEndsAt: new Date(dateOf(TRIAL_END)),
      aluntaSubscriptionId: `sub-${id}`,
      aluntaCustomerId: `cust-${id}`,
    })
    .returning({ subId: schema.subscriptions.id });
  return subId;
}
const update = (id: string, local: Local) =>
  db
    .update(schema.subscriptions)
    .set(local)
    .where(eq(schema.subscriptions.userId, id));

/** Ryd kunderne, så hver prøve har sine egne. */
async function clear() {
  await db.delete(schema.subscriptions);
  await db.delete(schema.emailDeliveryLogs);
  await db.delete(schema.users);
  await db.delete(schema.organizations);
  fake.clear();
}

const sentTo = async (id: string): Promise<Sent> =>
  (
    await db.query.sentEmails.findMany({
      where: eq(schema.sentEmails.userId, id),
    })
  )
    .filter(({ emailType }) => TYPES.includes(emailType))
    .map(({ emailType, sentAt }) => [dayOf(sentAt), emailType])
    .sort(([a], [b]) => Number(a) - Number(b));

interface Run {
  metadata?: { errors?: { id?: string; error: string }[] };
}
async function run(job: "trial-reminder" | "drip-emails" | "dunning") {
  const { GET } = await {
    "trial-reminder": () => import("./trial-reminder/route"),
    "drip-emails": () => import("./drip-emails/route"),
    dunning: () => import("./dunning/route"),
  }[job]();
  return (GET as unknown as (r: Request) => Promise<Run>)(
    new Request("http://localhost/api/cron"),
  );
}
const errorsOf = ({ metadata }: Run, label = "") =>
  (metadata?.errors ?? []).filter(({ error }) => error.startsWith(label));

/** En hel dag: kl. 9 begge job, dunning kl. 10, og drip-emails to gange til. */
async function wholeDay(day: number) {
  vi.setSystemTime(at(day));
  const morning = await run("trial-reminder");
  await run("drip-emails");
  for (const hour of [10, 15]) {
    vi.setSystemTime(at(day, hour));
    await run("drip-emails");
    if (hour === 10) await run("dunning");
  }
  return morning;
}

const enabled = !!process.env.TEST_DATABASE_URL;

beforeAll(async () => {
  if (!enabled) return;
  h.db = db;
  await database.create();
  vi.useFakeTimers({ toFake: ["Date"], now: at(0) });
  const { __setAluntaRetryDelaysForTests } = await import("@/lib/alunta");
  __setAluntaRetryDelaysForTests([]);
});
beforeEach(() => {
  down = false;
  slowMs = 0;
  elapsed = 0;
  h.send = undefined;
  for (const [key, value] of Object.entries({
    ALUNTA_API_KEY: "cloud-key",
    ALUNTA_PLAN_MONTHLY: "plan-solo",
    NEXT_PUBLIC_BRAND: "timetrack",
    RESEND_API_KEY: "re_test",
    NEXT_PUBLIC_APP_URL: "https://app.example.com",
    WIN_BACK_EMAILS_FROM: undefined,
    FIRST_PAYMENT_NOTICE_FROM: at(0).toISOString(),
    PLAN_END_NOTICE_FROM: undefined,
    DUNNING_INVOICE_LINK_FROM: undefined,
  }))
    vi.stubEnv(key, value);
  vi.stubGlobal("fetch", async (url: string) => {
    elapsed += slowMs;
    return answer(String(url));
  });
  const now = performance.now.bind(performance);
  vi.spyOn(performance, "now").mockImplementation(() => now() + elapsed);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterAll(async () => {
  if (!enabled) return;
  vi.useRealTimers();
  await pg.end();
  await database.drop();
});

const both: Sent = [
  [6, WEEK],
  [12, DAY],
];
const COMBOS = [false, true].flatMap((first) =>
  [false, true].flatMap((plan) =>
    [false, true].map((dunning) => ({ first, plan, dunning })),
  ),
);

describe.skipIf(!enabled)("de tre startdatoer sammen", () => {
  it.each(COMBOS)(
    "første betaling $first, abonnement slutter $plan, betalingslink $dunning",
    async ({ first, plan, dunning }) => {
      await clear();
      const on = at(0).toISOString();
      vi.stubEnv("FIRST_PAYMENT_NOTICE_FROM", first ? on : undefined);
      vi.stubEnv("PLAN_END_NOTICE_FROM", plan ? on : undefined);
      vi.stubEnv("DUNNING_INVOICE_LINK_FROM", dunning ? on : undefined);
      const ids = [
        "betaler",
        "opsagt-i-proeven",
        "opsagt-efter-betaling",
        "kort-afvist",
        "kort-afvist-og-opsagt",
      ];
      for (const id of ids) await addCustomer(id);
      const paid: Local = { status: "active", isTrial: false };
      const refused: Local = {
        status: "past_due",
        isTrial: false,
        pastDueSince: at(13, 6),
      };
      const events: Record<number, () => Promise<unknown>> = {
        8: () => {
          fake.set("opsagt-i-proeven", {
            status: "under_cancellation",
            end_date: endsOn(TRIAL_END),
          });
          return update("opsagt-i-proeven", {
            cancelAtPeriodEnd: true,
            canceledAt: at(8, 16),
          });
        },
        13: async () => {
          await update("opsagt-i-proeven", { status: "canceled" });
          await update("betaler", paid);
          await update("opsagt-efter-betaling", paid);
          await update("kort-afvist", refused);
          await update("kort-afvist-og-opsagt", refused);
        },
        14: () => {
          fake.set("opsagt-efter-betaling", {
            status: "under_cancellation",
            end_date: endsOn(43),
          });
          return update("opsagt-efter-betaling", {
            cancelAtPeriodEnd: true,
            canceledAt: at(14, 16),
          });
        },
        15: () =>
          update("kort-afvist-og-opsagt", {
            cancelAtPeriodEnd: true,
            canceledAt: at(15, 16),
          }),
        // Aluntas besked om opsigelsen kommer først dagen efter.
        16: () =>
          update("kort-afvist-og-opsagt", {
            status: "canceled",
            pastDueSince: null,
          }),
        // Lukkes af Alunta-webhooken, når tiden til at betale er gået.
        22: () =>
          update("kort-afvist", { status: "canceled", pastDueSince: null }),
        43: () => {
          fake.set("opsagt-efter-betaling", {
            status: "cancelled",
            end_date: endsOn(43),
          });
          return update("opsagt-efter-betaling", { status: "canceled" });
        },
      };
      for (let day = 5; day <= 46; day++) {
        await wholeDay(day);
        await events[day]?.();
      }

      const before: Sent = first ? both : [[6, DRIP]];
      const got = Object.fromEntries(
        await Promise.all(ids.map(async (id) => [id, await sentTo(id)])),
      );
      expect(got).toEqual({
        betaler: before,
        // Kun mailen fra før opsigelsen.
        "opsagt-i-proeven": before.slice(0, 1),
        "opsagt-efter-betaling": [
          ...before,
          ...(plan
            ? [
                [37, "plan_ending"],
                [44, "plan_ended"],
              ]
            : []),
        ],
        "kort-afvist": [
          ...before,
          [16, "dunning_warning"],
          [dunning ? 18 : 20, "dunning_urgent"],
        ],
        // Ingen rykker, mens Aluntas besked er på vej, og ingen bagefter.
        "kort-afvist-og-opsagt": before,
      });
    },
    120_000,
  );

  it("slukkes varslet midt i prøven, kommer den neutrale mail ikke oveni", async () => {
    await clear();
    await addCustomer("varslet");
    await wholeDay(6);
    vi.stubEnv("FIRST_PAYMENT_NOTICE_FROM", undefined);
    await addCustomer("ny");
    for (const day of [7, 8, 9, 10, 11, 12, 13]) await wholeDay(day);
    expect(await sentTo("varslet")).toEqual([[6, WEEK]]);
    expect(await sentTo("ny")).toEqual([[7, DRIP]]);
  });

  it("tændes varslet igen, fortsætter det uden at gentage noget", async () => {
    await clear();
    await addCustomer("igen");
    await wholeDay(6);
    vi.stubEnv("FIRST_PAYMENT_NOTICE_FROM", undefined);
    for (const day of [7, 8, 9]) await wholeDay(day);
    vi.stubEnv("FIRST_PAYMENT_NOTICE_FROM", at(0).toISOString());
    for (const day of [10, 11, 12, 13]) await wholeDay(day);
    expect(await sentTo("igen")).toEqual(both);
  });

  it("flyttes startdatoen midt i prøven, kommer der heller ikke en mail til", async () => {
    await clear();
    await addCustomer("flyttet");
    await wholeDay(6);
    vi.stubEnv("FIRST_PAYMENT_NOTICE_FROM", at(7, 0).toISOString());
    for (const day of [7, 8, 9, 10, 11, 12, 13]) await wholeDay(day);
    expect(await sentTo("flyttet")).toEqual([[6, WEEK]]);
  });
});

// Betalingen fejler på dag 13 kl. 6, så adgangen lukkes på dag 20 kl. 6.
const cancelledOn = (day: number): Local => ({
  cancelAtPeriodEnd: true,
  canceledAt: at(day, 16),
});
const REMINDERS: {
  id: string;
  /** Står på rækken, når betalingen fejler. */
  local?: Local;
  /** Ændres efter dagens kørsel. */
  events?: Record<number, Local>;
  brand?: "timewren";
  off: Sent;
  on: Sent;
}[] = [
  {
    id: "ikke-opsagt",
    off: [
      [16, "dunning_warning"],
      [20, "dunning_urgent"],
    ],
    on: [
      [16, "dunning_warning"],
      [18, "dunning_urgent"],
    ],
  },
  {
    // Stripe holder rækken i restance, så her er rykkerne den eneste advarsel.
    id: "stripe-opsagt",
    brand: "timewren",
    local: { aluntaSubscriptionId: null, stripeSubscriptionId: "sub_test" },
    events: { 15: cancelledOn(15) },
    off: [
      [16, "dunning_warning"],
      [20, "dunning_urgent"],
    ],
    on: [
      [16, "dunning_warning"],
      [18, "dunning_urgent"],
    ],
  },
  {
    id: "opsigelse-fortrudt",
    events: {
      14: cancelledOn(14),
      15: { cancelAtPeriodEnd: false, canceledAt: null },
    },
    off: [
      [16, "dunning_warning"],
      [20, "dunning_urgent"],
    ],
    on: [
      [16, "dunning_warning"],
      [18, "dunning_urgent"],
    ],
  },
  {
    // Genoptaget, men beskeden gik tabt: feltet er fra en tidligere opsigelse.
    id: "foraeldet-felt",
    local: cancelledOn(3),
    off: [
      [16, "dunning_warning"],
      [20, "dunning_urgent"],
    ],
    on: [
      [16, "dunning_warning"],
      [18, "dunning_urgent"],
    ],
  },
  {
    id: "foraeldet-felt-uden-dato",
    local: { cancelAtPeriodEnd: true, canceledAt: null },
    off: [
      [16, "dunning_warning"],
      [20, "dunning_urgent"],
    ],
    on: [
      [16, "dunning_warning"],
      [18, "dunning_urgent"],
    ],
  },
  {
    // Aluntas besked kommer aldrig: rykkerne begynder igen efter to døgn.
    id: "besked-udebliver",
    events: { 15: cancelledOn(15) },
    off: [
      [18, "dunning_warning"],
      [20, "dunning_urgent"],
    ],
    on: [[18, "dunning_urgent"]],
  },
  {
    // Midt i et forløb: den sidste advarsel falder ikke bort. Med betalingslink
    // kommer den før lukningen, uden kommer den ved kørslen lige efter, som før.
    id: "opsagt-efter-paamindelsen",
    events: { 16: cancelledOn(16) },
    off: [
      [16, "dunning_warning"],
      [20, "dunning_urgent"],
    ],
    on: [
      [16, "dunning_warning"],
      [19, "dunning_urgent"],
    ],
  },
  {
    // For sent til at vente: kørslen på dag 19 er den sidste før lukningen.
    id: "opsagt-sent",
    events: { 17: cancelledOn(17) },
    off: [
      [16, "dunning_warning"],
      [20, "dunning_urgent"],
    ],
    on: [
      [16, "dunning_warning"],
      [18, "dunning_urgent"],
    ],
  },
];

describe.skipIf(!enabled)("rykkere, når abonnementet er opsagt", () => {
  it.each([
    ["uden betalingslink", "off", undefined],
    ["med betalingslink", "on", at(0).toISOString()],
  ] as const)(
    "ingen mister adgang uden besked, %s",
    async (_name, mode, from) => {
      await clear();
      vi.stubEnv("DUNNING_INVOICE_LINK_FROM", from);
      vi.stubEnv("MULTIBRAND_ENABLED", "1");
      vi.stubEnv("TIMEWREN_APP_ENABLED", "1");
      for (const { id, local, brand } of REMINDERS) {
        await addCustomer(id);
        if (brand)
          await db
            .update(schema.users)
            .set({ brand })
            .where(eq(schema.users.id, id));
        await update(id, {
          status: "past_due",
          isTrial: false,
          pastDueSince: at(13, 6),
          ...local,
        });
      }
      for (let day = 13; day <= 24; day++) {
        vi.setSystemTime(at(day, 10));
        await run("dunning");
        for (const { id, events } of REMINDERS)
          if (events?.[day]) await update(id, events[day]);
      }
      const got = await Promise.all(
        REMINDERS.map(async ({ id }) => [id, await sentTo(id)]),
      );
      expect(Object.fromEntries(got)).toEqual(
        Object.fromEntries(REMINDERS.map((c) => [c.id, c[mode]])),
      );
    },
  );
});

describe.skipIf(!enabled)("varslet, når noget går galt", () => {
  it("stopper, når tiden er brugt, og tager resten i de næste kørsler", async () => {
    await clear();
    const ids = ["a", "b", "c", "d", "e"].map((x) => `langsom-${x}`);
    for (const id of ids) await addCustomer(id);
    slowMs = 90_000;
    vi.setSystemTime(at(6));
    const first = await run("trial-reminder");
    const count = async () =>
      (await Promise.all(ids.map(sentTo))).filter((s) => s.length > 0).length;
    // Tre opslag pr. kunde: den første når det på 4,5 minut.
    expect(await count()).toBe(1);
    expect(errorsOf(first, "first_payment: The run stopped")).toHaveLength(1);
    for (let hour = 10; hour <= 19; hour++) {
      vi.setSystemTime(at(6, hour));
      await run("drip-emails");
    }
    for (const id of ids) expect(await sentTo(id)).toEqual([[6, WEEK]]);
  });

  it("mange langsomme varsler tager ikke tiden fra meldingen", async () => {
    await clear();
    for (const x of ["a", "b", "c", "d", "e"]) await addCustomer(`koe-${x}`);
    const id = await addCustomer("glemt");
    await update("glemt", { trialEndsAt: new Date(dateOf(5)) });
    fake.set("glemt", {
      ...running,
      trial: { end_date: dateOf(5), is_active: false },
    });
    slowMs = 90_000;
    vi.setSystemTime(at(6));
    const result = await run("trial-reminder");
    expect(errorsOf(result, "first_payment_missed").map((e) => e.id)).toEqual([
      id,
    ]);
    // Varslerne får resten af tiden.
    expect(errorsOf(result, "first_payment: The run stopped")).toHaveLength(1);
    const sent = await Promise.all(
      ["a", "b", "c", "d", "e"].map((x) => sentTo(`koe-${x}`)),
    );
    expect(sent.flat()).toEqual([[6, WEEK]]);
  });

  it("svarer Alunta for langsomt tre morgener, meldes alle alligevel", async () => {
    await clear();
    const ids: string[] = [];
    for (const x of ["a", "b", "c", "d", "e"])
      ids.push(await addCustomer(`sen-melding-${x}`));
    slowMs = 240_000;
    const missed: (string | undefined)[][] = [];
    for (const day of [13, 14, 15]) {
      vi.setSystemTime(at(day));
      const result = await run("trial-reminder");
      missed.push(errorsOf(result, "first_payment_missed").map((e) => e.id));
    }
    // Én pr. morgen, og resten uden opslag den sidste dag.
    expect(missed.map((m) => m.length)).toEqual([1, 1, 3]);
    expect(missed.flat().sort()).toEqual(ids.sort());
  });

  it("drip-emails lader kunderne vente, når tiden er brugt", async () => {
    await clear();
    const ids = ["a", "b", "c"].map((x) => `venter-${x}`);
    for (const id of ids) await addCustomer(id);
    slowMs = 90_000;
    vi.setSystemTime(at(7));
    await run("drip-emails");
    const sent = async () => (await Promise.all(ids.map(sentTo))).flat();
    expect(await sent()).toEqual([[7, WEEK]]);
    slowMs = 0;
    vi.setSystemTime(at(7, 10));
    await run("drip-emails");
    expect(await sent()).toEqual([
      [7, WEEK],
      [7, WEEK],
      [7, WEEK],
    ]);
  });

  it("venter højst 45 sekunder på Alunta for én kunde", async () => {
    await clear();
    const id = await addCustomer("haenger");
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    const real = globalThis.setTimeout;
    const waits: (number | undefined)[] = [];
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      work: () => void,
      ms?: number,
    ) => {
      const hurry = ms === 45_000;
      if (hurry) waits.push(ms);
      return real(work, hurry ? 0 : ms);
    }) as typeof setTimeout);
    vi.setSystemTime(at(6));
    const result = await run("trial-reminder");
    expect(waits).toHaveLength(1);
    expect(errorsOf(result, "first_payment").map((e) => e.id)).toEqual([id]);
  });

  it("en databasefejl hos én kunde stopper ikke meldingen om de andre", async () => {
    await clear();
    const broken = await addCustomer("melding-a");
    const others = [await addCustomer("melding-b"), await addCustomer("c")];
    await pg.unsafe(`
      create function fail_report() returns trigger language plpgsql as
        $$ begin raise exception 'databasefejl'; end $$;
      create trigger fail_report before insert on email_delivery_logs
        for each row when (
          new.user_id = 'melding-a' and new.status = 'reported'
        ) execute function fail_report();
    `);
    const missed = async (day: number) => {
      vi.setSystemTime(at(day));
      const result = await run("trial-reminder");
      return {
        missed: errorsOf(result, "first_payment_missed").map(({ id }) => id),
        broken: errorsOf(result, "first_payment_report").map(({ id }) => id),
      };
    };
    try {
      const first = await missed(13);
      expect(first.missed.sort()).toEqual(others.sort());
      expect(first.broken).toEqual([broken]);
    } finally {
      await pg.unsafe("drop function fail_report cascade");
    }
    // Dagen efter er kun den manglende tilbage.
    expect(await missed(14)).toEqual({ missed: [broken], broken: [] });
    expect(await missed(15)).toEqual({ missed: [], broken: [] });
  });

  it("melder også, når kørslen dagen efter prøven udebliver", async () => {
    await clear();
    const id = await addCustomer("udeblevet");
    vi.setSystemTime(at(15));
    const result = await run("trial-reminder");
    expect(errorsOf(result, "first_payment_missed").map((e) => e.id)).toEqual([
      id,
    ]);
  });

  it("svarer Alunta ikke, meldes kunden senest på den sidste dag", async () => {
    await clear();
    const id = await addCustomer("uden-svar");
    down = true;
    const labels: string[][] = [];
    for (const day of [13, 14, 15]) {
      vi.setSystemTime(at(day));
      const errors = errorsOf(await run("trial-reminder"));
      expect(errors.every((e) => e.id === id)).toBe(true);
      labels.push(
        errors
          .map(({ error }) => error.split(":")[0])
          .filter((label) => label !== "first_payment"),
      );
    }
    expect(labels).toEqual([
      ["first_payment_report"],
      ["first_payment_report"],
      ["first_payment_missed"],
    ]);
  });

  it("et forsøg, der har mistet sit krav, ændrer ikke udfaldet", async () => {
    await clear();
    await addCustomer("overtaget");
    // En anden kørsel har overtaget kravet, mens vores forsøg hang.
    h.send = async () => {
      await db
        .update(schema.emailDeliveryLogs)
        .set({ status: "sending", sentAt: new Date(Date.now() + 1000) })
        .where(eq(schema.emailDeliveryLogs.userId, "overtaget"));
      return { statusCode: 422 };
    };
    vi.setSystemTime(at(6));
    await run("trial-reminder");
    const [row] = await db.query.emailDeliveryLogs.findMany();
    expect(row).toMatchObject({ templateType: WEEK, status: "sending" });
  });

  it("de 15 minutter regnes fra kravet, ikke fra kørslens start", async () => {
    await clear();
    await addCustomer("sen");
    vi.setSystemTime(at(6));
    // Kørslen er 20 minutter om at nå kunden, og så dør den midt i mailen.
    const late = at(6).getTime() + 20 * 60_000;
    vi.stubGlobal("fetch", async (url: string) => {
      vi.setSystemTime(late);
      return answer(String(url));
    });
    let claimedAt: Date | undefined;
    h.send = async () => {
      [{ sentAt: claimedAt }] = await db.query.emailDeliveryLogs.findMany();
      return null;
    };
    await run("trial-reminder");
    expect(claimedAt?.getTime()).toBe(late);
  });

  it("drip-emails kl. 9 skriver i loggen, hvilken kunde der ikke kunne slås op", async () => {
    await clear();
    const id = await addCustomer("nede");
    down = true;
    vi.setSystemTime(at(7));
    const result = await run("drip-emails");
    expect(errorsOf(result, "first_payment").map((e) => e.id)).toEqual([id]);
  });
});
