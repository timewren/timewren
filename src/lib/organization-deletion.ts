import { TRPCError } from "@trpc/server";
import { and, eq, sql } from "drizzle-orm";
import { sharedT } from "@/i18n/shared-text";
import {
  ORG_DATA_DELETION_SQL,
  TIMEWREN_CHECKOUT_LOCK_SQL,
} from "@/lib/account-deletion";
import { cancelUnlessEnding } from "@/lib/billing/alunta-ending";
import {
  closeTimewrenBillingForDeletedOrgs,
  readTimewrenBillingUnderCheckoutLock,
} from "@/lib/billing/timewren-cancel";
import type { db as defaultDb } from "@/lib/db";
import { members, organizations, subscriptions } from "@/lib/db/schema";
import {
  collectUserStorageKeys,
  purgeStorageKeys,
} from "@/lib/storage/user-uploads";
import { storeProviderLabel } from "@/lib/store-billing/products";
import { isStoreManaged } from "@/lib/store-billing/state";

type Db = typeof defaultDb;

const ID_PATTERN = /^[A-Za-z0-9_-]+$/;
// Ingen bruger matcher: kun organisationens egne filer samles ind.
const NO_USER = "__organization_deletion__";

/**
 * Sletning af en hel organisation (selvbetjening, Organisation og team →
 * Slet organisation). Better-Auths `organization.delete` sletter kun
 * org-rækken og fejler på de mange tabeller, der refererer organizations uden
 * cascade; et løbende abonnement blev heller ikke stoppet.
 *
 * 1. Kun en ejer af organisationen, og navnet skal være skrevet rigtigt.
 *    Et butiksabonnement (App Store/Google Play) kan kun opsiges i butikken,
 *    så sletningen afvises, til det er opsagt.
 * 2. Ét DO-blok i én transaktion: samme FK-drevne sletning som kontosletning
 *    bruger for solo-orgs (ORG_DATA_DELETION_SQL). Sessioner, der stod i
 *    organisationen, mister deres aktive org.
 * 3. Efter commit: TimeWren-betaling lukkes i Stripe (kendte abonnementer,
 *    kundens abonnementer i Stripe og åbne checkouts). Fejler Stripe,
 *    opsiger afstemningen (cron timewren-orphan-subs) abonnementet, så snart
 *    Stripe svarer, fordi organisationen ikke findes mere. Alunta-
 *    abonnementer annulleres og filerne slettes i S3 (best effort, fejl
 *    logges som MANUEL OPFØLGNING).
 */
