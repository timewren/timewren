import { inArray, sql } from "drizzle-orm";
import type Stripe from "stripe";
import { TIMEWREN_STRIPE_BRAND } from "@/lib/billing/timewren-stripe";
import type { db as defaultDb } from "@/lib/db";
import { organizations, subscriptions } from "@/lib/db/schema";
import { isStoreManaged } from "@/lib/store-billing/state";
import { getStripe } from "@/lib/stripe";

type Db = typeof defaultDb;

type StripeSubs = Pick<Stripe, "subscriptions">;
type StripeBilling = Pick<Stripe, "subscriptions" | "checkout"> &
  Partial<Pick<Stripe, "customers">>;
type StripeSweep = Pick<Stripe, "subscriptions"> &
  Partial<Pick<Stripe, "checkout">>;

const ORG_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

type SubscriptionRow = typeof subscriptions.$inferSelect;

/**
 * Tager TimeWren-checkout-låsen (samme advisory-lås som
 * withTimewrenCheckoutLock) for organisationerne i fast rækkefølge og læser
 * DEREFTER deres abonnementsrækker, i sletningens egen transaktion. Et
 * checkout, der holder låsen, gemmer et nyt Stripe-kunde-id i sin
 * transaktion; sletningen venter på det og læser så det committede id.
 * Læst før låsen ville sletningen bruge en tom kundeliste, og den åbne
 * session kunne betales efter sletningen. Låsen holdes til commit (xact),
 * og DO-blokken tager den samme lås igen (genindgang er gratis).
 */
export async function readTimewrenBillingUnderCheckoutLock(
  tx: Pick<Db, "execute" | "query">,
  organizationIds: readonly string[],
): Promise<{
  rows: SubscriptionRow[];
  subscriptionIds: string[];
  customerIds: string[];
}> {
  const orgs = [...new Set(organizationIds)].sort();
  if (orgs.length === 0) {
    return { rows: [], subscriptionIds: [], customerIds: [] };
  }
  // Én sætning: lock_timeout som i DO-blokken (checkout holder låsen under
  // Stripe-kald), derefter låsene i sorteret rækkefølge (unnest bevarer
  // arrayets orden), så to sletninger aldrig låser i modsat rækkefølge.
  const keys = orgs.map((org) => sql`${`timewren-checkout:${org}`}`);
  await tx.execute(
    sql`select set_config('lock_timeout', '30000', true), (select count(*) from (select pg_advisory_xact_lock(hashtext(k)) from unnest(array[${sql.join(keys, sql`, `)}]::text[]) as k) l) as locked`,
  );
  const rows = await tx.query.subscriptions.findMany({
    where: inArray(subscriptions.organizationId, orgs),
  });
  const payable = rows.filter((r) => !isStoreManaged(r));
  return {
    rows,
    subscriptionIds: liveStripeSubscriptionIds(payable),
    customerIds: [
      ...new Set(
        payable.map((r) => r.stripeCustomerId).filter((c): c is string => !!c),
      ),
    ],
  };
}

/** Stripe-statusser, hvor abonnementet stadig kan trække kortet. */
const STRIPE_BILLABLE = new Set([
  "active",
  "trialing",
  "past_due",
  "unpaid",
  "incomplete",
  "paused",
]);

/**
 * Stopper TimeWren-abonnementer i Stripe med det samme, når deres
 * arbejdsområde slettes (kontosletning med solo-orgs, sletning af en
 * organisation). Uden det ville Stripe blive ved med at trække kortet for et
 * arbejdsområde, der ikke findes mere, og kunden måtte skrive til os.
 *
 * Kaldes EFTER at sletningen er committet: en rollback må aldrig efterlade et
 * levende arbejdsområde uden abonnement. Fejl kastes ikke, men det er ikke
 * best effort alene: Stripe er den varige kilde. Abonnementet bærer
 * organisationens id i metadata, og afstemningen
 * (cancelOrphanedTimewrenSubscriptions, cron'en timewren-orphan-subs hver
 * time) opsiger ethvert løbende TimeWren-abonnement, hvis organisation ikke
 * findes, indtil Stripe bekræfter det. Webhooken gør det samme ved næste
 * event. Opsigelsen sker uden kreditnota og uden slutfaktura
 * (`invoice_now: false`, `prorate: false`).
 */
