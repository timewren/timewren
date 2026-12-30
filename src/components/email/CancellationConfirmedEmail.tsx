import { Link, Text } from "@react-email/components";
import {
  FREE_MAX_ACTIVE_CLIENTS,
  FREE_MAX_SEATS,
} from "@/lib/billing/plan-gate";
import { brand as buildBrand } from "@/lib/brand";
import { mailT } from "@/lib/email/locale";
import type { MailBrand } from "@/lib/email/mail-brand";
import {
  EmailCallout,
  EmailShell,
  emailLink,
  emailMuted,
  emailText,
} from "./EmailShell";
import { mailMarkup } from "./mail-markup";

/**
 * Opsagt hos Alunta med en ubetalt faktura: kontoen går til Gratis, når
 * opsigelsen er behandlet, og ikke først på slutdatoen (#1763).
 */
export interface UnpaidCancellation {
  /** Betales fakturaen, før opsigelsen er behandlet, gælder slutdatoen. */
  canKeepAccess: boolean;
  subscriptionUrl: string;
}

interface CancellationConfirmedEmailProps {
  userName: string;
  endDate: string;
  unpaid?: UnpaidCancellation;
  /** Betalte ekstra pladser, der løber videre: antal og skrevet slutdato. */
  paidSeats?: { count: number; date: string }[];
  locale?: string;
  /** Multibrand: brandet for modtagerens konto. Udeladt = build-brandet. */
  mailBrand?: MailBrand;
}

export function CancellationConfirmedEmail({
  userName,
  endDate,
  unpaid,
  paidSeats = [],
  locale = "da",
  mailBrand,
}: CancellationConfirmedEmailProps) {
  const brand = mailBrand?.brand ?? buildBrand;
  const t = mailT("emailsBilling", locale, mailBrand?.key);
  return (
    <EmailShell
      mailBrand={mailBrand}
      locale={locale}
      preview={t("cancel.preview", { brand: brand.name })}
      kicker={t("cancel.kicker")}
      heading={t("cancel.heading")}
      footerNote={t("cancel.footerNote")}
    >
      <Text style={emailText}>{t("greeting", { name: userName })}</Text>
      <Text style={emailText}>
        {unpaid
          ? t("cancel.unpaidBody", { brand: brand.name })
          : mailMarkup(t("cancel.body", { brand: brand.name, date: endDate }))}
      </Text>
      {unpaid?.canKeepAccess && (
        <Text style={emailText}>
          {mailMarkup(t("cancel.unpaidKeep", { date: endDate }))}
        </Text>
      )}
      {unpaid && (
        <Text style={emailText}>
          {mailMarkup(t("cancel.unpaidInvoice"), {
            page: (label) => (
              <Link href={unpaid.subscriptionUrl} style={emailLink}>
                {label}
              </Link>
            ),
          })}
        </Text>
      )}
      <EmailCallout tone="warning" title={t("cancel.calloutTitle")}>
        {t(unpaid ? "cancel.unpaidCallout" : "cancel.calloutBody", {
          date: endDate,
          clients: FREE_MAX_ACTIVE_CLIENTS,
          seats: FREE_MAX_SEATS,
        })}
      </EmailCallout>
      {paidSeats.map((s) => (
        <Text key={s.date} style={emailText}>
          {t("cancel.paidSeats", { count: s.count, date: s.date })}
        </Text>
      ))}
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

export default CancellationConfirmedEmail;
