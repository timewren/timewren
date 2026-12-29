import { and, desc, eq, gt, inArray, lt, lte } from "drizzle-orm";
import { NextResponse } from "next/server";
import { toIntlLocale } from "@/i18n/format-locale";
import { tr } from "@/i18n/server-text";
import { WEBHOOK_STATUS_NEEDS_REVIEW } from "@/lib/billing/duplicate-subscriptions";
import {
  aluntaKlippekortSource,
  claimWebhookEvent,
  isUnfinished,
  isWebhookEventFinished,
  parkStaleClaim,
} from "@/lib/billing/webhook-claim";
import { db } from "@/lib/db";
import {
  aluntaKlippekortTokens,
  aluntaPlanMappings,
  clients,
  emailPreferences,
  prepaidPackages,
  users,
  webhookEvents,
} from "@/lib/db/schema";
import { sendAluntaKlippekortCreatedEmail } from "@/lib/email/alunta-klippekort";
import { hasUnsubscribedFromAll } from "@/lib/email/opt-out";
import { getRecipientLocale } from "@/lib/email/recipient-locale";
import { lineMoney } from "@/lib/money";
import { tokenLookup } from "@/lib/security/token-hash";
import {
  addDaysToDateStr,
  addMonthsToDateStr,
  COPENHAGEN_TZ,
  copenhagenToday,
  entryDateFromStr,
  monthStartDateStr,
} from "@/lib/time/copenhagen";
import { captureRouteError } from "@/lib/utils/sentry";

// ── Types ───────────────────────────────────────────────────────────

interface AluntaKlippekortPayload {
  event: string;
  timestamp: string;
  data: {
    plan?: { uuid: string; name: string };
    customer?: { reg_number?: string; name?: string; uuid?: string };
    subscription?: {
      uuid: string;
      status: string;
      plan?: { uuid: string; name: string };
    };
    invoice?: { uuid: string; status: string };
    [key: string]: unknown;
  };
}

/** Alunta venter mindst et minut med at levere et event igen. */
const REDELIVERED_AFTER_MS = 30_000;

const INTERRUPTED_WITHOUT_ID =
  "Alunta invoice without id: handling was interrupted, check the package";

const NEEDS_REVIEW =
  "Alunta klippekort: a late message needs a person, see the webhook events";

// ── POST handler ────────────────────────────────────────────────────

