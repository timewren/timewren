/**
 * Tilmelding til en adresse, der er inviteret eller hører til en organisations
 * verificerede domæne.
 *
 * Medlemskabet følger adressen og oprettes, når den er bekræftet. Er den
 * bekræftet fra start (fx Google), sker det ved tilmeldingen. Ellers får
 * kontoen en markering i `verification`, som bruges, når mailen bekræftes.
 * Vejene står i `confirmedBy` i auth.ts; en ny vej skal tilføjes dér, ellers
 * venter markeringen til næste login og vurderes, uden at vejen er kendt.
 * En tilmelding, der gav medlemskab med det samme, men mødte en fuld
 * organisation, får også en markering, så næste login prøver igen.
 *
 * Åbnes linket i samme browser som tilmeldingen (en cookie derfra eller en
 * session på kontoen), beholdes alt. Åbnes det i en anden browser, vælger
 * brugeren en kode fra sin mail og sætter andre loginmetoder op igen, som ved
 * login med magic link på en ubekræftet konto. Konti uden en markering beholder
 * alt.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { GenericEndpointContext } from "better-auth";
import { and, desc, eq, gt, ne, notInArray, sql } from "drizzle-orm";
import type { db as dbType } from "@/lib/db";
import {
  accounts,
  apiKeys,
  emailPreferences,
  invitations,
  members,
  organizations,
  passkeys,
  sessions,
  trustedDevices,
  twoFactors,
  users,
  verifications,
} from "@/lib/db/schema";
import {
  findVerifiedOrgForEmail,
  MICROSOFT_PROVIDER_ID,
  type VerifiedOrgMatch,
} from "@/lib/enterprise/sso/auto-join";
import {
  decodeIdTokenClaims,
  tenantMatches,
} from "@/lib/enterprise/sso/domains";
import { logOrgAudit } from "@/lib/org-audit";
import { resolveOrgSeatPolicy } from "@/lib/org-seats";
import { readStoredIdToken } from "@/lib/security/oauth-token-crypto";
import { redactError } from "@/lib/utils/redact-error";
import { isHostAuthEnabled } from "./host-auth";
import { revokeAppAccess } from "./revoke-app-access";
import { countOtherSeats } from "./seat-claim";

type Db = typeof dbType;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const HOUR_MS = 60 * 60 * 1000;
/** Bekræftelseslinkets levetid (emailVerification.expiresIn). */
const CONFIRMATION_MS = 72 * HOUR_MS;
/** Linket kan sendes igen længe efter tilmeldingen. */
const DEFERRED_MS = 365 * 24 * HOUR_MS;
const NEW_PASSWORD_LINK_MS = 24 * HOUR_MS;
/** Pauser før et nyt forsøg, når databasen fejler ved tilmeldingen. */
const RETRY_MS = [200, 1000];

const deferredKey = (userId: string) => `invited-signup:${userId}`;

const signupCookie = (ctx: GenericEndpointContext) =>
  ctx.context.createAuthCookie("signup_browser", {
    maxAge: CONFIRMATION_MS / 1000,
  });

/**
 * Husk i browseren, hvilken konto den har oprettet. Sættes ved alle
 * tilmeldinger, der venter på bekræftelsen, så svaret er ens med og uden en
 * invitation. Findes en konto med adgangskode i forvejen, svarer better-auth
 * med et tilfældigt id, der ikke passer til nogen konto.
 */
export async function rememberSignupBrowser(
  ctx: GenericEndpointContext,
  userId: unknown,
): Promise<void> {
  if (typeof userId !== "string") return;
  const cookie = signupCookie(ctx);
  await ctx.setSignedCookie(
    cookie.name,
    userId,
    ctx.context.secret,
    cookie.attributes,
  );
}

/**
 * Bekræftelseslinket er åbnet i den browser, kontoen blev oprettet i, eller i
 * en, der er logget ind på den. Sessionen læses kun fra browserens egen cookie
 * og slås op i databasen; supportens sessioner tæller ikke.
 */
