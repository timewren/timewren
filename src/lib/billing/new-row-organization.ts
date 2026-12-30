import { and, eq, inArray, isNull, or } from "drizzle-orm";
import type { db as DbHandle } from "@/lib/db";
import { pgErrorCode } from "@/lib/db/pg-errors";
import { members, subscriptions } from "@/lib/db/schema";

type Tx = Parameters<Parameters<(typeof DbHandle)["transaction"]>[0]>[0];

export type NoOrganizationReason = "none" | "several" | "notAdmin" | "taken";
type NewRowOrganization =
  { organizationId: string } | { reason: NoOrganizationReason };

const canBuy = ({ role }: { role: string }) =>
  role
    .toLowerCase()
    .replaceAll(" ", "")
    .split(",")
    .some((r) => r === "owner" || r === "admin");

/**
 * Organisationen til en abonnementsrække, som admin opretter for en bruger.
 * Kun et entydigt svar bruges: brugeren er med i præcis én organisation som
 * ejer eller administrator, og den har ikke et abonnement i forvejen. En ejers
 * eller administrators række uden organisation regnes også som dens.
 */
async function organizationForNewRow(
  tx: Tx,
  userId: string,
): Promise<NewRowOrganization> {
  const [member, ...others] = await tx.query.members.findMany({
    where: eq(members.userId, userId),
    columns: { organizationId: true, role: true },
  });
  if (!member) return { reason: "none" };
  if (others.length > 0) return { reason: "several" };
  if (!canBuy(member)) return { reason: "notAdmin" };

  const { organizationId } = member;
  const everyone = await tx.query.members.findMany({
    where: eq(members.organizationId, organizationId),
    columns: { userId: true, role: true },
  });
  const taken = await tx.query.subscriptions.findFirst({
    where: or(
      eq(subscriptions.organizationId, organizationId),
      and(
        isNull(subscriptions.organizationId),
        inArray(
          subscriptions.userId,
          everyone.filter(canBuy).map((m) => m.userId),
        ),
      ),
    ),
    columns: { id: true },
  });
  return taken ? { reason: "taken" } : { organizationId };
}

/**
 * Opret rækken med `insert`, hvis organisationen er entydig. To samtidige
 * oprettelser ser begge organisationen som ledig. Derfor er transaktionen
 * serialiserbar: databasen afviser den ene, og et nyt forsøg finder den andens
 * række. Den kan være lidt om at blive synlig, så der prøves op til fem gange
 * med en kort, tilfældig pause. Der tages ingen lås, så køb og webhooks bliver
 * ikke holdt tilbage, men en række, de selv opretter samtidig, bliver heller
 * ikke set.
 */
export async function createRowForUser<T>(
  db: Pick<typeof DbHandle, "transaction">,
  userId: string,
  insert: (tx: Tx, organizationId: string) => Promise<T>,
): Promise<{ row: T } | { reason: NoOrganizationReason }> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.transaction(
        async (tx) => {
          const target = await organizationForNewRow(tx, userId);
          if ("reason" in target) return target;
          return { row: await insert(tx, target.organizationId) };
        },
        { isolationLevel: "serializable" },
      );
    } catch (err) {
      if (pgErrorCode(err) !== "40001" || attempt === 5) throw err;
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 100));
    }
  }
}
