import { createHash } from "node:crypto";
import { createElement } from "react";
import { DesktopLicenseEmail } from "@/components/email/DesktopLicenseEmail";
import { DESKTOP_LIFETIME_MAX_DEVICES, getAppUrl } from "@/lib/config";
import { brandFromLicenseKey } from "@/lib/desktop-license-brand";
import { mailT } from "@/lib/email/locale";
import { mailBrandFor } from "@/lib/email/mail-brand";
import { getRecipientLocale } from "@/lib/email/recipient-locale";
import { isMailAvailable } from "@/lib/email/transport";
import { DEFAULT_FROM_EMAIL, resend } from "@/lib/resend";
import { renderEmail } from "./render-email";

/** The buyer has a license but may not have got the key. */
export class LicenseMailError extends Error {
  constructor() {
    super("The license key email was not sent");
    this.name = "LicenseMailError";
  }
}

/**
 * Send the desktop license key to a buyer. Shared by the Stripe webhook (on
 * purchase) and the self-service "resend my key" flow.
 */
export async function sendLicenseKeyEmail(opts: {
  to: string;
  licenseKey: string;
  tier: string;
  name?: string | null;
  maxDevices?: number;
  /** Buyer's language when there is no profile (TimeWren checkout locale). */
  locale?: string | null;
  /**
   * For a caller that is run again after an error: a mail that could not be
   * sent throws, and the key keeps a new attempt from sending the same mail
   * twice. Without it a failure is only logged.
   */
  idempotencyKey?: string;
}): Promise<void> {
  const { to, licenseKey, tier, name } = opts;
  // The key's prefix says whose licence it is: TimeWren buyers get a TimeWren
  // mail (sender, logo, texts), never a TimeTrack one.
  const mailBrand =
    brandFromLicenseKey(licenseKey) === "timewren"
      ? mailBrandFor("timewren")
      : undefined;

  if (!isMailAvailable()) {
    console.warn("[Desktop License] No mail transport set, skipping email");
    if (opts.idempotencyKey) throw new LicenseMailError();
    return;
  }

  const locale = await getRecipientLocale({
    email: to,
    fallback: opts.locale ?? mailBrand?.locale,
  });
  const t = mailT("emailsDrip", locale, mailBrand?.key);
  const appUrl = mailBrand?.siteUrl ?? getAppUrl();
  const tierLabel =
    tier === "lifetime" ? "Lifetime" : tier === "team" ? "Team" : "Solo";
  const maxDevices =
    opts.maxDevices ??
    (tier === "lifetime"
      ? DESKTOP_LIFETIME_MAX_DEVICES
      : tier === "team"
        ? 10
        : 2);
  const { html, text } = await renderEmail(
    createElement(DesktopLicenseEmail, {
      name,
      licenseKey,
      tierLabel,
      maxDevices,
      appUrl,
      locale,
      mailBrand,
    }),
  );

  const mail = {
    from: mailBrand?.from ?? DEFAULT_FROM_EMAIL,
    to,
    subject: t("desktopLicense.subject", { tier: tierLabel }),
    html,
    text,
  };
  // The provider rejects a key it has seen with other content. The buyer's name
  // or language can change between two attempts, so the content is in the key.
  const idempotencyKey =
    opts.idempotencyKey &&
    `${opts.idempotencyKey}/${createHash("sha256").update(JSON.stringify(mail)).digest("hex").slice(0, 32)}`;
  let sent = false;
  try {
    const result = await resend.emails.send(
      mail,
      idempotencyKey ? { idempotencyKey } : undefined,
    );
    if (result.error) {
      console.error(
        "[Desktop License] Failed to send license email:",
        result.error,
      );
    } else {
      sent = true;
    }
  } catch (error) {
    console.error("[Desktop License] Email send error:", error);
  }
  if (!sent && idempotencyKey) {
    throw new LicenseMailError();
  }
}