export async function isSignupBrowser(
  ctx: GenericEndpointContext | null | undefined,
  userId: string,
): Promise<boolean> {
  if (ctx?.path !== "/verify-email") return false;
  const { secret, authCookies, internalAdapter } = ctx.context;
  if ((await ctx.getSignedCookie(signupCookie(ctx).name, secret)) === userId) {
    return true;
  }
  const token = await ctx.getSignedCookie(
    authCookies.sessionToken.name,
    secret,
  );
  const session = token
    ? (await internalAdapter.findSession(token))?.session
    : null;
  return (
    session?.userId === userId &&
    session.expiresAt > new Date() &&
    !(session as { impersonatedBy?: string | null }).impersonatedBy
  );
}

export interface SignupInvitation {
  id: string;
  organizationId: string;
  role: string | null;
  /** Tilmeldingen kom fra invitationens eget link. */
  fromLink: boolean;
}

/** Invitationens id fra linket, som tilmeldingen skal vende tilbage til. */
export function invitationIdFromCallback(url: unknown): string | null {
  if (typeof url !== "string") return null;
  try {
    const parsed = new URL(url, "http://localhost");
    return parsed.pathname === "/auth/accept-invitation"
      ? parsed.searchParams.get("token")
      : null;
  } catch {
    return null;
  }
}

/**
 * Den gyldige invitation, en ny konto er oprettet på: linkets, ellers den
 * nyeste. `brand`: kun organisationer på kontoens brand.
 */
export async function findSignupInvitation(
  db: Pick<Db, "select">,
  { email, brand, linkId }: { email: string; brand?: string; linkId?: unknown },
): Promise<SignupInvitation | null> {
  const rows = await db
    .select({
      id: invitations.id,
      organizationId: invitations.organizationId,
      role: invitations.role,
    })
    .from(invitations)
    .innerJoin(organizations, eq(organizations.id, invitations.organizationId))
    .where(
      and(
        eq(invitations.status, "pending"),
        gt(invitations.expiresAt, new Date()),
        sql`lower(${invitations.email}) = ${email.toLowerCase()}`,
        brand ? eq(organizations.brand, brand) : undefined,
      ),
    )
    .orderBy(desc(invitations.createdAt));
  const linked = rows.find((row) => row.id === linkId);
  const invitation = linked ?? rows[0];
  return invitation ? { ...invitation, fromLink: Boolean(linked) } : null;
}

type Invited = Pick<SignupInvitation, "id" | "organizationId" | "role">;
/** `full`: ingen ledig plads. `gone`: invitationen er ikke længere åben. */
export type JoinResult = "joined" | "full" | "gone";

/**
 * Gør brugeren til medlem og brug invitationen. Spejler afterAcceptInvitation,
 * så medlemmet arver organisationens abonnement. Er organisationen fuld, står
 * invitationen åben, og brugeren kan bruge dens link senere. Organisationens
 * andre åbne invitationer til adressen annulleres.
 */
export async function joinInvitedOrg(
  db: Db,
  user: { id: string; email: string },
  invitation: Invited,
): Promise<JoinResult> {
  return db.transaction((tx) => join(tx, user, invitation));
}

