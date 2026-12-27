/**
 * INTEGRATION: varslet før den første betaling hos Alunta. trial-reminder og
 * drip-emails køres kl. 9 dansk tid hver dag i simuleret tid (sommertiden
 * begynder på dag 8), trial-reminder to gange samtidig, med de rigtige
 * afsendere, en falsk mailtransport og et falsk Alunta (fetch). Der sendes og
 * hentes intet udefra.
 *
 * Kører kun med TEST_DATABASE_URL sat (`npm run db:migrate`).
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import {
  addDaysToDateStr,
  addMonthsToDateStr,
  copenhagenToday,
  copenhagenWallTime,
} from "@/lib/time/copenhagen";
import { isolatedTestDatabase, testPostgres } from "@/test/test-db";

interface Mail {
  to: string;
  subject: string;
  text?: string;
  headers?: unknown;
}
const h = vi.hoisted(() => ({
  db: undefined as unknown,
  mails: [] as Mail[],
  attempts: [] as { to: string; key?: string }[],
  answer: (_to: string, _key?: string): { statusCode: number | null } | null =>
    null,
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
      send: async (mail: Mail, options?: { idempotencyKey?: string }) => {
        h.attempts.push({ to: mail.to, key: options?.idempotencyKey });
        const error = h.answer(mail.to, options?.idempotencyKey);
        if (error) return { data: null, error, headers: null };
        h.mails.push(mail);
        return { data: { id: randomUUID() }, error: null, headers: null };
      },
    },
  },
}));

// Dag 0 er 20. marts 2027.
const at = (day: number, hour = 9) =>
  copenhagenWallTime(2027, 3, 20 + day, hour);
const dateOf = (day: number) => addDaysToDateStr("2027-03-20", day);
const dayOf = (instant: Date) =>
  Math.round(
    (Date.parse(copenhagenToday(instant)) - Date.parse(dateOf(0))) / 86_400_000,
  );

interface FakeSubscription {
  /** Prøvens sidste dag; betalingen er dagen efter. */
  trialEnd: number;
  net: number;
  cancelled?: boolean;
  status?: string;
  currency?: string;
  /** Mangler prisen, eller svarer Alunta ikke? */
  noPrice?: boolean;
  /** Ekstra pladser i et særskilt abonnement, eller faktura uden korttræk. */
  seats?: boolean;
  /** Ekstra pladser, der fornyes en anden dag og ikke står på fakturaen. */
  seatsOtherDay?: boolean;
  invoiced?: boolean;
  downOnDay?: number;
  cancelledOnDay?: number;
}
type Local = Partial<typeof schema.subscriptions.$inferInsert>;

const WEEK = "first_payment_7d";
const DAY = "first_payment_1d";
const DRIP = "drip_upgrade_reminder";
const BOTH = [
  [6, WEEK],
  [12, DAY],
];

