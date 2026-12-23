import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { trackEventOnce } from "@/lib/telemetry/track";
import { DeliveryRejected } from "./delivery-rejection";
import { sendDripWelcomeEmail } from "./drip";
import { sendWelcomeEmail } from "./welcome";

export async function sendPendingWelcome(user: { id: string }) {
  // Only new signups have a pending sequence. Claim it before sending,
  // including when two verification requests finish concurrently.
  const [recipient] = await db
    .update(users)
    .set({ signupReminders: null })
    .where(
      and(
        eq(users.id, user.id),
        eq(users.emailVerified, true),
        isNotNull(users.signupReminders),
      ),
    )
    .returning({
      email: users.email,
      name: users.name,
      brand: users.brand,
      createdAt: users.createdAt,
    });
  if (!recipient) return false;
  // Tragten: adressen er bekræftet (eller kom bekræftet fra OAuth). Kun
  // minutter fra tilmelding, ingen persondata.
  trackEventOnce({
    userId: user.id,
    event: "signup.email_verified",
    metadata: {
      minutesSinceSignup: Math.max(
        0,
        Math.floor((Date.now() - recipient.createdAt.getTime()) / 60_000),
      ),
    },
  });
  const params = { to: recipient.email, userId: user.id };
  try {
    const result =
      recipient.brand === "timetrack"
        ? await sendDripWelcomeEmail({ ...params, userName: recipient.name })
        : await sendWelcomeEmail({
            ...params,
            name: recipient.name,
            brand: recipient.brand,
          });
    return !(result && "skipped" in result);
  } catch (error) {
    if (error instanceof DeliveryRejected) {
      // Keep reminders exhausted even if the account later changes email.
      await db
        .update(users)
        .set({ signupReminders: 2 })
        .where(
          and(
            eq(users.id, user.id),
            eq(users.email, recipient.email),
            eq(users.emailVerified, true),
            isNull(users.signupReminders),
          ),
        );
    }
    throw error;
  }
}