async function join(
  tx: Tx,
  user: { id: string; email: string },
  invitation: Invited,
): Promise<JoinResult> {
  const orgId = invitation.organizationId;
  // Lås organisationen, så to samtidige ikke begge får den sidste plads
  // (som i enterprise/sso/auto-join.ts). Loftet og invitationen læses bagefter.
  await tx
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .for("update");
  const [open] = await tx
    .select({ expiresAt: invitations.expiresAt })
    .from(invitations)
    .where(
      and(eq(invitations.id, invitation.id), eq(invitations.status, "pending")),
    );
  if (!open) return "gone";
  const memberRows = await tx
    .select({ userId: members.userId })
    .from(members)
    .where(eq(members.organizationId, orgId));
  const isMember = memberRows.some((row) => row.userId === user.id);
  const sameAddress = sql`lower(${invitations.email}) = lower(${user.email})`;
  if (!isMember) {
    const { maxSeats, isPaid } = await resolveOrgSeatPolicy(orgId, tx);
    // En udløbet invitation holder ikke længere en plads. Betalte pladser
    // følger forbruget (billing/auto-seats.ts), og Alunta spørges uden en lås,
    // så dér skal en administrator invitere igen. Ellers kan pladsen være
    // givet til en anden.
    const expired = open.expiresAt <= new Date();
    if (expired && isPaid) return "gone";
    const reserved = expired
      ? await tx
          .select({ id: invitations.id })
          .from(invitations)
          .where(
            and(
              eq(invitations.organizationId, orgId),
              eq(invitations.status, "pending"),
              gt(invitations.expiresAt, new Date()),
              sql`not (${sameAddress})`,
            ),
          )
      : [];
    const taken = await countOtherSeats(tx, orgId, user.id);
    if (taken + reserved.length >= maxSeats) {
      return expired ? "gone" : "full";
    }
  }

  const used = await tx
    .update(invitations)
    .set({ status: "accepted" })
    .where(
      and(eq(invitations.id, invitation.id), eq(invitations.status, "pending")),
    )
    .returning({ id: invitations.id });
  if (used.length === 0) return "gone";
  await tx
    .update(invitations)
    .set({ status: "canceled" })
    .where(
      and(
        eq(invitations.organizationId, orgId),
        eq(invitations.status, "pending"),
        ne(invitations.id, invitation.id),
        sameAddress,
      ),
    );
  await tx
    .insert(members)
    .values({
      id: randomUUID(),
      organizationId: orgId,
      userId: user.id,
      role: invitation.role || "member",
    })
    .onConflictDoNothing();
  await tx
    .update(users)
    .set({ onboardingCompleted: true })
    .where(eq(users.id, user.id));
  await tx
    .update(sessions)
    .set({ activeOrganizationId: orgId })
    .where(eq(sessions.userId, user.id));
  await logOrgAudit(tx, orgId, user.id, "invitation_accepted", {
    targetEmail: user.email,
  });
  return "joined";
}

/**
 * Den invitation, der gælder for brugeren i organisationen: den nyeste, så en
 * ny rolle eller en tilbagetrækning følges. Tilmeldingen skete, mens en
 * invitation var gyldig, så mailen må bekræftes i hele linkets levetid.
 */
async function newestInvitation(
  tx: Tx,
  organizationId: string,
  email: string,
): Promise<typeof invitations.$inferSelect | null> {
  const [newest] = await tx
    .select()
    .from(invitations)
    .where(
      and(
        eq(invitations.organizationId, organizationId),
        sql`lower(${invitations.email}) = lower(${email})`,
      ),
    )
    .orderBy(desc(invitations.createdAt))
    .limit(1);
  if (newest?.status !== "pending") return null;
  const expiredMs = Date.now() - newest.expiresAt.getTime();
  return expiredMs < CONFIRMATION_MS ? newest : null;
}

interface Deferred {
  /** Null: adressen var ikke inviteret, eller kontoen fik eget arbejdsområde. */
  invitationId: string | null;
  /** Adgangen er vurderet og røres ikke igen. */
  keepPassword: boolean;
  /** `oauth`: login hos en udbyder, der ikke har bekræftet adressen. */
  kind?: "password" | "oauth";
  /** Tilmeldt fra invitationens link hos en udbyder (joinFromSignupLink). */
  fromLink?: boolean;
  /** Koden er sat fra mailen, så den beholdes. */
  passwordFromMail?: boolean;
  /** Hvordan adressen blev bekræftet. Gemt, så næste login kan prøve igen. */
  confirmed?: Confirmation;
}

interface Confirmation {
  /** Behold al adgang. */
  keep: boolean;
  /** Kontoen hos den udbyder, der bekræftede adressen (`accounts.id`). */
  accountId?: string;
}

