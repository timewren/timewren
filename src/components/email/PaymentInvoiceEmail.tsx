import { Link, Text } from "@react-email/components";
import { brand as buildBrand } from "@/lib/brand";
import { mailT } from "@/lib/email/locale";
import type { MailBrand } from "@/lib/email/mail-brand";
import {
  EmailButton,
  EmailCallout,
  EmailShell,
  emailLink,
  emailMuted,
  emailText,
} from "./EmailShell";
import { mailMarkup } from "./mail-markup";

interface PaymentInvoiceEmailProps {
  userName: string;
  urgency: "warning" | "urgent";
  invoiceNumber: string;
  /** Det, der mangler, formateret i modtagerens sprog. */
  amount: string;
  /** Vores signerede link til den ene faktura (lib/billing/payment-link.ts). */
  payUrl: string;
  /** Abonnementssiden bag login, hvor det faste kort skiftes. */
  subscriptionUrl: string;
  locale?: string;
  /** Multibrand: brandet for modtagerens konto. Udeladt = build-brandet. */
  mailBrand?: MailBrand;
}

/** Rykkeren med betalingslink til én faktura (#1299). */
export function PaymentInvoiceEmail({
  userName,
  urgency,
  invoiceNumber,
  amount,
  payUrl,
  subscriptionUrl,
  locale = "da",
  mailBrand,
}: PaymentInvoiceEmailProps) {
  const brand = mailBrand?.brand ?? buildBrand;
  const t = mailT("emailsBilling", locale, mailBrand?.key);
  const isUrgent = urgency === "urgent";
  const values = { brand: brand.name, number: invoiceNumber, amount };
  return (
    <EmailShell
      mailBrand={mailBrand}
      locale={locale}
      preview={t("paymentInvoice.preview", values)}
      kicker={t("paymentReminder.kicker")}
      heading={
        isUrgent
          ? t("paymentInvoice.headingUrgent", values)
          : t("paymentInvoice.headingWarning", values)
      }
      footerNote={t("paymentReminder.footerNote")}
    >
      <Text style={emailText}>{t("greeting", { name: userName })}</Text>
      <Text style={emailText}>
        {mailMarkup(t("paymentInvoice.body", values))}
      </Text>
      <EmailCallout
        tone={isUrgent ? "danger" : "warning"}
        title={t("paymentInvoice.calloutTitle")}
      >
        {t("paymentInvoice.calloutBody", values)}
      </EmailCallout>
      <EmailButton href={payUrl}>{t("paymentInvoice.button")}</EmailButton>
      <Text style={emailMuted}>{t("paymentInvoice.linkNote")}</Text>
      <Text style={emailMuted}>
        {mailMarkup(t("paymentInvoice.cardNote"), {
          link: (label) => (
            <Link href={subscriptionUrl} style={emailLink}>
              {label}
            </Link>
          ),
        })}
      </Text>
      <Text style={emailMuted}>
        {mailMarkup(t("questions", { email: brand.supportEmail }), {
          mail: (label) => (
            <Link href={`mailto:${brand.supportEmail}`} style={emailLink}>
              {label}
            </Link>
          ),
        })}
      </Text>
    </EmailShell>
  );
}

export default PaymentInvoiceEmail;
