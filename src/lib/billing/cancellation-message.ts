import type { subscriptions } from "@/lib/db/schema";

const DAY_MS = 86_400_000;

/**
 * Så længe kan Aluntas besked om en opsigelse være undervejs: 8 forsøg på 44
 * timer og 36 minutter. Webhooken tager imod i 48 timer (DELIVERY_WINDOW_MS).
 */
const MESSAGE_WINDOW_MS = 2 * DAY_MS;
/** Som isPastDueWithinGrace. */
const ACCESS_MS = 7 * DAY_MS;

/**
 * Har kunden lige sagt op i appen, mens en betaling mangler? Når Aluntas besked
 * kommer, går kontoen til Gratis, og der rykkes ikke mere. Imens venter
 * rykkeren, men kun så længe beskeden stadig kan komme, og kun når der bagefter
 * er en daglig kørsel til at advare, før adgangen lukkes. I tvivl rykkes der:
 * Stripe holder rækken i restance, og et gammelt felt er ikke en ny opsigelse.
 */
export function awaitsCancellationMessage(
  sub: Pick<
    typeof subscriptions.$inferSelect,
    | "aluntaSubscriptionId"
    | "stripeSubscriptionId"
    | "cancelAtPeriodEnd"
    | "canceledAt"
    | "pastDueSince"
  >,
  now = Date.now(),
): boolean {
  if (
    !sub.aluntaSubscriptionId ||
    sub.stripeSubscriptionId ||
    !sub.cancelAtPeriodEnd ||
    !sub.canceledAt ||
    !sub.pastDueSince
  )
    return false;
  const cancelled = sub.canceledAt.getTime();
  const pastDue = sub.pastDueSince.getTime();
  const until = cancelled + MESSAGE_WINDOW_MS;
  return (
    cancelled >= pastDue && now < until && until + DAY_MS <= pastDue + ACCESS_MS
  );
}