/** Prøv igen ved en kortvarig fejl i databasen. */
export async function withRetry<T>(run: () => Promise<T>): Promise<T> {
  for (const pause of RETRY_MS) {
    try {
      return await run();
    } catch (error) {
      console.warn("Signup query failed, retrying:", redactError(error));
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  }
  return run();
}

/**
 * Markér en ny konto, til dens adresse er bekræftet. Kan det ikke gemmes,
 * fjernes kontoen, og fejlen kastes videre, så brugeren kan prøve igen.
 */
export async function deferSignup(
  db: Db,
  userId: string,
  {
    kind,
    invitationId,
    keepPassword = false,
    fromLink,
  }: Pick<Deferred, "kind" | "invitationId" | "fromLink"> & {
    keepPassword?: boolean;
  },
): Promise<void> {
  const marker = {
    id: randomUUID(),
    identifier: deferredKey(userId),
    value: JSON.stringify({
      invitationId,
      keepPassword,
      kind,
      fromLink,
    } satisfies Deferred),
    expiresAt: new Date(Date.now() + DEFERRED_MS),
  };
  try {
    // Samme id i hvert forsøg, så der højst er én markering.
    await withRetry(() =>
      db.insert(verifications).values(marker).onConflictDoNothing(),
    );
  } catch (error) {
    await removeNewSignup(db, userId);
    throw error;
  }
}

/**
 * Fjern en konto, der lige er oprettet, når tilmeldingen ikke kan gemmes. Kun
 * mens adressen er ubekræftet; er den bekræftet i mellemtiden, røres den ikke.
 * Kun kontoens egne rækker slettes, ikke andre med samme mailadresse.
 */
export async function removeNewSignup(db: Db, userId: string): Promise<void> {
  try {
    await withRetry(() =>
      db.transaction(async (tx) => {
        const [user] = await tx
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.id, userId), eq(users.emailVerified, false)))
          .for("update");
        if (!user) return;
        await tx.delete(sessions).where(eq(sessions.userId, userId));
        await tx.delete(accounts).where(eq(accounts.userId, userId));
        await tx
          .delete(emailPreferences)
          .where(eq(emailPreferences.userId, userId));
        await tx.delete(users).where(eq(users.id, userId));
      }),
    );
  } catch (error) {
    console.error("Failed to remove unfinished signup:", userId, error);
  }
}

/**
 * Er kontoens nuværende adgangskode kommet fra mailen? Det er den ved hurtig
 * tilmelding (serveren laver den og sender den kun til adressen) og efter en
 * nulstilling via mail, men ikke efter en nulstilling via SMS.
 */
export async function setPasswordFromMail(
  db: Pick<Db, "update">,
  userId: string,
  fromMail: boolean,
): Promise<void> {
  await db
    .update(verifications)
    .set({
      value: sql`jsonb_set(${verifications.value}::jsonb, '{passwordFromMail}', ${String(fromMail)}::jsonb)::text`,
    })
    .where(eq(verifications.identifier, deferredKey(userId)));
}

/** Organisationens Microsoft-tenant har bekræftet adressen. */
export async function clearProviderSignup(
  db: Pick<Db, "delete">,
  userId: string,
): Promise<void> {
  await db
    .delete(verifications)
    .where(
      and(
        eq(verifications.identifier, deferredKey(userId)),
        sql`${verifications.value}::jsonb->>'kind' = 'oauth'`,
      ),
    );
}

export interface InvitedSignupResult {
  /** `none`: kontoen venter ikke på en invitation. */
  status: "none" | "failed" | JoinResult;
  /** Token til at vælge en ny adgangskode, når den gamle adgang er fjernet. */
  newPasswordToken: string | null;
}

/**
 * Adressen er bekræftet, men adgangen fra før er ikke vurderet, fordi
 * databasen fejlede. Næste login prøver igen.
 */