export async function cancelTimewrenSubscriptionsNow(
  subscriptionIds: readonly string[],
  context: string,
  stripe: StripeSubs | null = null,
  timeoutMs = 15_000,
): Promise<{ canceled: string[]; failed: string[] }> {
  const canceled: string[] = [];
  const failed: string[] = [];
  const ids = [...new Set(subscriptionIds.filter(Boolean))];
  if (ids.length === 0) return { canceled, failed };
  const client = resolveClient(stripe, context, ids.join(", "));
  if (!client) return { canceled, failed: ids };
  for (const id of ids) {
    try {
      await withTimeout(cancelTimewrenSubscription(client, id), timeoutMs);
      canceled.push(id);
      console.info(`[${context}] TimeWren-abonnement ${id} opsagt i Stripe`);
    } catch (err) {
      failed.push(id);
      console.error(
        `[${context}] TimeWren-abonnement ${id} kunne ikke opsiges i Stripe nu; afstemningen (timewren-orphan-subs) prøver igen:`,
        err instanceof Error ? err.name : "ukendt fejl",
      );
    }
  }
  return { canceled, failed };
}

/**
 * Opsiger ét abonnement med det samme, hvis det ikke allerede er slut.
 * Kaster ved fejl (webhooken svarer da 500, og Stripe genleverer).
 */
export async function cancelTimewrenSubscription(
  client: StripeSubs,
  id: string,
): Promise<void> {
  const current = await client.subscriptions.retrieve(id);
  if (!STRIPE_BILLABLE.has(current.status)) return;
  await client.subscriptions.cancel(id, {
    invoice_now: false,
    prorate: false,
  });
}

/**
 * Lukker al betaling for slettede organisationer: kendte lokale abonnementer
 * PLUS det, Stripe kender for organisationernes kunder. Et checkout fra en
 * anden fane kan være gennemført, før webhooken har skrevet abonnementet
 * lokalt; åbne checkouts udløbes, så de ikke kan betales bagefter.
 *
 * Kunden findes også uden lokal abonnementsrække: checkout opretter kunden
 * med organisationens id i metadata, og den slås op med Stripes søgning.
 * Søgningen kan halte et minut efter en ny kunde; afstemningen (cron) udløber
 * derfor også åbne TimeWren-checkouts for slettede organisationer, og et
 * udløb, der fejler her, prøves igen dér.
 */
