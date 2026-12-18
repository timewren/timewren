import { createElement } from "react";
import { VerificationEmail } from "@/components/email/VerificationEmail";
import { mailT } from "@/lib/email/locale";
import { resolveMailBrand } from "@/lib/email/mail-brand";
import { getRecipientLocale } from "@/lib/email/recipient-locale";
import { isMailAvailable } from "@/lib/email/transport";
import { DEFAULT_FROM_EMAIL, resend } from "@/lib/resend";
import { deliveryError } from "./delivery-rejection";
import { withEmailLogging } from "./logger";
import { renderEmail } from "./render-email";

interface VerificationEmailParams {
  reminder?: boolean;
  to: string;
  name: string;
  verificationUrl: string;
  userId?: string;
  /** users.brand, hvis kendt (null = standard). Udeladt = slås op. */
  brand?: string | null;
}

export async function sendVerificationEmail({
  to,
  name,
  verificationUrl,
  userId,
  brand,
  reminder = false,
}: VerificationEmailParams) {
  // Check if Resend API key is configured
  if (!isMailAvailable()) {
    console.error("RESEND_API_KEY is not configured");
    throw new Error(
      "Email service not configured. Contact administrator to set up RESEND_API_KEY.",
    );
  }

  const mb = await resolveMailBrand({ brand, userId, email: to });
  const locale = await getRecipientLocale({
    userId: userId,
    email: to,
    fallback: mb?.locale,
  });
  const t = mailT("emailsAuth", locale, mb?.key);

  const { html: emailHtml, text } = await renderEmail(
    createElement(VerificationEmail, {
      name,
      verificationUrl,
      reminder,
      locale,
      mailBrand: mb,
    }),
  );

  const subject = t(
    reminder ? "verification.reminderSubject" : "verification.subject",
  );
  const emailType = reminder ? "verification_reminder" : "email_verification";

  return withEmailLogging(
    { emailType, to, subject, userId },
    async () => {
      const response = await resend.emails.send({
        from: mb?.from ?? DEFAULT_FROM_EMAIL,
        to,
        subject,
        html: emailHtml,
        text,
      });

      if (response.error) {
        throw deliveryError(
          "Failed to send verification email",
          response.error.statusCode,
        );
      }

      return response;
    },
    userId ? { userId, emailType } : undefined,
  );
}