export async function awaitsReview(
  db: Pick<Db, "select">,
  userId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: verifications.id })
    .from(verifications)
    .innerJoin(users, eq(users.id, userId))
    .where(
      and(
        eq(verifications.identifier, deferredKey(userId)),
        eq(users.emailVerified, true),
        sql`${verifications.value}::jsonb->>'keepPassword' is distinct from 'true'`,
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** Kontoens markering, låst så to bekræftelser tager den på skift. */
async function lockDeferred(tx: Tx, userId: string): Promise<Deferred | null> {
  const [row] = await tx
    .select({ value: verifications.value })
    .from(verifications)
    .where(eq(verifications.identifier, deferredKey(userId)))
    .for("update");
  return row ? (JSON.parse(row.value) as Deferred) : null;
}

/**
 * Login på en konto, hvis adresse ikke er bekræftet: tilmeldt fra invitationens
 * link hos en udbyder, mens organisationen var fuld. Linket giver medlemskab
 * som ved tilmeldingen, men kun på sin egen invitation. Er den afløst, udløbet
 * eller trukket tilbage, venter markeringen på bekræftelsen.
 */
export async function joinFromSignupLink(
  db: Db,
  userId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    const waiting = await lockDeferred(tx, userId);
    if (!waiting?.fromLink || !waiting.invitationId) return;
    const [linked] = await tx
      .select({
        organizationId: invitations.organizationId,
        email: users.email,
      })
      .from(invitations)
      .innerJoin(users, eq(users.id, userId))
      .where(eq(invitations.id, waiting.invitationId));
    if (!linked) return;
    const { organizationId, email } = linked;
    const newest = await newestInvitation(tx, organizationId, email);
    if (newest?.id !== waiting.invitationId || newest.expiresAt <= new Date()) {
      return;
    }
    if ((await join(tx, { id: userId, email }, newest)) === "joined") {
      await tx
        .delete(verifications)
        .where(eq(verifications.identifier, deferredKey(userId)));
    }
  });
}

/** Brugerens konti; den, der sidst blev logget ind med, står først. */
const loginAccounts = (db: Pick<Db, "select">, userId: string) =>
  db
    .select({ id: accounts.id, providerId: accounts.providerId })
    .from(accounts)
    .where(eq(accounts.userId, userId))
    .orderBy(desc(accounts.updatedAt));

/**
 * Microsoft-konti, der gælder i domænets organisation, efter samme tenant-regel
 * som auto-indmeldelsen. De beholdes, også når organisationen er fuld: kræver
 * den login med Microsoft, er det brugerens eneste vej ind.
 */
async function organizationLogins(
  tx: Tx,
  userId: string,
  org: VerifiedOrgMatch | null,
): Promise<string[]> {
  if (!org || (!org.ssoTenantId && !org.requireSsoForDomains)) return [];
  const rows = await tx
    .select({ id: accounts.id, idToken: accounts.idToken })
    .from(accounts)
    .where(
      and(
        eq(accounts.userId, userId),
        eq(accounts.providerId, MICROSOFT_PROVIDER_ID),
      ),
    );
  return rows
    .filter(({ idToken }) =>
      tenantMatches(
        org.ssoTenantId,
        decodeIdTokenClaims(readStoredIdToken(idToken))?.tid,
      ),
    )
    .map(({ id }) => id);
}

/** Kontoen findes nu, for et senere login kan ske med en anden. */
async function confirmation(
  db: Pick<Db, "select">,
  userId: string,
  { keepPassword = false, provider }: ConfirmedBy,
): Promise<Confirmation> {
  const logins = provider ? await loginAccounts(db, userId) : [];
  return {
    keep: keepPassword,
    accountId: logins.find((login) => login.providerId === provider)?.id,
  };
}

/**
 * Gem, hvordan adressen blev bekræftet, før adgangen vurderes. Fejler
 * vurderingen, følger næste login den samme afgørelse. Den første gælder.
 */
