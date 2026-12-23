import { createEmailVerificationToken } from "better-auth/api";
import {
  and,
  eq,
  exists,
  inArray,
  isNotNull,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { db } from "@/lib/db";
import { accounts, emailEvents, sentEmails, users } from "@/lib/db/schema";
import { DeliveryRejected } from "./delivery-rejection";
import { sendVerificationEmail } from "./verification";

// Hourly runs inside the send window (08-20 Copenhagen): about an hour after
// signup, and again after a day. The windows leave room for the night pause.
// Never catch up a missed stage: after 48 hours no reminder is sent.
export function dueReminder(hours: number, stage: number | null) {
  if (stage === 0 && hours >= 1 && hours < 20) return 1;
  if ((stage === 0 || stage === 1) && hours >= 24 && hours < 48) return 2;
  return null;
}

type Recipient = Pick<
  typeof users.$inferSelect,
  "id" | "email" | "name" | "brand" | "createdAt" | "signupReminders"
>;

export async function remindUnverified(user: Recipient, now: Date) {
  const stage = user.signupReminders;
  const next = dueReminder(
    (now.getTime() - user.createdAt.getTime()) / 3600000,
    stage,
  );
  if (stage === null || !next) return false;

  // Unlike a requested resend, an automatic reminder must fail closed.
  // A later webhook can overwrite latestStatus. Check the event history too.
  const blocked = ["bounced", "complained", "suppressed"];
  const suppression = db
    .select({ id: sentEmails.id })
    .from(sentEmails)
    .leftJoin(
      emailEvents,
      eq(emailEvents.resendEmailId, sentEmails.resendEmailId),
    )
    .where(
      and(
        sql`lower(${sentEmails.recipientEmail}) = lower(${user.email})`,
        or(
          isNotNull(sentEmails.bouncedAt),
          inArray(sentEmails.latestStatus, blocked),
          inArray(emailEvents.eventType, blocked),
        ),
      ),
    );
  // The provider may have accepted the message even if sent_emails failed to persist.
  const webhookSuppression = db
    .select({ id: emailEvents.id })
    .from(emailEvents)
    .where(
      and(
        inArray(emailEvents.eventType, blocked),
        sql`exists (
        select 1 from jsonb_array_elements_text(
          case when jsonb_typeof(${emailEvents.metadata}->'to') = 'array'
            then ${emailEvents.metadata}->'to'
            else jsonb_build_array(${emailEvents.metadata}->'to') end
        ) as recipient(address)
        where lower(recipient.address) = lower(${user.email})
      )`,
      ),
    );
  const credential = db
    .select({ id: accounts.id })
    .from(accounts)
    .where(
      and(eq(accounts.userId, user.id), eq(accounts.providerId, "credential")),
    );

  const { authForBrand } = await import("@/lib/auth");
  const ctx = await authForBrand(user.brand).$context;
  const token = await createEmailVerificationToken(
    ctx.secret,
    user.email,
    undefined,
    ctx.options.emailVerification?.expiresIn,
    { userId: user.id, reminder: next },
  );
  const link = new URL(`${ctx.baseURL}/verify-email`);
  link.searchParams.set("token", token);
  link.searchParams.set("callbackURL", "/dashboard");

  const [claimed] = await db
    .update(users)
    .set({ signupReminders: next })
    .where(
      and(
        eq(users.id, user.id),
        eq(users.email, user.email),
        eq(users.emailVerified, false),
        eq(users.signupReminders, stage),
        exists(credential),
        notExists(suppression),
        notExists(webhookSuppression),
      ),
    )
    .returning({ id: users.id });
  if (!claimed) return false;
  try {
    const result = await sendVerificationEmail({
      to: user.email,
      userId: user.id,
      name: user.name,
      brand: user.brand,
      verificationUrl: link.href,
      reminder: true,
    });
    return !(result && "skipped" in result);
  } catch (error) {
    if (error instanceof DeliveryRejected) {
      await db
        .update(users)
        .set({ signupReminders: stage })
        .where(
          and(
            eq(users.id, user.id),
            eq(users.email, user.email),
            eq(users.emailVerified, false),
            eq(users.signupReminders, next),
          ),
        );
    }
    throw error;
  }
}
