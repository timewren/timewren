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

interface TrialExpiredEmailProps {
  userName: string;
  upgradeUrl: string;
  /** Navne på medlemmer ud over Gratis' pladser (låst, se freeSeatHolderIds). */
  pausedMembers: string[];
  activeClients: number;
  maxSeats: number;
  maxActiveClients: number;
  locale?: string;
  /** Multibrand: brandet for modtagerens konto. Udeladt = build-brandet. */
  mailBrand?: MailBrand;
}

/** Mail til ejeren, når prøven er slut og kontoen er faldet til Gratis (#1290). */
export function TrialExpiredEmail({
  userName,
  upgradeUrl,
  pausedMembers,
  activeClients,
  maxSeats,
  maxActiveClients,
  locale = "da",
  mailBrand,
}: TrialExpiredEmailProps) {
  const brand = mailBrand?.brand ?? buildBrand;
  const t = mailT("emailsBilling", locale, mailBrand?.key);
  return (
    <EmailShell
      mailBrand={mailBrand}
      locale={locale}
      preview={t("trialExpired.preview")}
      kicker={t("trialExpired.kicker")}
      heading={t("trialExpired.heading")}
      footerNote={t("trialExpired.footerNote")}
    >
      <Text style={emailText}>{t("greeting", { name: userName })}</Text>
      <Text style={emailText}>{mailMarkup(t("trialExpired.body"))}</Text>
      <Text style={emailText}>
        {t("trialExpired.limits", {
          seats: maxSeats,
          clients: maxActiveClients,
        })}
        {activeClients >= maxActiveClients && (
          <>
            {" "}
            {t("trialExpired.clientsAtLimit", {
              active: activeClients,
              clients: maxActiveClients,
            })}
          </>
        )}
      </Text>
      {pausedMembers.length > 0 && (
        <EmailCallout
          tone="warning"
          title={t("trialExpired.pausedTitle", {
            count: pausedMembers.length,
          })}
        >
          <p style={{ margin: "0 0 8px 0" }}>{t("trialExpired.pausedBody")}</p>
          {pausedMembers.map((name, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: navne kan gå igen
            <p key={i} style={{ margin: "0 0 2px 0" }}>
              • {name}
            </p>
          ))}
          <p style={{ margin: "8px 0 0 0" }}>{t("trialExpired.pausedFix")}</p>
        </EmailCallout>
      )}
      <EmailButton href={upgradeUrl}>{t("trialExpired.button")}</EmailButton>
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

export default TrialExpiredEmail;