async function saveConfirmation(
  db: Db,
  userId: string,
  by: ConfirmedBy,
): Promise<void> {
  const confirmed = JSON.stringify(await confirmation(db, userId, by));
  await db
    .update(verifications)
    .set({
      value: sql`jsonb_set(${verifications.value}::jsonb, '{confirmed}', ${confirmed}::jsonb)::text`,
    })
    .where(
      and(
        eq(verifications.identifier, deferredKey(userId)),
        sql`${verifications.value}::jsonb->'confirmed' is null`,
      ),
    );
}

/**
 * Fjern adgangen fra før bekræftelsen, og lav et token til at vælge en ny
 * kode, hvis der ikke er et login tilbage. `password`: behold adgangskoden.
 * `accountIds`: behold disse konti hos en udbyder.
 * `login`: behold sessionen, når dens login beholdes eller skete fra mailen.
 */
async function removeAccess(
  tx: Tx,
  userId: string,
  {
    password,
    accountIds,
    login,
  }: { password?: boolean; accountIds: string[]; login?: CurrentLogin },
): Promise<string | null> {
  const logins = await loginAccounts(tx, userId);
  const latest = (providerId?: string) =>
    logins.find((account) => account.providerId === providerId)?.id;
  const kept = [
    ...logins.map(({ id }) => id).filter((id) => accountIds.includes(id)),
    password ? latest("credential") : undefined,
  ].filter((id) => id !== undefined);
  const usedAccount = latest(login?.provider);
  const keepSession =
    login?.fromMail || (usedAccount && kept.includes(usedAccount));
  const removed = await tx
    .delete(accounts)
    .where(
      and(
        eq(accounts.userId, userId),
        kept.length > 0 ? notInArray(accounts.id, kept) : undefined,
      ),
    )
    .returning({ id: accounts.id });
  const { deleteSessionsWithAudit } = await import(
    "@/lib/admin/impersonation-audit"
  );
  await deleteSessionsWithAudit(
    tx as unknown as Db,
    and(
      eq(sessions.userId, userId),
      login && keepSession ? ne(sessions.id, login.sessionId) : undefined,
    ),
    { path: "/verify-email" },
  );
  await tx.delete(passkeys).where(eq(passkeys.userId, userId));
  await tx.delete(twoFactors).where(eq(twoFactors.userId, userId));
  await tx.delete(trustedDevices).where(eq(trustedDevices.userId, userId));
  await tx
    .update(users)
    .set({
      twoFactorEnabled: false,
      phoneNumber: null,
      phoneNumberVerified: false,
    })
    .where(eq(users.id, userId));
  await tx
    .update(apiKeys)
    .set({ isRevoked: true, revokedAt: new Date() })
    .where(and(eq(apiKeys.userId, userId), eq(apiKeys.isRevoked, false)));
  await revokeAppAccess(tx, userId);

  // Intet at fjerne, når login med magic link allerede har gjort det.
  if (removed.length === 0 || kept.length > 0) return null;
  const token = randomBytes(24).toString("base64url");
  await tx.insert(verifications).values({
    id: randomUUID(),
    identifier: `reset-password:${token}`,
    value: userId,
    expiresAt: new Date(Date.now() + NEW_PASSWORD_LINK_MS),
  });
  return token;
}

export interface ConfirmedBy {
  /**
   * Behold al adgang: bekræftet i tilmeldingens egen browser eller af en
   * administrator.
   */
  keepPassword?: boolean;
  /** Udbyderen, der bekræftede adressen ved et login: behold det login. */
  provider?: string;
}

/** Det login, der prøver igen. Det viser ikke, hvordan adressen blev bekræftet. */
export interface CurrentLogin {
  sessionId: string;
  /** Loginnet skete med et link fra mailen. */
  fromMail: boolean;
  /** `accounts.providerId`; `credential` ved adgangskode. */
  provider?: string;
}

