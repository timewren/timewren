import { Link, Text } from "@react-email/components";
import { brand } from "@/lib/brand";
import { mailT } from "@/lib/email/locale";
import {
  EmailButton,
  EmailKeyValue,
  EmailShell,
  emailLink,
  emailMuted,
  emailText,
} from "./EmailShell";
import { mailMarkup } from "./mail-markup";

interface FirstPaymentEmailProps {
  userName: string;
  /** "om 7 dage" på modtagerens sprog (trialWhen). */
  when: string;
  planTier: "privat" | "solo" | "team" | "business";
  /** Beløbet, der trækkes, inkl. evt. moms, formateret med valuta. */
  amount: string;
  hasVat: boolean;
  /** Et tidligere varsel i prøven havde et andet beløb: datoen og beløbet. */
  previous?: { date: string; amount: string };
  interval: 1 | 12;
  paymentDate: string;
  trialEndDate: string;
  subscriptionUrl: string;
  locale?: string;
}

/**
 * Servicemail før den første betaling hos Alunta. Kun TimeTrack: TimeWren
 * opkræves af Stripe og har sit eget varsel (TrialEndingEmail med `charge`).
 */
export function FirstPaymentEmail({
  userName,
  when,
  planTier,
  amount,
  hasVat,
  previous,
  interval,
  paymentDate,
  trialEndDate,
  subscriptionUrl,
  locale = "da",
}: FirstPaymentEmailProps) {
  const t = mailT("emailsBilling", locale);
  return (
    <EmailShell
      locale={locale}
      preview={t("firstPayment.preview", { amount, date: paymentDate })}
      kicker={t("firstPayment.kicker")}
      heading={t("firstPayment.heading", { when })}
      footerNote={t("firstPayment.footerNote")}
    >
      <Text style={emailText}>{t("greeting", { name: userName })}</Text>
      <Text style={emailText}>
        {mailMarkup(
          t("firstPayment.body", { trialEnd: trialEndDate, date: paymentDate }),
        )}
      </Text>
      <EmailKeyValue
        rows={[
          {
            label: t("firstPayment.plan"),
            value: t(`firstPayment.plans.${planTier}`),
          },
          {
            label: t("firstPayment.amount"),
            value: hasVat
              ? t("firstPayment.inclVat", { amount })
              : t("firstPayment.noVat", { amount }),
            strong: true,
          },
          {
            label: t("firstPayment.interval"),
            value:
              interval === 12
                ? t("firstPayment.yearly")
                : t("firstPayment.monthly"),
          },
          { label: t("firstPayment.date"), value: paymentDate },
        ]}
      />
      {previous && (
        <Text style={emailText}>{t("firstPayment.changed", previous)}</Text>
      )}
      <Text style={emailText}>{t("firstPayment.later")}</Text>
      <Text style={emailText}>
        {mailMarkup(t("firstPayment.cancel", { trialEnd: trialEndDate }))}
      </Text>
      <EmailButton href={subscriptionUrl}>
        {t("trial.manageButton")}
      </EmailButton>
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

export default FirstPaymentEmail;
