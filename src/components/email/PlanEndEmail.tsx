import { Link, Text } from "@react-email/components";
import type { PlanEndKind } from "@/lib/billing/plan-end";
import { brand as buildBrand } from "@/lib/brand";
import { mailT } from "@/lib/email/locale";
import type { MailBrand } from "@/lib/email/mail-brand";
import {
  EmailButton,
  EmailShell,
  emailLink,
  emailMuted,
  emailText,
} from "./EmailShell";
import { mailMarkup } from "./mail-markup";

interface PlanEndEmailProps {
  kind: PlanEndKind;
  userName: string;
  /** Slutdatoen, skrevet på modtagerens sprog. */
  endDate: string;
  exportUrl: string;
  maxSeats: number;
  maxActiveClients: number;
  /** Betalte ekstra pladser, der løber videre: antal og skrevet slutdato. */
  paidSeats?: { count: number; date: string }[];
  locale?: string;
  /** Multibrand: brandet for modtagerens konto. Udeladt = build-brandet. */
  mailBrand?: MailBrand;
}

/**
 * Servicemail til en opsagt kunde: slutdato, hvad der sker med kontoen, og
 * eksport (#1298). Den må ikke sælge: ingen nyheder, planer eller priser.
 */
export function PlanEndEmail({
  kind,
  userName,
  endDate,
  exportUrl,
  maxSeats,
  maxActiveClients,
  paidSeats = [],
  locale = "da",
  mailBrand,
}: PlanEndEmailProps) {
  const brand = mailBrand?.brand ?? buildBrand;
  const t = mailT("emailsBilling", locale, mailBrand?.key);
  const key = kind === "ending" ? "planEnding" : "planEnded";
  return (
    <EmailShell
      mailBrand={mailBrand}
      locale={locale}
      preview={t(`${key}.preview`)}
      kicker={t("cancel.kicker")}
      heading={t(`${key}.heading`, { date: endDate })}
      footerNote={t(`${key}.footerNote`)}
    >
      <Text style={emailText}>{t("greeting", { name: userName })}</Text>
      <Text style={emailText}>
        {mailMarkup(t(`${key}.body`, { date: endDate }))}
      </Text>
      <Text style={emailText}>
        {t(`${key}.free`, { seats: maxSeats, clients: maxActiveClients })}
      </Text>
      {paidSeats.map((s) => (
        <Text key={s.date} style={emailText}>
          {t("planEnding.paidSeats", { count: s.count, date: s.date })}
        </Text>
      ))}
      <Text style={emailText}>{t(`${key}.data`)}</Text>
      <EmailButton href={exportUrl}>{t(`${key}.button`)}</EmailButton>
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

export default PlanEndEmail;