/**
 * Kontoens adresse er bekræftet: vurdér adgangen fra før bekræftelsen, og gør
 * brugeren til medlem af den organisation, tilmeldingen ventede på.
 *
 * Ventede den ikke på nogen, vurderes adgangen kun, når adressen nu er
 * inviteret, og invitationen står åben til linket i mailen, eller når den hører
 * til en organisations verificerede domæne (enterprise/sso/auto-join.ts), som
 * brugeren meldes ind i ved login. Ellers bruges markeringen først, når
 * brugeren er medlem, eller invitationen er væk, så en fuld organisation eller
 * en fejl kan prøves igen ved næste login. Adgangen vurderes kun den første
 * gang.
 *
 * `by` gives ved en bekræftelse, `login` ved et login. Er det ikke gemt,
 * hvordan adressen blev bekræftet, beholdes kun det, der kommer fra mailen.
 */
export async function completeInvitedSignup(
  db: Db,
  userId: string,
  by?: ConfirmedBy,
  login?: CurrentLogin,
): Promise<InvitedSignupResult> {
  const deferred = eq(verifications.identifier, deferredKey(userId));
  if (by) {
    try {
      await saveConfirmation(db, userId, by);
    } catch (error) {
      // Vurderingen nedenfor kan stadig lykkes.
      console.error("Failed to save email confirmation:", userId, error);
    }
  }
  const first = await db.transaction(async (tx) => {
    const waiting = await lockDeferred(tx, userId);
    if (!waiting) return null;
    const [user] = await tx
      .select({ email: users.email, brand: users.brand })
      .from(users)
      .where(eq(users.id, userId));
    const [awaited] = waiting.invitationId
      ? await tx
          .select({ organizationId: invitations.organizationId })
          .from(invitations)
          .where(eq(invitations.id, waiting.invitationId))
      : [];
    const domainOrg = await findVerifiedOrgForEmail(tx, user.email, user.brand);
    const invited =
      waiting.invitationId !== null ||
      (await findSignupInvitation(tx, {
        email: user.email,
        brand: isHostAuthEnabled() ? user.brand : undefined,
      })) !== null ||
      // Domænets organisation melder brugeren ind ved login.
      domainOrg !== null;

    const confirmed =
      waiting.confirmed ?? (by && (await confirmation(tx, userId, by)));
    const newPasswordToken =
      invited && !confirmed?.keep && !waiting.keepPassword
        ? await removeAccess(tx, userId, {
            password: waiting.passwordFromMail,
            accountIds: [
              ...(confirmed?.accountId ? [confirmed.accountId] : []),
              ...(await organizationLogins(tx, userId, domainOrg)),
            ],
            login,
          })
        : null;
    if (awaited) {
      await tx
        .update(verifications)
        .set({
          value: JSON.stringify({
            ...waiting,
            keepPassword: true,
          } satisfies Deferred),
        })
        .where(deferred);
    } else {
      await tx.delete(verifications).where(deferred);
    }
    return {
      email: user.email,
      organizationId: awaited?.organizationId,
      // Uden en ventende invitation har kontoen sit eget arbejdsområde.
      status: waiting.invitationId ? ("gone" as const) : ("none" as const),
      newPasswordToken,
    };
  });
  if (!first) return { status: "none", newPasswordToken: null };
  const { email, organizationId, newPasswordToken } = first;
  if (!organizationId) return { status: first.status, newPasswordToken };
  try {
    const status = await db.transaction(async (tx) => {
      // En samtidig bekræftelse kan være kommet først.
      if (!(await lockDeferred(tx, userId))) return "none";
      const invitation = await newestInvitation(tx, organizationId, email);
      const result = invitation
        ? await join(tx, { id: userId, email }, invitation)
        : "gone";
      if (result !== "full") await tx.delete(verifications).where(deferred);
      return result;
    });
    return { status, newPasswordToken };
  } catch (error) {
    // Mailen om en ny adgangskode skal af sted alligevel.
    console.error("Failed to join invited organisation:", userId, error);
    return { status: "failed", newPasswordToken };
  }
}
