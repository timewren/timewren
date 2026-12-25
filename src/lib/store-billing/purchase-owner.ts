/**
 * Hvem ejer et butikskøb, når det samme købs-id dukker op på en anden konto?
 * Apple genbruger original transaction id, når samme Apple-konto abonnerer
 * igen, også fra en ny TimeTrack-konto. RevenueCat flytter kun et køb, der
 * ikke er aktivt på den gamle konto, så en ny periode på en anden konto er
 * den kontos køb. Reglen står i docs/store-billing.md.
 */
import { eq, inArray, sql } from "drizzle-orm";
import { accountBrand } from "@/lib/auth/account-brand";
import type { BrandKey } from "@/lib/brands/registry";
import type { db as DbHandle } from "@/lib/db";
import { subscriptions } from "@/lib/db/schema";
import { applyStoreSnapshot, type SubscriptionRow } from "./persist";
import {
  comparePeriods,
  hasWebPeriod,
  isStoreManaged,
  rowStatusForStoreState,
  type StoreSnapshot,
  storePeriodOf,
} from "./state";

type Db = typeof DbHandle;

/**
 * Lås købet, kontoen og den konto, der har købet nu, og læs deres rækker.
 * Rækkefølgen er fast (købet først, så konti efter id), så to samtidige
 * hændelser hverken låser hinanden eller giver adgang to steder.
 * Skal køre i en transaktion.
 */
export async function lockPurchase(
  tx: Db,
  userId: string,
  transactionId: string,
): Promise<{ own?: SubscriptionRow; holder?: SubscriptionRow }> {
  const lock = (key: string) =>
    tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);
  await lock(`rc-purchase:${transactionId}`);
  const current = await tx.query.subscriptions.findFirst({
    where: eq(subscriptions.storeOriginalTransactionId, transactionId),
    columns: { userId: true },
  });
  const accounts = [...new Set([userId, current?.userId ?? userId])].sort();
  for (const id of accounts) await lock(`rc:${id}`);
  const rows = await tx
    .select()
    .from(subscriptions)
    .where(inArray(subscriptions.userId, accounts))
    .orderBy(subscriptions.userId)
    .for("update");
  return {
    own: rows.find((row) => row.userId === userId),
    // Læst igen under låsen: kontoen kan have fået et andet køb imens.
    holder: rows.find(
      (row) =>
        row.userId !== userId &&
        row.storeOriginalTransactionId === transactionId,
    ),
  };
}

/**
 * Behandl en hændelse på en anden konto end `holder`, der har købet nu.
 * Null betyder, at købet må frigives fra `holder`, hvis den anden konto kan få
 * det. Ellers returneres udfaldet, og hændelsen er færdigbehandlet.
 */
export async function resolveHeldPurchase(
  tx: Db,
  holder: SubscriptionRow,
  snap: StoreSnapshot & { periodStart: Date },
  eventType: string,
  brand: BrandKey,
  now: Date,
): Promise<string | null> {
  if ((await accountBrand(tx, holder.userId)) !== brand) return "other_brand";
  if (holder.storeEnvironment !== snap.environment) return "other_environment";

  const webPeriod = hasWebPeriod(holder);
  const held = storePeriodOf(holder);
  // Over 0: en nyere periode end den, `holder` har. 0: den samme.
  const ahead = held ? comparePeriods(snap.periodStart, held) : 1;
  if (ahead < 0) return "past_period";

  if (rowStatusForStoreState(snap.storeState) !== "active") {
    // En betalingsfejl eller pause er først endelig, når adgangen udløber.
    if (
      eventType !== "EXPIRATION" &&
      snap.storeState !== "expired" &&
      snap.storeState !== "revoked"
    )
      return "unbound";
    // Butikkens periode er ukendt, men den har allerede meldt en besked, der
    // er senere end denne periodes begyndelse. En periode, der er begyndt
    // efter webplanen, er dog altid ny.
    if (
      !held &&
      webPeriod &&
      holder.storeLastEventAt &&
      snap.periodStart <= holder.storeLastEventAt &&
      !(
        holder.currentPeriodStart &&
        snap.periodStart > holder.currentPeriodStart
      )
    )
      return "past_period";
    const { outcome } = await applyStoreSnapshot(
      tx,
      holder,
      {
        ...snap,
        // Samme periode, som rækken har den: afrunding må ikke gøre den ældre.
        periodStart: ahead === 0 && held ? held : snap.periodStart,
        purchaseToken: holder.storePurchaseToken ?? undefined,
      },
      {
        now,
        storeColumnsOnly: webPeriod,
        // Tidsstempler ordner kun hændelser om samme periode: den gamle
        // periodes udløb kan være meldt senere end refunderingen af den nye.
        force: ahead > 0,
      },
    );
    return outcome;
  }

  // En webplan har afløst butikkens periode, som derfor er slut. Er den
  // ukendt, er kun en periode, der er begyndt efter butikkens sidste besked,
  // med sikkerhed ny.
  if (webPeriod) {
    const later = held
      ? ahead > 0
      : !holder.storeLastEventAt || snap.periodStart > holder.storeLastEventAt;
    return later ? null : "unclear_period";
  }
  if (ahead > 0) return null;

  // Samme periode.
  const newer =
    !holder.storeLastEventAt || snap.eventAt > holder.storeLastEventAt;
  // Perioden var slut hos `holder`, men butikken har siden givet den liv igen
  // (betalingen gik igennem, refunderingen blev omgjort, den blev forlænget).
  if (holder.status !== "active") return newer ? null : "past_period";
  // RevenueCat melder en periodes begyndelse én gang, på den konto, der har
  // købt den. Har `holder` den allerede, kom den fra Apples egen
  // notifikation, som ikke kender kontoen.
  if (eventType === "INITIAL_PURCHASE" || eventType === "RENEWAL") return null;
  // `holder` har stadig adgang. Husk, at perioden levede nu, og hvornår den
  // slutter, så et forsinket udløb fra før ikke tager den. En genoptagelse
  // ophæver opsigelsen, som ellers fulgte med, når købet flytter.
  if (newer)
    await tx
      .update(subscriptions)
      .set({
        storeLastEventAt: snap.eventAt,
        storeStatus: snap.storeState,
        currentPeriodEnd: snap.periodEnd,
        ...(snap.autoRenew
          ? { cancelAtPeriodEnd: false, canceledAt: null }
          : {}),
        updatedAt: now,
      })
      .where(eq(subscriptions.id, holder.id));
  return "past_period";
}

/**
 * Tag købs-id'et (og et gammelt Google-token) fra den tidligere konto. Status
 * ændres kun, når butikken stadig ejer rækken; en webplan røres ikke.
 */
export async function releasePurchase(
  tx: Db,
  holder: SubscriptionRow,
  now: Date,
) {
  await tx
    .update(subscriptions)
    .set({
      storeOriginalTransactionId: null,
      storePurchaseToken: null,
      updatedAt: now,
      ...(isStoreManaged(holder)
        ? {
            storeStatus: "expired",
            status: "canceled",
            cancelAtPeriodEnd: false,
            canceledAt: holder.canceledAt ?? now,
          }
        : {}),
    })
    .where(eq(subscriptions.id, holder.id));
}