/** Prøven slutter på dag 12, og kortet trækkes på dag 13, medmindre andet. */
const CASES: {
  id: string;
  alunta?: Partial<FakeSubscription>;
  local?: Local;
  brand?: "timewren";
  optedOut?: boolean;
  dripSent?: boolean;
  locale?: string;
  /** Et varsel, der står i loggen i forvejen (kun med varslet tændt). */
  logged?: { day: number; hour?: number; metadata: unknown };
  /** Planen vælges efter kørslen denne dag. */
  chosenAfter?: number;
  /** Ændres hos Alunta (og med `synced` også hos os) efter kørslen `day`. */
  change?: { day: number; to: Partial<FakeSubscription>; synced?: boolean };
  /** Afviste forsøg; kun varslerne har en nøgle. */
  mail?: (day: number, key?: string) => { statusCode: number | null } | null;
  on: (string | number)[][];
  /** Med varslet slukket: præcis som før. */
  off: (string | number)[][];
}[] = [
  { id: "almindelig", on: BOTH, off: [[6, DRIP]] },
  { id: "afmeldt-onboarding", optedOut: true, on: BOTH, off: [] },
  {
    id: "status-active",
    local: { status: "active" },
    on: BOTH,
    off: [[6, DRIP]],
  },
  {
    id: "valgt-3-dage-foer",
    chosenAfter: 9,
    on: [
      [10, WEEK],
      [12, DAY],
    ],
    off: [[10, DRIP]],
  },
  {
    // Ét varsel, ikke to dage i træk.
    id: "valgt-2-dage-foer",
    chosenAfter: 10,
    on: [[11, WEEK]],
    off: [[11, DRIP]],
  },
  {
    // Under et døgn før: kunden har lige set prisen ved købet.
    id: "valgt-paa-sidste-dag",
    chosenAfter: 12,
    on: [],
    off: [],
  },
  {
    id: "forlaenget",
    change: { day: 7, to: { trialEnd: 20 }, synced: true },
    on: [
      [6, WEEK],
      [14, WEEK],
      [20, DAY],
    ],
    off: [[6, DRIP]],
  },
  {
    id: "forlaenget-kun-hos-alunta",
    change: { day: 7, to: { trialEnd: 20 } },
    on: [[6, WEEK]],
    off: [[6, DRIP]],
  },
  {
    id: "afkortet",
    change: { day: 6, to: { trialEnd: 7 }, synced: true },
    on: [
      [6, WEEK],
      [7, DAY],
    ],
    off: [[6, DRIP]],
  },
  {
    id: "opsagt-hos-alunta",
    change: { day: 7, to: { cancelled: true } },
    on: [[6, WEEK]],
    off: [[6, DRIP]],
  },
  {
    id: "opsagt-hos-os",
    local: { cancelAtPeriodEnd: true },
    on: [],
    off: [],
  },
  {
    id: "ny-pris",
    change: { day: 7, to: { net: 14900 } },
    on: BOTH,
    off: [[6, DRIP]],
  },
  // Ændret hos Alunta efter gårsdagens kørsel: morgenens mail læser det nye.
  {
    id: "ny-pris-foer-foerste",
    change: { day: 5, to: { net: 14900 } },
    on: BOTH,
    off: [[6, DRIP]],
  },
  {
    id: "ny-pris-foer-sidste",
    change: { day: 11, to: { net: 14900 } },
    on: BOTH,
    off: [[6, DRIP]],
  },
  {
    // Webhooken er ikke nået frem, men Alunta har lige svaret "opsagt": den
    // neutrale siger også, at betalingen begynder, så kunden får ingen mail.
    id: "opsagt-foer-foerste",
    change: { day: 5, to: { cancelled: true } },
    on: [],
    off: [[6, DRIP]],
  },
  {
    id: "opsagt-foer-sidste",
    change: { day: 11, to: { cancelled: true } },
    on: [[6, WEEK]],
    off: [[6, DRIP]],
  },
  {
    // Fortryder kunden, er varslet stadig muligt.
    id: "opsigelse-fortrudt",
    alunta: { cancelled: true },
    change: { day: 8, to: { cancelled: false } },
    on: [
      [9, WEEK],
      [12, DAY],
    ],
    off: [[6, DRIP]],
  },
  {
    // En status, vi ikke kender, er ikke en opsigelse.
    id: "ukendt-status",
    alunta: { status: "pending" },
    on: [[6, DRIP]],
    off: [[6, DRIP]],
  },
  {
    id: "ny-pris-engelsk",
    locale: "en",
    change: { day: 7, to: { net: 14900 } },
    on: BOTH,
    off: [[6, DRIP]],
  },
  {
    // Varslet i går havde en anden pris, så det sidste kommer også.
    id: "valgt-2-dage-foer-ny-pris",
    chosenAfter: 10,
    change: { day: 11, to: { net: 14900 } },
    on: [
      [11, WEEK],
      [12, DAY],
    ],
    off: [[11, DRIP]],
  },
  {
    id: "valgt-2-dage-foer-ny-valuta",
    chosenAfter: 10,
    change: { day: 11, to: { currency: "EUR" } },
    on: [
      [11, WEEK],
      [12, DAY],
    ],
    off: [[11, DRIP]],
  },
  {
    id: "ny-valuta-og-pris",
    change: { day: 7, to: { currency: "EUR", net: 14900 } },
    on: BOTH,
    off: [[6, DRIP]],
  },
  {
    id: "ny-dato-og-pris",
    change: { day: 7, to: { trialEnd: 20, net: 14900 }, synced: true },
    on: [
      [6, WEEK],
      [14, WEEK],
      [20, DAY],
    ],
    off: [[6, DRIP]],
  },
  {
    // Kunden fik aldrig den gamle pris.
    id: "afvist-og-ny-pris",
    mail: (day) => (day === 6 ? { statusCode: 422 } : null),
    change: { day: 6, to: { net: 14900 } },
    on: [
      [7, WEEK],
      [12, DAY],
    ],
    off: [[7, DRIP]],
  },
  {
    // Vi ved ikke, om kunden fik den gamle pris.
    id: "uden-svar-og-ny-pris",
    mail: (day) => (day === 6 ? { statusCode: null } : null),
    change: { day: 7, to: { net: 14900 } },
    on: [[12, DAY]],
    off: [[7, DRIP]],
  },
  {
    id: "varsel-i-en-tidligere-proeve",
    logged: { day: -5, metadata: { amountMinor: 5000, currency: "DKK" } },
    on: BOTH,
    off: [[6, DRIP]],
  },
  {
    // Kl. 00.00 dansk tid den 21. marts er stadig den 20. i UTC.
    id: "varsel-ved-midnat",
    logged: {
      day: 1,
      hour: 0,
      metadata: { amountMinor: 5000, currency: "DKK" },
    },
    on: BOTH,
    off: [[6, DRIP]],
  },
  {
    id: "varsel-uden-gemt-beloeb",
    logged: { day: 1, metadata: null },
    on: BOTH,
    off: [[6, DRIP]],
  },
  {
    // Vores kopi har stadig den gamle dato, så kunden får den neutrale.
    id: "ny-dato-kun-hos-alunta-foer-foerste",
    change: { day: 5, to: { trialEnd: 20 } },
    on: [[6, DRIP]],
    off: [[6, DRIP]],
  },
  {
    id: "ny-dato-kun-hos-alunta-foer-sidste",
    change: { day: 11, to: { trialEnd: 20 } },
    on: [[6, WEEK]],
    off: [[6, DRIP]],
  },
  {
    id: "ny-dato-foer-foerste",
    change: { day: 5, to: { trialEnd: 20 }, synced: true },
    on: [
      [14, WEEK],
      [20, DAY],
    ],
    off: [[14, DRIP]],
  },
  {
    id: "ny-dato-foer-sidste",
    change: { day: 11, to: { trialEnd: 20 }, synced: true },
    on: [
      [6, WEEK],
      [14, WEEK],
      [20, DAY],
    ],
    off: [[6, DRIP]],
  },
  {
    id: "pris-mangler",
    alunta: { noPrice: true },
    on: [[6, DRIP]],
    off: [[6, DRIP]],
  },
  {
    // Varslet bliver først muligt efter den neutrale: stadig kun den ene.
    id: "pris-kommer-senere",
    alunta: { noPrice: true },
    change: { day: 8, to: { noPrice: false } },
    on: [[6, DRIP]],
    off: [[6, DRIP]],
  },
  {
    // Det første varsel er sendt, så den neutrale udebliver.
    id: "pris-forsvinder",
    change: { day: 7, to: { noPrice: true } },
    on: [[6, WEEK]],
    off: [[6, DRIP]],
  },
  {
    id: "ekstra-pladser",
    alunta: { seats: true },
    on: [[6, DRIP]],
    off: [[6, DRIP]],
  },
  {
    id: "ekstra-pladser-anden-dag",
    alunta: { seatsOtherDay: true },
    on: [[6, DRIP]],
    off: [[6, DRIP]],
  },
  {
    id: "faktura",
    alunta: { invoiced: true },
    on: [[6, DRIP]],
    off: [[6, DRIP]],
  },
  {
    // Den neutrale følger stadig fravalget.
    id: "pris-mangler-afmeldt",
    alunta: { noPrice: true },
    optedOut: true,
    on: [],
    off: [],
  },
  {
    id: "forlaenget-foer-varslet",
    change: { day: 3, to: { trialEnd: 20 } },
    on: [[6, DRIP]],
    off: [[6, DRIP]],
  },
  {
    id: "pris-mangler-og-forlaenget",
    alunta: { noPrice: true },
    change: { day: 7, to: { noPrice: false, trialEnd: 20 }, synced: true },
    on: [[6, DRIP]],
    off: [[6, DRIP]],
  },
  {
    id: "alunta-nede",
    alunta: { downOnDay: 6 },
    on: [[6, DRIP]],
    off: [[6, DRIP]],
  },
  {
    // Valgt sent, og Alunta svarer ikke på den sidste dag for den neutrale.
    id: "alunta-nede-sidste-dag",
    alunta: { downOnDay: 11 },
    chosenAfter: 10,
    on: [[11, DRIP]],
    off: [[11, DRIP]],
  },
  {
    id: "kun-varslet-afvist",
    mail: (_day, key) =>
      key?.startsWith("first_payment") ? { statusCode: 422 } : null,
    on: [[6, DRIP]],
    off: [[6, DRIP]],
  },
  {
    id: "neutral-uden-svar",
    alunta: { noPrice: true },
    change: { day: 6, to: { noPrice: false } },
    mail: (day) => (day === 6 ? { statusCode: null } : null),
    // Den neutrale kan være sendt på dag 6, så varslet kommer ikke.
    on: [[7, DRIP]],
    off: [[7, DRIP]],
  },
  {
    // Den neutrale kan være sendt, men gentages ikke: abonnementet er opsagt.
    id: "neutral-uden-svar-og-opsagt",
    alunta: { noPrice: true },
    change: { day: 6, to: { cancelled: true } },
    mail: (day) => (day === 6 ? { statusCode: null } : null),
    on: [],
    off: [[7, DRIP]],
  },
  {
    // Fortrydes opsigelsen, tages den neutrale igen.
    id: "neutral-uden-svar-og-opsagt-en-dag",
    alunta: { noPrice: true, cancelledOnDay: 7 },
    mail: (day) => (day === 6 ? { statusCode: null } : null),
    on: [[8, DRIP]],
    off: [[7, DRIP]],
  },
  {
    // Svarer Alunta ikke, kender vi ikke til en opsigelse.
    id: "neutral-uden-svar-og-alunta-nede",
    alunta: { noPrice: true, downOnDay: 7 },
    mail: (day) => (day === 6 ? { statusCode: null } : null),
    on: [[7, DRIP]],
    off: [[7, DRIP]],
  },
  {
    id: "mail-afvist",
    mail: (day) => (day === 6 ? { statusCode: 422 } : null),
    on: [
      [7, WEEK],
      [12, DAY],
    ],
    // Drip-jobbet prøver også igen dagen efter.
    off: [[7, DRIP]],
  },
  {
    // Intet svar: mailen kan være sendt, så den sendes ikke igen.
    id: "mail-uden-svar",
    mail: (day) => (day === 6 ? { statusCode: null } : null),
    on: [[12, DAY]],
    off: [[7, DRIP]],
  },
  {
    id: "proeve-fra-foer-startdatoen",
    local: { trialStartsAt: at(0, 8) },
    on: [[6, DRIP]],
    off: [[6, DRIP]],
  },
  {
    id: "har-faaet-den-neutrale",
    dripSent: true,
    on: [[1, DRIP]],
    off: [[1, DRIP]],
  },
  { id: "timewren", brand: "timewren", on: [[6, DRIP]], off: [[6, DRIP]] },
  {
    id: "koeb-i-appen",
    local: { storeProvider: "apple", storeStatus: "active" },
    on: [],
    off: [],
  },
];