export async function closeTimewrenBillingForDeletedOrgs(
  opts: {
    subscriptionIds: readonly string[];
    customerIds: readonly string[];
    /** De slettede organisationer: kunder uden lokal række slås op. */
    organizationIds?: readonly string[];
    context: string;
  },
  stripe: StripeBilling | null = null,
  timeoutMs = 15_000,
): Promise<{
  canceled: string[];
  failed: string[];
  failedCheckouts: string[];
}> {
  const ids = new Set(opts.subscriptionIds.filter(Boolean));
  const customers = new Set(opts.customerIds.filter(Boolean));
  const orgIds = [
    ...new Set(
      (opts.organizationIds ?? []).filter((o) => ORG_ID_PATTERN.test(o)),
    ),
  ];
  const failedCheckouts: string[] = [];
  if (customers.size === 0 && orgIds.length === 0) {
    return {
      ...(await cancelTimewrenSubscriptionsNow([...ids], opts.context, stripe)),
      failedCheckouts,
    };
  }
  // Uden lokalt Stripe-spor er opslaget på organisations-id kun et net: en
  // selvhostet installation uden Stripe skal ikke logge manuel opfølgning.
  if (
    !stripe &&
    ids.size === 0 &&
    customers.size === 0 &&
    !stripeConfigured()
  ) {
    return { canceled: [], failed: [], failedCheckouts };
  }
  const client = resolveClient(
    stripe,
    opts.context,
    [...customers, ...orgIds].join(", "),
  );
  if (!client) return { canceled: [], failed: [...ids], failedCheckouts };
  const search = client.customers;
  for (const org of orgIds) {
    if (!search) break;
    try {
      const found = await withTimeout(
        search.search({
          query: `metadata['organizationId']:'${org}'`,
          limit: 100,
        }),
        timeoutMs,
      );
      for (const c of found.data) {
        if (c.metadata?.brand === TIMEWREN_STRIPE_BRAND) customers.add(c.id);
      }
    } catch (err) {
      console.error(
        `[${opts.context}] Stripe-kunder for org ${org} kunne ikke slås op nu; afstemningen (timewren-orphan-subs) prøver igen:`,
        err instanceof Error ? err.name : "ukendt fejl",
      );
    }
  }
  for (const customer of customers) {
    try {
      await withTimeout(
        (async () => {
          const open = await client.checkout.sessions.list({
            customer,
            status: "open",
            limit: 100,
          });
          for (const s of open.data) {
            if (s.metadata?.brand !== TIMEWREN_STRIPE_BRAND) continue;
            if (!(await expireCheckout(client, s.id))) {
              failedCheckouts.push(s.id);
              console.error(
                `[${opts.context}] TimeWren-checkout ${s.id} kunne ikke udløbes nu; afstemningen (timewren-orphan-subs) prøver igen`,
              );
            }
          }
          const subs = await client.subscriptions.list({
            customer,
            status: "all",
            limit: 100,
          });
          for (const s of subs.data) {
            if (
              s.metadata?.brand === TIMEWREN_STRIPE_BRAND &&
              STRIPE_BILLABLE.has(s.status)
            ) {
              ids.add(s.id);
            }
          }
        })(),
        timeoutMs,
      );
    } catch (err) {
      console.error(
        `[${opts.context}] Stripe-kunde ${customer} kunne ikke afstemmes nu; afstemningen (timewren-orphan-subs) prøver igen:`,
        err instanceof Error ? err.name : "ukendt fejl",
      );
    }
  }
  return {
    ...(await cancelTimewrenSubscriptionsNow(
      [...ids],
      opts.context,
      client,
      timeoutMs,
    )),
    failedCheckouts,
  };
}

/**
 * Udløber en åben checkout-session. Sand, når den ikke længere kan betales:
 * udløbet nu, eller allerede gennemført/udløbet (et gennemført checkout har
 * et abonnement, som opsiges særskilt). Falsk, når den stadig står åben
 * (fx en 503 fra Stripe), så afstemningen prøver igen.
 */
async function expireCheckout(
  client: Pick<Stripe, "checkout">,
  id: string,
): Promise<boolean> {
  try {
    await client.checkout.sessions.expire(id);
    return true;
  } catch {
    try {
      const current = await client.checkout.sessions.retrieve(id);
      return current.status !== "open";
    } catch {
      return false;
    }
  }
}

/**
 * Afstemning (cron timewren-orphan-subs): opsiger løbende TimeWren-
 * abonnementer i Stripe, hvis organisation ikke findes i databasen. Det er
 * genforsøget for en opsigelse, der fejlede ved sletningen, og nettet under
 * et checkout, der blev gennemført efter sletningen. Abonnementer uden
 * organisations-id i metadata røres ikke.
 */
