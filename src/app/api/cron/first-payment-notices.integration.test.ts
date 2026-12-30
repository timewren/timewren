/**
 * INTEGRATION: varslet før den første betaling hos Alunta. trial-reminder og
 * drip-emails køres kl. 9 dansk tid hver dag i simuleret tid (sommertiden
 * begynder på dag 8), trial-reminder to gange samtidig, og drip-emails igen kl.
 * 10 og 15, med de rigtige
 * afsendere, en falsk mailtransport og et falsk Alunta (fetch). Der sendes og
 * hentes intet udefra.
 *
 * Kører kun med TEST_DATABASE_URL sat (`npm run db:migrate`).
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import {
  addDaysToDateStr,
  addMonthsToDateStr,
  copenhagenParts,
  copenhagenToday,
  copenhagenWallTime,
} from "@/lib/time/copenhagen";
import { isolatedTestDatabase, testPostgres } from "@/test/test-db";

interface Mail {
  to: string;
  subject: string;
  text?: string;
  html?: string;
  headers?: unknown;
}
const h = vi.hoisted(() => ({
  db: undefined as unknown,
  mails: [] as (Mail & { key?: string })[],
  attempts: [] as { to: string; key?: string }[],
  answer: (_to: string, _key?: string): { statusCode: number | null } | null =>
    null,
  /** Resend sender ikke samme nøgle igen i 24 timer. */
  accepted: new Map<string, { id: string; at: number; body: string }>(),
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
        const key = options?.idempotencyKey;
        const known = key ? h.accepted.get(key) : undefined;
        const body = JSON.stringify(mail);
        if (known && Date.now() - known.at < 86_400_000)
          return known.body === body
            ? { data: { id: known.id }, error: null, headers: null }
            : {
                data: null,
                error: { name: "invalid_idempotent_request", statusCode: 409 },
                headers: null,
              };
        h.mails.push({ ...mail, key });
        const id = randomUUID();
        if (key) h.accepted.set(key, { id, at: Date.now(), body });
        return { data: { id }, error: null, headers: null };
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
  /** Købt efter prøven: Alunta har ingen prøve. */
  noTrial?: boolean;
  /**
   * Andre måder, Alunta kunne vise en prøve på: væk, når den er slut, eller
   * altid (in)aktiv.
   */
  trial?: "gone-after" | "always-active" | "never-active";
  /** Kortet trækkes så mange dage senere end dagen efter prøven. */
  chargeDelay?: number;
  /** Opsagt efter betalingen: løber til og med denne dag. */
  cancelledUntil?: number;
  net: number;
  cancelled?: boolean;
  status?: string;
  currency?: string;
  /** Mangler prisen, eller svarer Alunta ikke? */
  noPrice?: boolean;
  /** Prisen mangler kun fra og med det første til det andet tidspunkt. */
  noPriceBetween?: [Date, Date];
  /** Ekstra pladser i et særskilt abonnement, eller faktura uden korttræk. */
  seats?: boolean;
  /** Ekstra pladser, der fornyes en anden dag og ikke står på fakturaen. */
  seatsOtherDay?: boolean;
  invoiced?: boolean;
  downOnDay?: number;
  /** Med `downOnDay`: svarer igen fra denne time eller efter denne dag. */
  downUntilHour?: number;
  downThroughDay?: number;
  /** Kun det andet opslag i kørslen på dette tidspunkt fejler. */
  failsSecondAt?: Date;
  cancelledOnDay?: number;
  cancelledFrom?: Date;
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
  /** En tidligere mail blev meldt som spam, så adressen er spærret. */
  suppressed?: boolean;
  unverified?: boolean;
  dripSent?: boolean;
  locale?: string;
  /** Et varsel, der står i loggen i forvejen (kun med varslet tændt). */
  logged?: { day: number; hour?: number; metadata: unknown };
  /** Planen vælges efter kørslen denne dag. */
  chosenAfter?: number;
  /** Ændres hos Alunta (og med `synced` også hos os) efter kørslen `day`. */
  change?: {
    day: number;
    to: Partial<FakeSubscription>;
    synced?: boolean;
    /** Ændres kun hos os. */
    local?: Local;
  };
  /** Afviste forsøg; kun varslerne har en nøgle. */
  mail?: (
    day: number,
    key?: string,
    hour?: number,
  ) => { statusCode: number | null } | null;
  /**
   * Kørslen kl. 9 dør, før den når kunden, eller midt i mailen, før eller
   * efter at Resend fik den.
   */
  crash?: {
    day: number;
    type: string;
    accepted: boolean;
    notReached?: true;
    /** Kravet er taget i denne time i stedet for kl. 9. */
    claimedHour?: number;
  };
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
    alunta: { cancelled: true },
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
    // Vores kopi har stadig den gamle dato, så den neutrale ville være
    // forkert. Forskellen meldes.
    id: "ny-dato-kun-hos-alunta-foer-foerste",
    change: { day: 5, to: { trialEnd: 20 } },
    on: [],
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
    on: [],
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
    // Kunden kan være opsagt, så vi venter med at sige noget.
    id: "alunta-nede",
    alunta: { downOnDay: 6 },
    on: [
      [7, WEEK],
      [12, DAY],
    ],
    off: [[6, DRIP]],
  },
  {
    // Valgt sent, og Alunta svarer ikke på den sidste dag for den neutrale.
    id: "alunta-nede-sidste-dag",
    alunta: { downOnDay: 11 },
    chosenAfter: 10,
    on: [[12, DAY]],
    off: [[11, DRIP]],
  },
  {
    id: "alunta-nede-om-morgenen",
    alunta: { downOnDay: 6, downUntilHour: 10 },
    on: BOTH,
    off: [[6, DRIP]],
  },
  {
    id: "alunta-nede-og-pris-mangler",
    alunta: { downOnDay: 11, downUntilHour: 15, noPrice: true },
    chosenAfter: 10,
    on: [[11, DRIP]],
    off: [[11, DRIP]],
  },
  {
    id: "alunta-nede-og-opsagt",
    alunta: { downOnDay: 6, downUntilHour: 10, cancelled: true },
    on: [],
    off: [[6, DRIP]],
  },
  {
    id: "alunta-nede-til-betalingen",
    alunta: { downOnDay: 5, downThroughDay: 13 },
    on: [],
    off: [[6, DRIP]],
  },
  {
    id: "sidste-afvist-om-morgenen",
    mail: (day, _key, hour) =>
      day === 12 && hour === 9 ? { statusCode: 422 } : null,
    on: BOTH,
    off: [[6, DRIP]],
  },
  {
    id: "sidste-afvist-hele-dagen",
    mail: (day) => (day === 12 ? { statusCode: 422 } : null),
    on: [[6, WEEK]],
    off: [[6, DRIP]],
  },
  {
    id: "ikke-naaet-paa-sidste-dag",
    crash: { day: 12, type: DAY, accepted: false, notReached: true },
    on: BOTH,
    off: [[6, DRIP]],
  },
  {
    // Med ekstra pladser kan kunden kun få den neutrale, og sidst dagen før.
    id: "neutral-afvist-sidste-dag",
    alunta: { seats: true },
    chosenAfter: 10,
    mail: (day) => (day === 11 ? { statusCode: 422 } : null),
    on: [],
    off: [],
  },
  {
    // Måske sendt, så den gentages ikke, men det skal ses.
    id: "neutral-doed-i-sidste-koersel",
    alunta: { noPrice: true },
    crash: { day: 6, type: DRIP, accepted: false, claimedHour: 15 },
    on: [],
    off: [[6, DRIP]],
  },
  {
    id: "doed-foer-varslet-er-sendt",
    crash: { day: 12, type: DAY, accepted: false },
    on: BOTH,
    off: [[6, DRIP]],
  },
  {
    id: "doed-efter-varslet-er-sendt",
    crash: { day: 12, type: DAY, accepted: true },
    on: BOTH,
    off: [[6, DRIP]],
  },
  {
    id: "doed-foer-den-neutrale-er-sendt",
    alunta: { noPrice: true },
    crash: { day: 6, type: DRIP, accepted: false },
    on: [[6, DRIP]],
    off: [[6, DRIP]],
  },
  {
    id: "doed-efter-den-neutrale-er-sendt",
    alunta: { noPrice: true },
    crash: { day: 6, type: DRIP, accepted: true },
    on: [[6, DRIP]],
    off: [[6, DRIP]],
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
    // Svarer Alunta ikke, kan kunden være opsagt.
    id: "neutral-uden-svar-og-alunta-nede",
    alunta: { noPrice: true, downOnDay: 7 },
    mail: (day) => (day === 6 ? { statusCode: null } : null),
    on: [[8, DRIP]],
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
    // Resend fik den neutrale, før kørslen døde. Varslet er muligt igen kl. 10.
    id: "neutral-doed-og-varsel-muligt",
    crash: { day: 6, type: DRIP, accepted: true },
    mail: (day, key, hour) =>
      day === 6 && hour === 9 && key?.startsWith(WEEK)
        ? { statusCode: 429 }
        : null,
    on: [[6, DRIP]],
    off: [[6, DRIP]],
  },
  {
    // Resend fik varslet, før kørslen døde. Kl. 10 er kun den neutrale mulig.
    id: "varsel-doed-og-pris-mangler-kl-10",
    alunta: { noPriceBetween: [at(6, 10), at(6, 15)] },
    crash: { day: 6, type: WEEK, accepted: true },
    on: BOTH,
    off: [[6, DRIP]],
  },
  {
    // Varslet kan være sendt, så den neutrale kommer ikke, men det meldes.
    id: "varsel-doed-og-pris-forsvundet",
    alunta: { noPriceBetween: [at(6, 10), at(60)] },
    crash: { day: 6, type: WEEK, accepted: false },
    on: [],
    off: [[6, DRIP]],
  },
  {
    // Afvist kl. 10, men det afbrudte forsøg kl. 9 kan stadig være sendt.
    id: "varsel-doed-og-afvist",
    alunta: { noPriceBetween: [at(6, 15), at(7)] },
    crash: { day: 6, type: WEEK, accepted: false },
    mail: (day, key, hour) =>
      day === 6 && hour === 10 && key?.startsWith(WEEK)
        ? { statusCode: 429 }
        : null,
    on: [[12, DAY]],
    off: [[6, DRIP]],
  },
  {
    // Den afbrudte neutrale sendes ikke igen, når kunden er opsagt imens.
    id: "neutral-doed-og-opsagt",
    alunta: { noPrice: true, cancelledFrom: at(6, 10) },
    crash: { day: 6, type: DRIP, accepted: false },
    on: [],
    off: [[6, DRIP]],
  },
  {
    // Kl. 10 svarer Alunta på det første opslag, men ikke på det andet.
    id: "alunta-svigter-ved-andet-opslag",
    alunta: {
      downOnDay: 11,
      downUntilHour: 10,
      noPrice: true,
      failsSecondAt: at(11, 10),
    },
    chosenAfter: 10,
    on: [[11, DRIP]],
    off: [[11, DRIP]],
  },
  {
    id: "adresse-spaerret",
    alunta: { noPrice: true },
    suppressed: true,
    on: [],
    off: [],
  },
  {
    // Også varslet springes over, og det skal ses, selv om den neutrale er
    // fravalgt.
    id: "adresse-spaerret-afmeldt",
    suppressed: true,
    optedOut: true,
    on: [],
    off: [],
  },
  {
    // Der var ingen betaling at varsle om, da prøven sluttede.
    id: "koebt-efter-proeven",
    alunta: { noTrial: true },
    // Fra tilmeldingen; Alunta har aldrig vist en prøve.
    local: { trialEndsAt: at(12, 10) },
    chosenAfter: 12,
    on: [],
    off: [],
  },
  {
    // Ingen mail endnu, men Alunta trækker først betalingen på dag 21.
    id: "flyttet-uden-mail",
    alunta: { trialEnd: 20, downOnDay: 5, downThroughDay: 11 },
    on: [],
    off: [[6, DRIP]],
  },
  {
    // Kravet kan ikke gemmes på dag 6. De andre kunder skal stadig have deres.
    id: "databasefejl-mens-kunden-venter",
    alunta: { downOnDay: 6 },
    on: [
      [7, WEEK],
      [12, DAY],
    ],
    off: [[6, DRIP]],
  },
  {
    // Kravet er en time gammelt ved dagens sidste kørsel.
    id: "neutral-doed-en-time-foer",
    alunta: { noPrice: true },
    crash: { day: 6, type: DRIP, accepted: false, claimedHour: 14 },
    on: [[6, DRIP]],
    off: [[6, DRIP]],
  },
  {
    // Resend fik den afbrudte, og de næste forsøg afvises: kunden får ikke
    // en til på dag 7, og heller ikke et varsel, men det meldes.
    id: "neutral-doed-og-afvist",
    alunta: { noPrice: true },
    change: { day: 6, to: { noPrice: false } },
    crash: { day: 6, type: DRIP, accepted: true },
    mail: (day, _key, hour) =>
      day === 6 && hour !== 9 ? { statusCode: 429 } : null,
    on: [],
    off: [[6, DRIP]],
  },
  {
    // Den neutrale følger også fravalget, når der prøves igen kl. 10.
    id: "alunta-nede-afmeldt",
    alunta: { downOnDay: 6, downUntilHour: 10, noPrice: true },
    optedOut: true,
    on: [],
    off: [],
  },
  {
    id: "alunta-nede-ubekraeftet",
    alunta: { downOnDay: 6, downUntilHour: 10, noPrice: true },
    unverified: true,
    on: [],
    off: [],
  },
  {
    // Det første varsel kom frem, men det sidste gik måske tabt.
    id: "sidste-doed-i-sidste-koersel",
    crash: { day: 12, type: DAY, accepted: false, claimedHour: 15 },
    on: [[6, WEEK]],
    off: [[6, DRIP]],
  },
  {
    // Afvist kl. 10, men kl. 15 lykkes det med samme nøgle.
    id: "neutral-doed-og-afvist-kl-10",
    alunta: { noPrice: true },
    crash: { day: 6, type: DRIP, accepted: false },
    mail: (day, _key, hour) =>
      day === 6 && hour === 10 ? { statusCode: 429 } : null,
    on: [[6, DRIP]],
    off: [[6, DRIP]],
  },
  {
    // Ingen dato at stole på: hverken varsel eller neutral mail.
    id: "proeven-vises-ikke",
    alunta: { noTrial: true },
    on: [],
    off: [[6, DRIP]],
  },
  {
    // Valgt på den sidste dag, og Alunta viser ikke prøven bagefter.
    id: "valgt-paa-sidste-dag-og-vaek",
    alunta: { trial: "gone-after" },
    chosenAfter: 12,
    on: [],
    off: [],
  },
  {
    // Varslet har et beløb, men nu er der to abonnementer og en uklar pris.
    id: "ekstra-pladser-efter-varslet",
    change: { day: 7, to: { seats: true } },
    on: [[6, WEEK]],
    off: [[6, DRIP]],
  },
  {
    id: "proeven-forsvinder-efter-varslet",
    change: { day: 8, to: { noTrial: true } },
    on: [[6, WEEK]],
    off: [[6, DRIP]],
  },
  {
    id: "proeven-staar-som-inaktiv",
    alunta: { trial: "never-active" },
    on: [],
    off: [[6, DRIP]],
  },
  {
    id: "proeven-staar-altid-som-aktiv",
    alunta: { trial: "always-active" },
    on: BOTH,
    off: [[6, DRIP]],
  },
  {
    id: "proeven-forsvinder-efter",
    alunta: { trial: "gone-after" },
    on: BOTH,
    off: [[6, DRIP]],
  },
  {
    // Så skal den manglende besked stadig meldes.
    id: "proeven-forsvinder-efter-og-afvist",
    alunta: { trial: "gone-after" },
    mail: () => ({ statusCode: 422 }),
    on: [],
    off: [],
  },
  {
    // Kortet trækkes først på dag 17, men kun en opsigelse senest dag 12
    // stopper betalingen.
    id: "trukket-senere",
    alunta: { chargeDelay: 4 },
    on: BOTH,
    off: [[6, DRIP]],
  },
  {
    id: "kun-betalingen-flyttes",
    change: { day: 8, to: { chargeDelay: 4 } },
    on: [
      [6, WEEK],
      [9, WEEK],
      [12, DAY],
    ],
    off: [[6, DRIP]],
  },
  {
    id: "kun-betalingen-flyttes-langt",
    change: { day: 11, to: { chargeDelay: 20 } },
    on: BOTH,
    off: [[6, DRIP]],
  },
  {
    // Den neutrale har Aluntas dato, ikke vores.
    id: "afkortet-kun-hos-alunta",
    alunta: { trialEnd: 9, noPrice: true },
    on: [[6, DRIP]],
    off: [[6, DRIP]],
  },
  {
    // Varslet fejlede tidligt i prøven og blev umuligt: ingen mail, og det
    // skal ses, selv om den neutrale er fravalgt.
    id: "afvist-tidligt-afmeldt",
    alunta: { noPriceBetween: [at(7), at(60)] },
    optedOut: true,
    mail: (day) => (day === 6 ? { statusCode: 422 } : null),
    on: [],
    off: [],
  },
  {
    // Kortet blev afvist, før meldingen dagen efter prøven.
    id: "kort-afvist-uden-mail",
    mail: () => ({ statusCode: 422 }),
    change: { day: 12, to: {}, local: { status: "past_due" } },
    on: [],
    off: [],
  },
  {
    id: "opsagt-efter-betalingen-uden-mail",
    mail: () => ({ statusCode: 422 }),
    change: {
      day: 12,
      to: { cancelledUntil: 42 },
      local: { cancelAtPeriodEnd: true },
    },
    on: [],
    off: [],
  },
  {
    // Opsagt i prøven: der kom ingen betaling, så der mangler ingen mail.
    id: "opsagt-i-proeven-uden-mail",
    mail: () => ({ statusCode: 422 }),
    change: {
      day: 11,
      to: { cancelled: true },
      local: { cancelAtPeriodEnd: true },
    },
    on: [],
    off: [],
  },
  {
    // Det sidste varsel fik aldrig et svar.
    id: "sidste-uden-svar",
    mail: (day) => (day === 12 ? { statusCode: null } : null),
    on: [[6, WEEK]],
    off: [[6, DRIP]],
  },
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
  /** drip-emails kl. 10 og 15. */
  const later: Record<string, unknown>[] = [];
  /** drip-emails kl. 9. */
  const mornings: Record<string, unknown>[] = [];
  /** Opslag af abonnementet pr. kunde og kørsel. */
  const lookups = new Map<string, number>();
  /** Kørsler, der kastede. */
  const thrown: unknown[] = [];

  const answer = (url: string): Response => {
    const id =
      /(?:subscriptions\/sub|customers\/cust|customer_uuid=cust)-([\w-]+)/.exec(
        url,
      )?.[1];
    const sub = fake.get(id?.replace(/\/.*/, "") ?? "");
    if (!sub || !id) return Response.json({}, { status: 404 });
    const today = copenhagenToday();
    if (
      sub.downOnDay !== undefined &&
      today >= dateOf(sub.downOnDay) &&
      today <= dateOf(sub.downThroughDay ?? sub.downOnDay) &&
      copenhagenParts(new Date()).hour < (sub.downUntilHour ?? 24)
    )
      return new Response("nede", { status: 503 });
    const trialEnd = dateOf(sub.trialEnd);
    const currency = sub.currency ?? "DKK";
    const cancelled =
      sub.cancelled ||
      sub.cancelledUntil !== undefined ||
      (sub.cancelledOnDay !== undefined &&
        today === dateOf(sub.cancelledOnDay)) ||
      (sub.cancelledFrom !== undefined && new Date() >= sub.cancelledFrom);
    const [from, until] = sub.noPriceBetween ?? [];
    const noPrice =
      sub.noPrice ||
      (from !== undefined &&
        until !== undefined &&
        new Date() >= from &&
        new Date() < until);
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
    if (url.includes("/subscriptions/")) {
      const key = `${id}/${Date.now()}`;
      const count = (lookups.get(key) ?? 0) + 1;
      lookups.set(key, count);
      if (count === 2 && Date.now() === sub.failsSecondAt?.getTime())
        return new Response("nede", { status: 503 });
      return Response.json({
        data: {
          uuid: `sub-${id}`,
          status: sub.status ?? (cancelled ? "under_cancellation" : "active"),
          start_date: `${dateOf(
            CASES.find((c) => c.id === id)?.chosenAfter ?? 0,
          )}T00:00:00.000000Z`,
          end_date: cancelled
            ? `${dateOf(sub.cancelledUntil ?? sub.trialEnd)}T21:59:59.999999Z`
            : null,
          interval: 1,
          currency,
          binding_months: null,
          trial:
            sub.noTrial || (sub.trial === "gone-after" && today > trialEnd)
              ? null
              : {
                  end_date: trialEnd,
                  is_active:
                    sub.trial === "always-active" ||
                    (sub.trial !== "never-active" && today <= trialEnd),
                },
          customer: { uuid: `cust-${id}` },
        },
      });
    }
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
            invoice: noPrice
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
          : [
              {
                currency,
                amount: sub.net + vat,
                charge_date: addDaysToDateStr(start, sub.chargeDelay ?? 0),
              },
            ],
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
        copenhagenParts(new Date()).hour,
      ) ?? null;
    h.accepted.clear();
    await database.create();
    await pg.unsafe(`
      create function fail_waiting() returns trigger language plpgsql as
        $$ begin raise exception 'databasefejl'; end $$;
      create trigger fail_waiting before insert on email_delivery_logs
        for each row when (
          new.user_id = 'databasefejl-mens-kunden-venter'
          and new.status = 'failed'
        ) execute function fail_waiting();
    `);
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
        emailVerified: !c.unverified,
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
      if (c.suppressed)
        await db.insert(schema.sentEmails).values({
          userId: c.id,
          emailType: "welcome",
          recipientEmail: `${c.id}@kunde-post.dk`,
          latestStatus: "complained",
          sentAt: at(-10),
        });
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
    const run = async (GET: unknown): Promise<Record<string, unknown>> => {
      try {
        return await (GET as (r: Request) => Promise<Record<string, unknown>>)(
          new Request("http://localhost/api/cron"),
        );
      } catch (err) {
        thrown.push(err);
        return { metadata: {} };
      }
    };
    for (let day = 0; day <= 21; day++) {
      vi.setSystemTime(at(day));
      const [first, second, morning] = await Promise.all([
        run(reminder),
        run(reminder),
        run(drip),
      ]);
      results.push(first, second);
      mornings.push(morning);
      for (const { id, crash } of CASES) {
        if (mode !== "on" || crash?.day !== day) continue;
        // Som om processen døde: intet udfald og ingen kvittering.
        const { emailDeliveryLogs: logs, sentEmails: sent } = schema;
        const [row] = await db
          .update(logs)
          .set({
            status: "sending",
            messageId: null,
            ...(crash.claimedHour && { sentAt: at(day, crash.claimedHour) }),
          })
          .where(and(eq(logs.userId, id), eq(logs.templateType, crash.type)))
          .returning({ id: logs.id });
        expect(row).toBeDefined();
        if (crash.notReached) await db.delete(logs).where(eq(logs.id, row.id));
        await db
          .delete(sent)
          .where(and(eq(sent.userId, id), eq(sent.emailType, crash.type)));
        if (crash.accepted) continue;
        const to = `${id}@kunde-post.dk`;
        const ours = (m: { to: string; key?: string }) =>
          m.to === to && m.key?.startsWith(crash.type) === true;
        h.accepted.delete(h.attempts.findLast(ours)?.key ?? "");
        h.mails.splice(h.mails.findLastIndex(ours), 1);
      }
      for (const hour of [10, 15]) {
        vi.setSystemTime(at(day, hour));
        later.push(await run(drip));
      }
      if (day === 6) {
        // Et krav fra kl. 15 er for ungt til at blive taget igen.
        vi.setSystemTime(new Date(at(day, 15).getTime() + 10 * 60_000));
        await run(drip);
      }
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
        if (change.local)
          await db
            .update(schema.subscriptions)
            .set(change.local)
            .where(eq(schema.subscriptions.userId, id));
      }
    }
  }, 240_000);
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

  it("en fejl hos én kunde standser ikke kørslen", () => {
    expect(thrown).toEqual([]);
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
      for (const { metadata } of results) {
        expect(metadata).not.toHaveProperty("first_payment");
        expect(metadata).not.toHaveProperty("first_payment_missed");
      }
    });

    it("sender den neutrale mail uden nøgle", () => {
      expect(h.attempts.length).toBeGreaterThan(0);
      expect(h.attempts.filter(({ key }) => key?.startsWith(DRIP))).toEqual([]);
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

  it("en betaling, der trækkes senere, har sin egen dato og prøvens sidste dag", () => {
    const texts = (id: string) =>
      mailsTo(id).map(({ subject, text }) => [
        subject.replace(/^.* (om \d+ dage?)$/, "$1"),
        /trækkes (\d+\. \w+ \d+)/.exec(text?.replace(/\s+/g, " ") ?? "")?.[1],
        /senest (\d+\. \w+ \d+)/.exec(text?.replace(/\s+/g, " ") ?? "")?.[1],
      ]);
    const last = "1. april 2027";
    expect(texts("trukket-senere")).toEqual([
      ["om 11 dage", "6. april 2027", last],
      ["om 5 dage", "6. april 2027", last],
    ]);
    expect(texts("kun-betalingen-flyttes")).toEqual([
      ["om 7 dage", "2. april 2027", last],
      ["om 8 dage", "6. april 2027", last],
      ["om 5 dage", "6. april 2027", last],
    ]);
    expect(texts("kun-betalingen-flyttes-langt")).toEqual([
      ["om 7 dage", "2. april 2027", last],
      ["om 21 dage", "22. april 2027", last],
    ]);
  });

  it("den neutrale mail har altid Aluntas dato", () => {
    const neutral = CASES.flatMap(({ id, brand, local, dripSent }) => {
      const mail = h.mails.find(
        ({ to, key }) => to === `${id}@kunde-post.dk` && key?.startsWith(DRIP),
      );
      return mail && !brand && !local && !dripSent
        ? [[id, /slutter (\d+\. \w+ \d+)/.exec(mail.html ?? "")?.[1]]]
        : [];
    });
    expect(neutral.length).toBeGreaterThan(5);
    for (const [id, date] of neutral)
      expect(date, id).toBe(
        id === "afkortet-kun-hos-alunta" ? "29. marts 2027" : "1. april 2027",
      );
  });

  it("melder, når prøven slutter en anden dag hos Alunta", async () => {
    expect(await reported("first_payment_moved")).toEqual([
      "afkortet-kun-hos-alunta",
      "flyttet-uden-mail",
      "forlaenget-foer-varslet",
      "forlaenget-kun-hos-alunta",
      "ny-dato-kun-hos-alunta-foer-foerste",
      "ny-dato-kun-hos-alunta-foer-sidste",
    ]);
  });

  it("melder, når et sendt varsel er blevet usikkert", async () => {
    expect(await reported("first_payment_unclear")).toEqual([
      "ekstra-pladser-efter-varslet",
      "pris-forsvinder",
      "proeven-forsvinder-efter-varslet",
      "varsel-doed-og-pris-forsvundet",
    ]);
  });

  it("et ukendt udfald prøves kun igen med samme nøgle samme dag", () => {
    const keys = h.attempts
      .filter(({ to }) => to === "mail-uden-svar@kunde-post.dk")
      .map(({ key }) => key)
      .filter((key) => key?.startsWith(WEEK));
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
  });

  it("en neutral mail fra en død kørsel når kun kunden én gang", () => {
    for (const id of [
      "doed-foer-den-neutrale-er-sendt",
      "doed-efter-den-neutrale-er-sendt",
      "neutral-doed-og-varsel-muligt",
    ])
      expect(
        h.mails.filter(
          ({ to, key }) =>
            to === `${id}@kunde-post.dk` && key?.startsWith(DRIP),
        ),
        id,
      ).toHaveLength(1);
  });

  it("mailtjenesten får aldrig både varsel og neutral mail til samme kunde", () => {
    for (const { id } of CASES) {
      const kinds = h.mails
        .filter(({ to, key }) => to === `${id}@kunde-post.dk` && key)
        .map(({ key }) => key?.startsWith(DRIP));
      expect(new Set(kinds).size, id).toBeLessThanOrEqual(1);
    }
  });

  it("logger, når Alunta kun svigter ved det andet opslag", async () => {
    const sub = await db.query.subscriptions.findFirst({
      where: eq(schema.subscriptions.userId, "alunta-svigter-ved-andet-opslag"),
    });
    // To kørsler pr. dag, den første kl. 10.
    const { errors } = (later[11 * 2].metadata ?? {}) as {
      errors?: { id?: string }[];
    };
    expect(sub).toBeDefined();
    expect(errors?.map(({ id }) => id)).toContain(sub?.id);
  });

  it("tæller ikke en kunde, der venter, som en afsendt mail", async () => {
    // Dag 8 sender kun drip-emails, og Alunta er nede for to af kunderne.
    const sent = (await db.query.sentEmails.findMany()).filter(
      ({ sentAt }) => sentAt.getTime() === at(8).getTime(),
    );
    expect(sent.length).toBeGreaterThan(0);
    for (const { emailType } of sent) expect(emailType).toMatch(/^drip_/);
    expect(mornings[8].itemsSucceeded).toBe(sent.length);
  });

  const errorIds = (label: string) =>
    results.flatMap(({ metadata }) =>
      ((metadata as { errors?: { id?: string; error: string }[] }).errors ?? [])
        .filter(({ error }) => error.startsWith(label))
        .map(({ id }) => id),
    );
  const reported = async (label: string) => {
    const ids = errorIds(label);
    return (await db.query.subscriptions.findMany())
      .filter(({ id }) => ids.includes(id))
      .map(({ userId }) => userId)
      .sort();
  };

  it("melder hver kunde én gang, selv om jobbet ser på dem i tre dage", () => {
    const ids = errorIds("first_payment_missed");
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("melder en fejl, når den sidste mail ikke er sendt før betalingen", async () => {
    expect(await reported("first_payment_missed")).toEqual(
      [
        "adresse-spaerret",
        "adresse-spaerret-afmeldt",
        "alunta-nede-til-betalingen",
        "afvist-tidligt-afmeldt",
        "kort-afvist-uden-mail",
        "neutral-afvist-sidste-dag",
        "neutral-doed-i-sidste-koersel",
        "neutral-doed-og-afvist",
        "opsagt-efter-betalingen-uden-mail",
        "proeven-forsvinder-efter-og-afvist",
        "proeven-staar-som-inaktiv",
        "proeven-vises-ikke",
        "sidste-afvist-hele-dagen",
        "sidste-doed-i-sidste-koersel",
        "sidste-uden-svar",
        // Planen blev valgt efter dagens sidste kørsel.
        "valgt-paa-sidste-dag",
        "valgt-paa-sidste-dag-og-vaek",
        "varsel-doed-og-pris-forsvundet",
      ].sort(),
    );
    // Også hvert mislykket forsøg i løbet af dagen kan ses.
    expect(later.some(({ itemsFailed }) => Number(itemsFailed) > 0)).toBe(true);
  });

  it("tæller dem, der ikke kunne varsles", () => {
    const counts = results.map(
      ({ metadata }) =>
        (metadata as { first_payment: Record<string, number> }).first_payment,
    );
    expect(counts.some((c) => (c.price_unclear ?? 0) > 0)).toBe(true);
    expect(counts.some((c) => c.terms_unclear === 2)).toBe(true);
    expect(counts.some((c) => c.no_charge === 1)).toBe(true);
    expect(counts.some((c) => c.cancelled === 2)).toBe(true);
    expect(counts.some((c) => (c.failed ?? 0) > 0)).toBe(true);
    expect(results.some(({ itemsFailed }) => Number(itemsFailed) > 0)).toBe(
      true,
    );
  });
});