describe.skipIf(!process.env.TEST_DATABASE_URL).each([
  ["tændt", "on", at(0).toISOString()],
  ["slukket", "off", undefined],
  ["slukket: datoen er i fremtiden", "off", at(60).toISOString()],
] as const)("varsel før første betaling, %s", (_name, mode, from) => {
  const database = isolatedTestDatabase();
  const pg = testPostgres({ database: database.name, max: 6 });
  const db = drizzle(pg, { schema });
  const fake = new Map<string, FakeSubscription>();
  const calls: { method: string; url: string }[] = [];
  const results: Record<string, unknown>[] = [];

  const answer = (url: string): Response => {
    const id =
      /(?:subscriptions\/sub|customers\/cust|customer_uuid=cust)-([\w-]+)/.exec(
        url,
      )?.[1];
    const sub = fake.get(id?.replace(/\/.*/, "") ?? "");
    if (!sub || !id) return Response.json({}, { status: 404 });
    const today = copenhagenToday();
    if (sub.downOnDay !== undefined && today === dateOf(sub.downOnDay))
      return new Response("nede", { status: 503 });
    const trialEnd = dateOf(sub.trialEnd);
    const currency = sub.currency ?? "DKK";
    const cancelled =
      sub.cancelled ||
      (sub.cancelledOnDay !== undefined &&
        today === dateOf(sub.cancelledOnDay));
    const customer = { uuid: `cust-${id}` };
    if (url.includes("/subscriptions?"))
      return Response.json({
        data: [
          { uuid: `sub-${id}`, status: "active", customer },
          ...(sub.seatsOtherDay
            ? [{ uuid: "sub-pladser", status: "active", customer }]
            : []),
        ],
      });
    if (url.includes("/subscriptions/"))
      return Response.json({
        data: {
          uuid: `sub-${id}`,
          status: sub.status ?? (cancelled ? "under_cancellation" : "active"),
          end_date: cancelled ? `${trialEnd}T21:59:59.999999Z` : null,
          interval: 1,
          currency,
          binding_months: null,
          trial: { end_date: trialEnd, is_active: today <= trialEnd },
          customer: { uuid: `cust-${id}` },
        },
      });
    const start = addDaysToDateStr(trialEnd, 1);
    const vat = sub.net / 4;
    return Response.json({
      data: {
        date: start,
        estimated: false,
        invoices: [
          {
            collection: "automatic",
            estimated: false,
            invoice: sub.noPrice
              ? null
              : {
                  currency,
                  total: sub.net,
                  vat,
                  total_with_vat: sub.net + vat,
                  invoice_lines: [
                    {
                      type: "subscription",
                      is_proration: false,
                      subscription_uuid: `sub-${id}`,
                      plan_uuid: "plan-solo",
                      period_start: start,
                      period_end: addDaysToDateStr(
                        addMonthsToDateStr(start, 1),
                        -1,
                      ),
                    },
                  ].flatMap((line) =>
                    sub.seats
                      ? [line, { ...line, subscription_uuid: "sub-pladser" }]
                      : [line],
                  ),
                },
          },
        ],
        charges: sub.invoiced
          ? []
          : [{ currency, amount: sub.net + vat, charge_date: start }],
      },
    });
  };

  beforeAll(async () => {
    h.db = db;
    h.mails = [];
    h.attempts = [];
    h.answer = (to, key) =>
      CASES.find(({ id }) => to === `${id}@kunde-post.dk`)?.mail?.(
        dayOf(new Date()),
        key,
      ) ?? null;
    await database.create();
    vi.useFakeTimers({ toFake: ["Date"], now: at(0) });
    for (const [key, value] of Object.entries({
      ALUNTA_API_KEY: "cloud-key",
      ALUNTA_PLAN_MONTHLY: "plan-solo",
      STRIPE_SECRET_KEY: "stripe-test-placeholder",
      NEXT_PUBLIC_BRAND: "timetrack",
      MULTIBRAND_ENABLED: "1",
      TIMEWREN_APP_ENABLED: "1",
      RESEND_API_KEY: "re_test",
      NEXT_PUBLIC_APP_URL: "https://app.example.com",
      WIN_BACK_EMAILS_FROM: undefined,
      FIRST_PAYMENT_NOTICE_FROM: from,
    }))
      vi.stubEnv(key, value);
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET", url: String(url) });
      return answer(String(url));
    });
    const { __setAluntaRetryDelaysForTests } = await import("@/lib/alunta");
    __setAluntaRetryDelaysForTests([]);

    for (const c of CASES) {
      fake.set(c.id, { trialEnd: 12, net: 9900, ...c.alunta });
      await db.insert(schema.users).values({
        id: c.id,
        name: "Kim",
        email: `${c.id}@kunde-post.dk`,
        emailVerified: true,
        brand: c.brand ?? "timetrack",
        locale: c.locale,
        createdAt: at(-20),
      });
      await db.insert(schema.organizations).values({
        id: `org-${c.id}`,
        name: "Org",
        slug: c.id,
        brand: c.brand ?? "timetrack",
      });
      await db.insert(schema.members).values({
        id: `m-${c.id}`,
        organizationId: `org-${c.id}`,
        userId: c.id,
        role: "owner",
        createdAt: at(-20),
      });
      await db.insert(schema.sessions).values({
        id: randomUUID(),
        userId: c.id,
        token: randomUUID(),
        expiresAt: at(90),
        createdAt: at(-1),
      });
      if (c.optedOut)
        await db
          .insert(schema.emailPreferences)
          .values({ userId: c.id, dripEmails: false });
      if (c.logged && mode === "on")
        await db.insert(schema.emailDeliveryLogs).values({
          userId: c.id,
          to: `${c.id}@kunde-post.dk`,
          subject: "",
          templateType: WEEK,
          status: "sent",
          sentAt: at(c.logged.day, c.logged.hour),
          metadata: c.logged.metadata,
        });
      if (c.dripSent)
        await db.insert(schema.sentEmails).values({
          userId: c.id,
          emailType: DRIP,
          recipientEmail: `${c.id}@kunde-post.dk`,
          sentAt: at(1),
        });
      await db.insert(schema.subscriptions).values({
        userId: c.id,
        organizationId: `org-${c.id}`,
        billingCycle: "monthly",
        status: "trialing",
        isTrial: true,
        trialStartsAt: at(0, 10),
        trialEndsAt: new Date(dateOf(12)),
        aluntaSubscriptionId:
          c.chosenAfter === undefined ? `sub-${c.id}` : null,
        ...c.local,
      });
    }

    const { GET: reminder } = await import("./trial-reminder/route");
    const { GET: drip } = await import("./drip-emails/route");
    const run = (GET: unknown) =>
      (GET as (r: Request) => Promise<Record<string, unknown>>)(
        new Request("http://localhost/api/cron"),
      );
    for (let day = 0; day <= 21; day++) {
      vi.setSystemTime(at(day));
      const [first, second] = await Promise.all([
        run(reminder),
        run(reminder),
        run(drip),
      ]);
      results.push(first, second);
      for (const { id, chosenAfter, change } of CASES) {
        if (chosenAfter === day)
          await db
            .update(schema.subscriptions)
            .set({ aluntaSubscriptionId: `sub-${id}` })
            .where(eq(schema.subscriptions.userId, id));
        if (change?.day !== day) continue;
        const next = { ...fake.get(id), ...change.to } as FakeSubscription;
        fake.set(id, next);
        if (change.synced)
          await db
            .update(schema.subscriptions)
            .set({ trialEndsAt: new Date(dateOf(next.trialEnd)) })
            .where(eq(schema.subscriptions.userId, id));
      }
    }
  }, 180_000);
  afterAll(async () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await pg.end();
    await database.drop();
  });

  const mailsTo = (id: string) =>
    h.mails.filter(
      ({ to, text }) =>
        to === `${id}@kunde-post.dk` &&
        /første betaling|first payment/i.test(text ?? ""),
    );

  it.each(CASES)("$id", async (c) => {
    // Før planen er valgt, får prøven jobbets almindelige påmindelser.
    const rows = (
      await db.query.sentEmails.findMany({
        where: eq(schema.sentEmails.userId, c.id),
      })
    )
      .filter(({ emailType }) => [WEEK, DAY, DRIP].includes(emailType))
      .map(({ emailType, sentAt }) => [dayOf(sentAt), emailType])
      .sort(([a], [b]) => Number(a) - Number(b));
    expect(rows).toEqual(c[mode]);
    expect(mailsTo(c.id)).toHaveLength(
      c[mode].filter(([, type]) => type !== DRIP).length,
    );
  });

  it("aldrig både varsel og neutral mail i samme prøve", async () => {
    const rows = await db.query.sentEmails.findMany();
    for (const { id } of CASES) {
      const types = rows
        .filter(({ userId }) => userId === id)
        .map(({ emailType }) => emailType);
      if (types.includes(DRIP)) {
        expect(types.filter((t) => t === DRIP)).toHaveLength(1);
        expect(types).not.toContain(WEEK);
        expect(types).not.toContain(DAY);
      }
    }
  });

  if (mode === "off") {
    it("slår intet op, skriver ingen krav og tæller intet ekstra", async () => {
      expect(calls).toEqual([]);
      const claims = await db.query.emailDeliveryLogs.findMany();
      expect(
        claims.filter(({ templateType }) =>
          [WEEK, DAY, DRIP].includes(templateType),
        ),
      ).toEqual([]);
      for (const { metadata } of results)
        expect(metadata).not.toHaveProperty("first_payment");
    });
    return;
  }

  it("læser kun hos Alunta", () => {
    expect(calls.length).toBeGreaterThan(0);
    for (const { method, url } of calls) {
      expect(method).toBe("GET");
      expect(url).toMatch(
        /\/((subscriptions|customers)\/[\w-]+|subscriptions\?customer_uuid=)/,
      );
    }
  });

  it("viser plan, pris, interval, dato og opsigelse, uden afmelding", () => {
    const [week, last] = mailsTo("almindelig");
    expect(week.subject).toContain("om 7 dage");
    expect(last.subject).toContain("om 1 dag");
    for (const mail of [week, last]) {
      const text = mail.text?.replace(/\s+/g, " ") ?? "";
      for (const part of [
        "Selvstændig",
        "123,75 kr. inkl. moms",
        "Hver måned",
        "2. april 2027",
        "senest 1. april 2027",
        "/dashboard/settings/subscription",
      ])
        expect(text).toContain(part);
      expect(text).not.toMatch(/afmeld|unsubscribe/i);
      expect(mail.headers).toBeUndefined();
    }
  });

  it.each([
    ["ny-pris-foer-foerste", "186,25", "186,25"],
    ["ny-pris", "123,75", "186,25"],
    ["ny-pris-foer-sidste", "123,75", "186,25"],
  ])("%s: hvert varsel har dagens pris", (id, first, second) => {
    const texts = mailsTo(id).map(({ text }) => text?.replace(/\s+/g, " "));
    expect(texts).toHaveLength(2);
    expect(texts[0]).toContain(`Første betaling: ${first} kr.`);
    expect(texts[1]).toContain(`Første betaling: ${second} kr.`);
  });

  it("nævner kun en ændret pris, når et sendt varsel i prøven havde en anden", () => {
    const changed = /(?:Beløbet er ændret|The amount has changed)\..*?\d{4}\./;
    const found = Object.fromEntries(
      CASES.flatMap(({ id }) => {
        const texts = mailsTo(id).map(
          ({ text }) =>
            changed.exec(text?.replace(/\s+/g, " ") ?? "")?.[0] ?? null,
        );
        return texts.some(Boolean) ? [[id, texts]] : [];
      }),
    );
    const since = (date: string) =>
      `Beløbet er ændret. Det var 123,75 kr., da du fik besked den ${date}.`;
    expect(found).toEqual({
      "ny-pris": [null, since("26. marts 2027")],
      "ny-pris-foer-sidste": [null, since("26. marts 2027")],
      "valgt-2-dage-foer-ny-pris": [null, since("31. marts 2027")],
      // Det sidste varsel har samme pris som det forrige.
      "ny-dato-og-pris": [null, since("26. marts 2027"), null],
      "varsel-ved-midnat": [
        "Beløbet er ændret. Det var 50,00 kr., da du fik besked den 21. marts 2027.",
        null,
      ],
      "ny-pris-engelsk": [
        null,
        "The amount has changed. It was DKK 123.75 when you were told on 26 March 2027.",
      ],
    });
  });

  it("varslerne om en flyttet betaling har kun den nye dato", () => {
    const [old, ...moved] = mailsTo("ny-dato-foer-sidste");
    expect(old.text).toContain("2. april 2027");
    for (const { text } of [...moved, ...mailsTo("ny-dato-foer-foerste")]) {
      expect(text).toContain("10. april 2027");
      expect(text).not.toContain("2. april 2027");
    }
  });

  it("et ukendt udfald prøves kun igen med samme nøgle samme dag", () => {
    const keys = h.attempts
      .filter(({ to }) => to === "mail-uden-svar@kunde-post.dk")
      .map(({ key }) => key)
      .filter((key) => key?.startsWith(WEEK));
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
  });

  it("tæller dem, der ikke kunne varsles", () => {
    const counts = results.map(
      ({ metadata }) =>
        (metadata as { first_payment: Record<string, number> }).first_payment,
    );
    expect(counts.some((c) => (c.price_unclear ?? 0) > 0)).toBe(true);
    expect(counts.some((c) => c.terms_unclear === 2)).toBe(true);
    expect(counts.some((c) => c.no_charge === 1)).toBe(true);
    expect(counts.some((c) => c.cancelled === 1)).toBe(true);
    expect(counts.some((c) => (c.failed ?? 0) > 0)).toBe(true);
    expect(results.some(({ itemsFailed }) => Number(itemsFailed) > 0)).toBe(
      true,
    );
  });
});