export async function cancelOrphanedTimewrenSubscriptions(
  db: Db,
  stripe: StripeSweep,
): Promise<{
  checked: number;
  orphaned: number;
  canceled: string[];
  failed: string[];
  expiredCheckouts: string[];
  failedCheckouts: string[];
}> {
  // De to opslag i Stripe fejler hver for sig: et vedvarende 503 fra det ene
  // må ikke forhindre den anden halvdel i at køre. Fejlene kastes samlet til
  // sidst, så kørslen meldes fejlet og prøves igen ved næste kørsel.
  const listErrors: unknown[] = [];
  const live: { id: string; organizationId: string }[] = [];
  let checked = 0;
  try {
    for await (const s of stripe.subscriptions.list({ limit: 100 })) {
      if (s.metadata?.brand !== TIMEWREN_STRIPE_BRAND) continue;
      if (!STRIPE_BILLABLE.has(s.status)) continue;
      checked++;
      const organizationId = s.metadata?.organizationId;
      if (organizationId) live.push({ id: s.id, organizationId });
    }
  } catch (err) {
    listErrors.push(err);
  }
  // Åbne checkouts for slettede organisationer: en ny kunde uden lokal
  // række, som sletningens søgning ikke fandt endnu, eller et udløb, der
  // fejlede ved sletningen.
  const checkout = stripe.checkout;
  const open: { id: string; organizationId: string }[] = [];
  if (checkout) {
    try {
      for await (const s of checkout.sessions.list({
        status: "open",
        limit: 100,
      })) {
        if (s.metadata?.brand !== TIMEWREN_STRIPE_BRAND) continue;
        const organizationId = s.metadata?.organizationId;
        if (organizationId) open.push({ id: s.id, organizationId });
      }
    } catch (err) {
      listErrors.push(err);
    }
  }
  const orgIds = [...new Set([...live, ...open].map((s) => s.organizationId))];
  const existing = new Set<string>();
  for (let i = 0; i < orgIds.length; i += 500) {
    const rows = await db
      .select({ id: organizations.id })
      .from(organizations)
      .where(inArray(organizations.id, orgIds.slice(i, i + 500)));
    for (const r of rows) existing.add(r.id);
  }
  const orphans = live
    .filter((s) => !existing.has(s.organizationId))
    .map((s) => s.id);
  const expiredCheckouts: string[] = [];
  const failedCheckouts: string[] = [];
  for (const s of checkout ? open : []) {
    if (existing.has(s.organizationId)) continue;
    if (await expireCheckout({ checkout } as Pick<Stripe, "checkout">, s.id)) {
      expiredCheckouts.push(s.id);
      console.info(
        `[TimeWren Orphan Subscriptions] Checkout ${s.id} for en slettet organisation udløbet`,
      );
    } else {
      failedCheckouts.push(s.id);
    }
  }
  const { canceled, failed } = await cancelTimewrenSubscriptionsNow(
    orphans,
    "TimeWren Orphan Subscriptions",
    stripe,
  );
  if (listErrors.length > 0) {
    // Kastet erstatter resultatet, så handlinger, der fejlede i den halvdel,
    // der kørte, skal med i den samlede fejl; ellers meldes de aldrig.
    const errors = [...listErrors];
    if (failed.length > 0) {
      errors.push(
        new Error(
          `${failed.length} TimeWren-abonnement(er) kunne ikke opsiges: ${failed.join(", ")}`,
        ),
      );
    }
    if (failedCheckouts.length > 0) {
      errors.push(
        new Error(
          `${failedCheckouts.length} checkout(s) kunne ikke udløbes: ${failedCheckouts.join(", ")}`,
        ),
      );
    }
    throw new AggregateError(
      errors,
      `[TimeWren Orphan Subscriptions] ${listErrors.length} opslag i Stripe fejlede; ${canceled.length} abonnement(er) opsagt og ${expiredCheckouts.length} checkout(s) udløbet i denne kørsel; ${failed.length} opsigelse(r) og ${failedCheckouts.length} udløb fejlede`,
    );
  }
  return {
    checked,
    orphaned: orphans.length,
    canceled,
    failed,
    expiredCheckouts,
    failedCheckouts,
  };
}

/** Abonnementsrækker med et løbende Stripe-abonnement, der skal stoppes. */
export function liveStripeSubscriptionIds(
  rows: readonly {
    stripeSubscriptionId?: string | null;
    status?: string | null;
  }[],
): string[] {
  return rows
    .filter(
      (r) =>
        !!r.stripeSubscriptionId &&
        r.status !== "canceled" &&
        r.status !== "cancelled",
    )
    .map((r) => r.stripeSubscriptionId as string);
}

function stripeConfigured(): boolean {
  try {
    getStripe();
    return true;
  } catch {
    return false;
  }
}

function resolveClient<T extends StripeSubs>(
  stripe: T | null,
  context: string,
  what: string,
): T | null {
  try {
    return stripe ?? (getStripe() as unknown as T);
  } catch {
    console.error(
      `[${context}] MANUEL OPFØLGNING PÅKRÆVET: Stripe er ikke sat op; TimeWren-betaling for ${what} blev IKKE stoppet`,
    );
    return null;
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`Stripe timede ud efter ${ms}ms`)),
        ms,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}
