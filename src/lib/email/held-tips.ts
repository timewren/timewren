import { and, eq, like } from "drizzle-orm";
import { db } from "@/lib/db";
import { emailDeliveryLogs } from "@/lib/db/schema";
import type { EmailType } from "./email-types";

/**
 * Tips, som stod for tur, men ikke blev sendt, fordi brugeren ikke har slået
 * dem til. De optager stadig deres plads i drip-rækken: ingen anden mail den
 * dag, og derefter fortsætter rækken i samme takt, som hvis tippet var sendt.
 * Rækken i email_delivery_logs er status "skipped" og aldrig en afsendelse;
 * sent_emails er uændret, så tippet kan sendes, hvis brugeren slår tips til.
 */
export async function heldTips(
  userId: string,
): Promise<{ emailType: string; sentAt: Date }[]> {
  return db
    .select({
      emailType: emailDeliveryLogs.templateType,
      sentAt: emailDeliveryLogs.sentAt,
    })
    .from(emailDeliveryLogs)
    .where(
      and(
        eq(emailDeliveryLogs.userId, userId),
        eq(emailDeliveryLogs.status, "skipped"),
        like(emailDeliveryLogs.templateType, "drip_%"),
      ),
    );
}

export async function holdTip(
  user: { id: string; email: string },
  emailType: EmailType,
  now: Date,
): Promise<void> {
  await db.insert(emailDeliveryLogs).values({
    userId: user.id,
    to: user.email,
    subject: "",
    templateType: emailType,
    status: "skipped",
    sentAt: now,
    metadata: { reason: "tips_off" },
  });
}