export async function deleteOrganizationCompletely(
  db: Db,
  {
    organizationId,
    userId,
    confirmName,
  }: {
    organizationId: string;
    userId: string;
    confirmName: string;
  },
): Promise<{ outcome: "deleted" }> {
  if (!ID_PATTERN.test(organizationId)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Ugyldigt org-id" });
  }
  const org = await db.query.organizations.findFirst({
    where: eq(organizations.id, organizationId),
    columns: { id: true, name: true },
  });
  const membership = await db.query.members.findFirst({
    where: and(
      eq(members.organizationId, organizationId),
      eq(members.userId, userId),
    ),
    columns: { role: true },
  });
  if (!org || membership?.role !== "owner") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: sharedT("sharedLabels", "organizationDeletion.ownerOnly"),
    });
  }
  if (confirmName.trim() !== org.name.trim()) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: sharedT("sharedLabels", "organizationDeletion.nameMismatch"),
    });
  }

  // Tidlig guard (pæn fejl uden at vente på checkout-låsen). Gentages under
  // låsen i transaktionen, hvor betalings-id'erne læses.
  assertNoStoreSubscription(
    await db.query.subscriptions.findMany({
      where: eq(subscriptions.organizationId, organizationId),
    }),
  );

  let storageKeys: string[] = [];
  try {
    storageKeys = await collectUserStorageKeys(db, NO_USER, [organizationId]);
  } catch (err) {
    console.error(
      `[Organization Deletion] MANUEL OPFØLGNING PÅKRÆVET: S3-filer for org ${organizationId} kunne ikke indsamles før sletning:`,
      err instanceof Error ? err.name : "ukendt fejl",
    );
  }

  // Betalings-id'erne læses i sletningens transaktion EFTER checkout-låsen:
  // et checkout, der lige nu opretter organisationens første Stripe-kunde,
  // gemmer kunde-id'et, før sletningen læser det (og ser bagefter, at
  // organisationen er væk).
  let billing: Awaited<
    ReturnType<typeof readTimewrenBillingUnderCheckoutLock>
  > = { rows: [], subscriptionIds: [], customerIds: [] };
  await db.transaction(async (tx) => {
    billing = await readTimewrenBillingUnderCheckoutLock(tx, [organizationId]);
    assertNoStoreSubscription(billing.rows);
    await tx.execute(
      sql.raw(buildOrganizationDeletionSql(organizationId, userId)),
    );
  });
  console.info(`[Organization Deletion] Org ${organizationId} slettet`);
  const aluntaIds = billing.rows
    .filter(
      (s) =>
        s.aluntaSubscriptionId &&
        s.status !== "canceled" &&
        s.status !== "cancelled" &&
        !isStoreManaged(s),
    )
    .map((s) => s.aluntaSubscriptionId as string);

  // Kendte abonnementer plus det, Stripe kender for kunden (også en kunde
  // uden lokal række, fundet på organisations-id); åbne checkouts udløbes.
  // Fejler Stripe, gør afstemningen (timewren-orphan-subs) det.
  await closeTimewrenBillingForDeletedOrgs({
    subscriptionIds: billing.subscriptionIds,
    customerIds: billing.customerIds,
    organizationIds: [organizationId],
    context: "Organization Deletion",
  });
  for (const id of aluntaIds) {
    try {
      await cancelUnlessEnding(id);
    } catch (err) {
      console.error(
        `[Organization Deletion] MANUEL OPFØLGNING PÅKRÆVET: Alunta-abonnement ${id} kunne IKKE annulleres:`,
        err instanceof Error ? err.name : "ukendt fejl",
      );
    }
  }
  if (storageKeys.length > 0) {
    try {
      await purgeStorageKeys(storageKeys);
    } catch (err) {
      console.error(
        `[Organization Deletion] MANUEL OPFØLGNING PÅKRÆVET: filer for org ${organizationId} blev ikke (alle) slettet fra S3:`,
        err instanceof Error ? err.name : "ukendt fejl",
      );
    }
  }
  return { outcome: "deleted" };
}

/**
 * Et butiksabonnement (App Store/Google Play) kan kun opsiges i butikken.
 * isStoreManaged alene: i billing_retry og paused står rækken som canceled,
 * men butikken prøver stadig at trække betalingen.
 */
function assertNoStoreSubscription(
  subs: readonly Parameters<typeof isStoreManaged>[0][],
): void {
  const storeSub = subs.find(isStoreManaged);
  if (!storeSub) return;
  throw new TRPCError({
    code: "PRECONDITION_FAILED",
    message: sharedT("sharedLabels", "organizationDeletion.storeSubscription", {
      store: storeProviderLabel(storeSub.storeProvider),
    }),
  });
}

/**
 * DO-blokken for én organisation. Id'erne SKAL være regex-validerede; de
 * indsættes som quotede literaler. Ejerskabet tjekkes igen under lås, så et
 * samtidigt ejerskifte ikke kan smutte ind mellem tjek og sletning.
 */
export function buildOrganizationDeletionSql(
  organizationId: string,
  ownerUserId: string,
): string {
  if (!ID_PATTERN.test(organizationId) || !ID_PATTERN.test(ownerUserId)) {
    throw new Error("Ugyldigt id til sletnings-SQL");
  }
  return `
DO $orgdeletion$
DECLARE
  v_user text := NULL;
  v_orgs text[] := ARRAY['${organizationId}']::text[];
  v_org text;
  r record;
  n bigint;
  pass int;
  progress boolean;
  blocked int;
BEGIN
  PERFORM set_config('statement_timeout', '120000', true);
${TIMEWREN_CHECKOUT_LOCK_SQL}
  PERFORM set_config('lock_timeout', '10000', true);

  PERFORM 1 FROM organizations WHERE id = '${organizationId}' FOR UPDATE;
  PERFORM 1 FROM members WHERE organization_id = '${organizationId}'
   ORDER BY id FOR UPDATE;
  IF NOT EXISTS (
    SELECT 1 FROM members
     WHERE organization_id = '${organizationId}'
       AND user_id = '${ownerUserId}' AND role = 'owner'
  ) THEN
    RAISE EXCEPTION 'Brugeren er ikke ejer af org % — afbrudt', '${organizationId}';
  END IF;

  UPDATE session SET "activeOrganizationId" = NULL
   WHERE "activeOrganizationId" = '${organizationId}';

${ORG_DATA_DELETION_SQL}
END
$orgdeletion$;
`;
}