export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token: tokenValue } = await params;

  try {
    // 1. Validate token
    const tokenRecord = await db.query.aluntaKlippekortTokens.findFirst({
      where: and(
        tokenLookup(aluntaKlippekortTokens.tokenHash, tokenValue),
        eq(aluntaKlippekortTokens.isActive, true),
      ),
    });

    if (!tokenRecord) {
      return NextResponse.json(
        { error: "Invalid or inactive token" },
        { status: 401 },
      );
    }

    // 2. Parse payload
    const payload: AluntaKlippekortPayload | null = await request
      .json()
      .catch(() => null);
    if (!payload?.data) {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    const eventType = payload.event;

    // Kun eventtypen: payload.data indeholder kundens navn, CVR og mail.
    console.warn(`[Alunta Klippekort] Received event: ${eventType}`);

    // 3. Idempotency — build eventId
    const resourceId =
      payload.data.invoice?.uuid ||
      payload.data.subscription?.uuid ||
      payload.data.customer?.uuid ||
      "";
    const eventId = `alunta-klippekort-${eventType}-${payload.timestamp}-${resourceId}`;

    // Fakturaens id (unikt indeks) gør et nyt forsøg sikkert. En faktura uden
    // id kan ikke genkendes, så den prøves ikke igen af sig selv, men venter
    // på et menneske.
    const canRetry =
      eventType !== "invoice.created" || !!payload.data.invoice?.uuid;
    const now = new Date();
    if (
      !canRetry &&
      (await parkStaleClaim(db, eventId, INTERRUPTED_WITHOUT_ID, now))
    ) {
      captureRouteError(new Error(INTERRUPTED_WITHOUT_ID), {
        route: "/api/alunta/klippekort/[token]",
        type: "webhook",
        userId: tokenRecord.userId,
        extra: { eventType, tokenId: tokenRecord.id },
      });
      return NextResponse.json({ received: true });
    }

    const earlier = await db.query.webhookEvents.findFirst({
      where: eq(webhookEvents.eventId, eventId),
      columns: { status: true },
    });
    // Kravet udelukker to samtidige leveringer og slipper en levering
    // igennem, når den forrige fejlede.
    const claimed = await claimWebhookEvent(
      db,
      {
        id: eventId,
        type: eventType,
        source: aluntaKlippekortSource(tokenRecord.id),
      },
      now,
    );
    if (!claimed) {
      if (await isWebhookEventFinished(db, eventId)) {
        console.warn(
          `[Alunta Klippekort] Duplicate event ${eventId}, skipping`,
        );
        return NextResponse.json({ received: true, duplicate: true });
      }
      console.warn(`[Alunta Klippekort] Event ${eventId} is being processed`);
      return NextResponse.json(
        { error: "Event is being processed" },
        { status: 503 },
      );
    }

    // 4. Event handling
    let processingError: string | null = null;
    let reviewNote: string | null = null;
    // Ved en ny levering: da eventet skete. Noget nyere kan være kommet siden.
    const sentAt = new Date(payload.timestamp);
    const lateFrom =
      now.getTime() - sentAt.getTime() > REDELIVERED_AFTER_MS ? sentAt : null;
    try {
      switch (eventType) {
        case "invoice.created":
          reviewNote =
            (await handleInvoiceCreated(payload, tokenRecord, {
              retry: isUnfinished(earlier?.status),
              lateFrom,
            })) ?? null;
          break;

        case "subscription.cancelled":
        case "subscription.canceled":
        case "subscription.ended":
          reviewNote =
            (await handleSubscriptionEnded(payload, tokenRecord, lateFrom)) ??
            null;
          break;

        default:
          console.warn(
            `[Alunta Klippekort] Unhandled event: ${eventType}, ignoring`,
          );
      }
    } catch (err) {
      processingError = err instanceof Error ? err.message : String(err);
      console.error(`[Alunta Klippekort] Error processing ${eventType}:`, err);
      captureRouteError(err, {
        route: "/api/alunta/klippekort/[token]",
        type: "webhook",
        userId: tokenRecord.userId,
        extra: { eventType, resourceId, tokenId: tokenRecord.id },
      });
    }

    // 5. Record the outcome. Fejler det, svares der 500, og næste levering
    // overtager eventet.
    await db
      .update(webhookEvents)
      .set({
        status:
          processingError && canRetry
            ? "error"
            : processingError || reviewNote
              ? WEBHOOK_STATUS_NEEDS_REVIEW
              : "success",
        errorMessage: processingError ?? reviewNote,
        processedAt: new Date(),
      })
      .where(eq(webhookEvents.eventId, eventId));
    // Alunta kommer ikke igen med den, så et menneske skal have besked.
    if (reviewNote) {
      captureRouteError(new Error(NEEDS_REVIEW), {
        route: "/api/alunta/klippekort/[token]",
        type: "webhook",
        userId: tokenRecord.userId,
        extra: { eventType, tokenId: tokenRecord.id },
      });
    }

    // 6. En fejl svares med 500, så Alunta kan levere eventet igen.
    if (processingError && canRetry) {
      return NextResponse.json(
        { error: "Webhook processing failed" },
        { status: 500 },
      );
    }
    return NextResponse.json({ received: true });
  } catch (error) {
    console.error("[Alunta Klippekort] Error:", error);
    captureRouteError(error, {
      route: "/api/alunta/klippekort/[token]",
      type: "webhook",
    });
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}

/**
 * Kortet findes, men forsøget, der oprettede det, blev ikke færdigt. Er de
 * kort, det afløser, stadig åbne, lukkes de nu: deres timer er flyttet med
 * eller udløbet. Er et kort eller aftalen ændret, siden det nye blev oprettet,
 * kan kunden være ved at bruge det gamle, så et menneske afgør det. Returnerer
 * da, hvad der skal ses efter.
 */
async function closeReplacedPackages(
  created: typeof prepaidPackages.$inferSelect,
  mapping: typeof aluntaPlanMappings.$inferSelect,
): Promise<string | null> {
  if (
    mapping.renewalBehavior === "parallel" ||
    created.aluntaMappingId !== mapping.id ||
    !created.isActive ||
    created.isArchived
  ) {
    return null;
  }
  const replaced = and(
    eq(prepaidPackages.aluntaMappingId, mapping.id),
    eq(prepaidPackages.isActive, true),
    eq(prepaidPackages.isArchived, false),
    lt(prepaidPackages.createdAt, created.createdAt),
  );
  if (mapping.updatedAt <= created.createdAt) {
    await db
      .update(prepaidPackages)
      .set({ isActive: false, isArchived: true, updatedAt: new Date() })
      .where(and(replaced, lte(prepaidPackages.updatedAt, created.createdAt)));
  }
  const left = await db.query.prepaidPackages.findFirst({
    where: replaced,
    columns: { id: true },
  });
  return left
    ? `Package ${left.id} is still open and was changed after ${created.id} replaced it, check both`
    : null;
}

// ── handleInvoiceCreated ────────────────────────────────────────────

async function handleInvoiceCreated(
  payload: AluntaKlippekortPayload,
  token: typeof aluntaKlippekortTokens.$inferSelect,
  { retry, lateFrom }: { retry: boolean; lateFrom: Date | null },
): Promise<string | null | undefined> {
  // 1. Extract planUuid
  const planUuid =
    payload.data.subscription?.plan?.uuid || payload.data.plan?.uuid;
  if (!planUuid) {
    console.warn(
      "[Alunta Klippekort] invoice.created missing plan UUID, skipping",
    );
    return;
  }

  // 2. Find mapping
  const mappingConditions = [
    eq(aluntaPlanMappings.aluntaPlanUuid, planUuid),
    eq(aluntaPlanMappings.tokenId, token.id),
    // Abonnementet kan være slut, mens en betalt faktura ventede på et nyt
    // forsøg, også når det første ikke blev gemt; se nedenfor.
    ...(retry || lateFrom ? [] : [eq(aluntaPlanMappings.isActive, true)]),
  ];

  const mapping = await db.query.aluntaPlanMappings.findFirst({
    where: and(...mappingConditions),
    orderBy: desc(aluntaPlanMappings.isActive),
    with: {
      client: true,
    },
  });

  if (!mapping) {
    console.warn(
      `[Alunta Klippekort] No mapping found for plan ${planUuid}, skipping`,
    );
    return;
  }

  // 3. Idempotency: check if prepaidPackage with this invoice UUID already exists
  const invoiceUuid = payload.data.invoice?.uuid;
  if (invoiceUuid) {
    const existingPackage = await db.query.prepaidPackages.findFirst({
      where: eq(prepaidPackages.aluntaInvoiceUuid, invoiceUuid),
    });
    if (existingPackage) {
      console.warn(
        `[Alunta Klippekort] Package already exists for invoice ${invoiceUuid}, skipping`,
      );
      return retry ? closeReplacedPackages(existingPackage, mapping) : null;
    }
  }

  if (!mapping.isActive) {
    if (lateFrom && mapping.updatedAt <= lateFrom) {
      console.warn(
        `[Alunta Klippekort] Plan ${planUuid} was off before the invoice, skipping`,
      );
      return;
    }
    throw new Error(
      "The plan was turned off before the invoice was handled, no package made",
    );
  }

  // 4. CVR auto-match
  let clientId = mapping.clientId;
  const customerRegNumber = payload.data.customer?.reg_number;
  if (customerRegNumber) {
    const matchedClient = await db.query.clients.findFirst({
      where: and(
        eq(clients.cvrNumber, customerRegNumber),
        token.organizationId
          ? eq(clients.organizationId, token.organizationId)
          : eq(clients.userId, token.userId),
      ),
    });
    if (matchedClient) {
      console.warn(
        `[Alunta Klippekort] CVR match → client ${matchedClient.id}`,
      );
      clientId = matchedClient.id;
    }
  }

  // 5. Renewal behavior + create in a single transaction
  const now = new Date();
  const baseHours = Number(mapping.hoursPerPeriod);
  const hourlyRate = Number(mapping.hourlyRate);
  // Sidste dag i næste danske måned, gemt som UTC-midnat (datokonventionen)
  // uanset processens TZ (#649)
  const thisMonth = monthStartDateStr(copenhagenToday(now));
  const expiryDate = entryDateFromStr(
    addDaysToDateStr(addMonthsToDateStr(thisMonth, 2), -1),
  );
  const monthLabel = now.toLocaleDateString("da-DK", {
    month: "long",
    year: "numeric",
    timeZone: COPENHAGEN_TZ,
  });
  const packageName = `${mapping.aluntaPlanName}, ${monthLabel}`;

  const newPackage = await db.transaction(async (tx) => {
    let bonusHours = 0;
    // Én faktura pr. plan ad gangen: ellers kan to flytte de samme timer.
    await tx
      .select({ id: aluntaPlanMappings.id })
      .from(aluntaPlanMappings)
      .where(eq(aluntaPlanMappings.id, mapping.id))
      .for("no key update");

    // En nyere faktura har allerede afløst denne periodes kort. Et kort nu ville
    // arkivere det nye med de timer, der er tilbage på det. Den kan have haft
    // låsen, så der ses først efter nu.
    if (lateFrom && mapping.renewalBehavior === "archive") {
      const newer = await tx.query.prepaidPackages.findFirst({
        where: and(
          eq(prepaidPackages.aluntaMappingId, mapping.id),
          eq(prepaidPackages.isActive, true),
          eq(prepaidPackages.isArchived, false),
          gt(prepaidPackages.createdAt, lateFrom),
        ),
        columns: { id: true },
      });
      if (newer) {
        return `Package ${newer.id} was made after this invoice, so no package was made for it, check both`;
      }
    }

    if (mapping.renewalBehavior !== "parallel") {
      const existingPackages = await tx
        .select()
        .from(prepaidPackages)
        .where(
          and(
            eq(prepaidPackages.aluntaMappingId, mapping.id),
            eq(prepaidPackages.isActive, true),
            eq(prepaidPackages.isArchived, false),
          ),
        );

      if (existingPackages.length > 0) {
        if (mapping.renewalBehavior === "transfer") {
          bonusHours = existingPackages.reduce(
            (sum, pkg) => sum + Number(pkg.remainingHours),
            0,
          );
          console.warn(
            `[Alunta Klippekort] Transferring ${bonusHours} remaining hours from ${existingPackages.length} package(s)`,
          );
        }

        await tx
          .update(prepaidPackages)
          .set({ isActive: false, isArchived: true, updatedAt: now })
          .where(
            inArray(
              prepaidPackages.id,
              existingPackages.map((pkg) => pkg.id),
            ),
          );
      }
    }

    const totalHours = baseHours + bonusHours;
    const totalValue = lineMoney(totalHours, hourlyRate);

    const [created] = await tx
      .insert(prepaidPackages)
      .values({
        userId: token.userId,
        organizationId: token.organizationId,
        clientId,
        name: packageName,
        totalHours: String(totalHours),
        remainingHours: String(totalHours),
        usedHours: "0",
        hourlyRate: String(hourlyRate),
        totalValue: String(totalValue),
        purchaseDate: now,
        expiryDate,
        clipSizeMinutes: mapping.clipSizeMinutes,
        isActive: true,
        aluntaMappingId: mapping.id,
        aluntaInvoiceUuid: invoiceUuid || null,
      })
      .returning();

    return created;
  });
  if (typeof newPackage === "string") return newPackage;

  const hours = Number(newPackage.totalHours);
  console.warn(
    `[Alunta Klippekort] Created package "${packageName}" (${hours}h @ ${hourlyRate} kr/h) for client ${clientId}`,
  );

  // 7. Send email notification
  try {
    const [user, prefs] = await Promise.all([
      db.query.users.findFirst({
        where: eq(users.id, token.userId),
        columns: { email: true, name: true },
      }),
      db.query.emailPreferences.findFirst({
        where: eq(emailPreferences.userId, token.userId),
      }),
    ]);

    if (user?.email && !hasUnsubscribedFromAll(prefs)) {
      await sendAluntaKlippekortCreatedEmail({
        to: user.email,
        userName: user.name || "bruger",
        clientName:
          mapping.client?.name ||
          (await tr("serverErrors", "common.unknownClient")),
        hours: String(hours),
        hourlyRate: String(hourlyRate),
        expiryDate: expiryDate.toLocaleDateString(
          toIntlLocale(await getRecipientLocale({ userId: token.userId })),
          { timeZone: "Europe/Copenhagen" },
        ),
        planName: mapping.aluntaPlanName,
        userId: token.userId,
      });
    }
  } catch (emailErr) {
    console.error(
      "[Alunta Klippekort] Failed to send creation email (non-fatal):",
      emailErr,
    );
  }

  // Fakturaen er betalt på de gamle vilkår, men kortet følger de nye.
  return lateFrom && mapping.updatedAt > lateFrom
    ? `Package ${newPackage.id} follows the plan as it is now, but the plan was changed after the invoice, check its hours and price`
    : null;
}

// ── handleSubscriptionEnded ─────────────────────────────────────────

async function handleSubscriptionEnded(
  payload: AluntaKlippekortPayload,
  token: typeof aluntaKlippekortTokens.$inferSelect,
  lateFrom: Date | null,
): Promise<string | undefined> {
  // 1. Extract planUuid
  const planUuid =
    payload.data.subscription?.plan?.uuid || payload.data.plan?.uuid;
  if (!planUuid) {
    console.warn(
      "[Alunta Klippekort] subscription ended event missing plan UUID, skipping",
    );
    return;
  }

  // 2. Find mapping
  const mapping = await db.query.aluntaPlanMappings.findFirst({
    where: and(
      eq(aluntaPlanMappings.aluntaPlanUuid, planUuid),
      eq(aluntaPlanMappings.tokenId, token.id),
    ),
  });

  if (!mapping) {
    console.warn(
      `[Alunta Klippekort] No mapping found for ended plan ${planUuid}, skipping`,
    );
    return;
  }

  // Planen kan være slået til igen, efter at abonnementet sluttede.
  if (lateFrom && mapping.isActive && mapping.updatedAt > lateFrom) {
    return `The plan ${mapping.id} was changed after the subscription ended, so it is still on, check it`;
  }

  // 3. Deactivate the mapping
  await db
    .update(aluntaPlanMappings)
    .set({
      isActive: false,
      updatedAt: new Date(),
    })
    .where(eq(aluntaPlanMappings.id, mapping.id));

  console.warn(
    `[Alunta Klippekort] Deactivated mapping for plan ${planUuid} (${mapping.aluntaPlanName})`,
  );
}
