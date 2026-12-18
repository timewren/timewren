import { Text } from "@react-email/components";
import { brand as buildBrand } from "@/lib/brand";
import { mailT } from "@/lib/email/locale";
import type { MailBrand } from "@/lib/email/mail-brand";
import {
  EmailButton,
  EmailCallout,
  EmailShell,
  emailMuted,
  emailText,
} from "./EmailShell";
import { mailMarkup } from "./mail-markup";

interface PauseRequestedEmailProps {
  userName: string;
  months: number;
  subscriptionUrl: string;
  locale?: string;
  /** Multibrand: brandet for modtagerens konto. Udeladt = build-brandet. */
  mailBrand?: MailBrand;
}

/** Kvittering til kunden for en anmodning om pause (#1292). */
export function PauseRequestedEmail({
  userName,
  months,
  subscriptionUrl,
  locale = "da",
  mailBrand,
}: PauseRequestedEmailProps) {
  const brand = mailBrand?.brand ?? buildBrand;
  const t = mailT("emailsBilling", locale, mailBrand?.key);
  return (
    <EmailShell
      mailBrand={mailBrand}
      locale={locale}
      preview={t("pause.preview", { brand: brand.name, months })}
      kicker={t("pause.kicker")}
      heading={t("pause.heading")}
      footerNote={t("pause.footerNote")}
    >
      <Text style={emailText}>{t("greeting", { name: userName })}</Text>
      <Text style={emailText}>
        {mailMarkup(t("pause.body", { brand: brand.name, months }))}
      </Text>
      <EmailCallout tone="info" title={t("pause.calloutTitle")}>
        {t("pause.calloutBody")}
      </EmailCallout>
      <EmailButton href={subscriptionUrl}>{t("pause.button")}</EmailButton>
      <Text style={emailMuted}>
        {t("pause.changedMind", { email: brand.supportEmail })}
      </Text>
    </EmailShell>
  );
}

export default PauseRequestedEmail;
