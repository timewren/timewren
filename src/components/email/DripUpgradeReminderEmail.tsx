import { Text } from "@react-email/components";
import { mailT } from "@/lib/email/locale";
import type { MailBrand } from "@/lib/email/mail-brand";
import {
  PersonalButton,
  PersonalEmailLayout,
  personalText,
} from "./PersonalEmailLayout";

interface DripUpgradeReminderEmailProps {
  /** Synligt afmeldingslink; sættes sammen med List-Unsubscribe-headeren. */
  unsubscribeUrl?: string;
  userName: string;
  daysLeft: number;
  /** Datoen, prøven slutter, formateret i modtagerens sprog. */
  endDate: string;
  dashboardUrl?: string;
  locale?: string;
  /** Multibrand: brandet for modtagerens konto. Udeladt = build-brandet. */
  mailBrand?: MailBrand;
}

export function DripUpgradeReminderEmail({
  unsubscribeUrl,
  mailBrand,
  userName,
  daysLeft,
  endDate,
  dashboardUrl = mailBrand
    ? `${mailBrand.dashboardUrl}`
    : "https://timetrack.dk/dashboard",
  locale = "da",
}: DripUpgradeReminderEmailProps) {
  const t = mailT("emailsDrip", locale, mailBrand?.key);
  const billing = mailT("emailsBilling", locale, mailBrand?.key);
  // daysLeft er kalenderdage, så 0 betyder i dag.
  const when =
    daysLeft <= 0
      ? t("upgrade.whenNow")
      : t("upgrade.whenDays", { days: daysLeft });

  return (
    <PersonalEmailLayout
      unsubscribeUrl={unsubscribeUrl}
      mailBrand={mailBrand}
      locale={locale}
      preview={t("upgrade.preview", { when })}
      showReplyCta={false}
    >
      <Text style={personalText}>{t("greeting", { name: userName })}</Text>

      <Text style={personalText}>{t("upgrade.body", { date: endDate })}</Text>

      <Text style={personalText}>{billing("trial.chargeManage")}</Text>

      <PersonalButton href={`${dashboardUrl}/settings/subscription`}>
        {billing("trial.manageButton")}
      </PersonalButton>
    </PersonalEmailLayout>
  );
}

export default DripUpgradeReminderEmail;
