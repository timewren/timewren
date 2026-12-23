import { Text } from "@react-email/components";
import { brand } from "@/lib/brand";
import { mailT } from "@/lib/email/locale";
import { MAIL } from "./brand";
import {
  EmailButton,
  EmailCallout,
  EmailKeyValue,
  EmailShell,
  EmailStatusText,
  emailMuted,
  emailText,
} from "./EmailShell";

export interface AdminDigestEmailProps {
  weekLabel: string;
  /** Falsk uden betalingsudbyder: MRR-/abonnementsafsnittet udelades. */
  showBilling?: boolean;
  mrr: string;
  mrrChange: string;
  mrrChangeTone: "up" | "down" | "none";
  activeSubscriptions: number;
  trialsEndingSoon: number;
  alerts: string[];
  newSignups: number;
  signups: { name: string; detail: string }[];
  /** Ugens opsigelser (#1292); udeladt uden betalingsudbyder. */
  cancellations?: {
    total: number;
    reasons: { label: string; value: string }[];
    comments: { label: string; value: string }[];
  };
  pauseRequestCount?: number;
  pauseRequests?: { label: string; value: string }[];
  adminUrl: string;
  locale?: string;
}

/** Ugentlig intern briefing til admins. */
export function AdminDigestEmail({
  weekLabel,
  showBilling = true,
  mrr,
  mrrChange,
  mrrChangeTone,
  activeSubscriptions,
  trialsEndingSoon,
  alerts,
  newSignups,
  signups,
  cancellations,
  pauseRequestCount,
  pauseRequests = [],
  adminUrl,
  locale = "da",
}: AdminDigestEmailProps) {
  const t = mailT("emailsReports", locale);
  return (
    <EmailShell
      locale={locale}
      preview={t("admin.digestPreview", { week: weekLabel })}
      kicker={t("admin.kicker")}
      heading={t("admin.digestHeading")}
      footerNote={t("admin.footerNote", { brand: brand.name })}
    >
      <Text style={{ ...emailMuted, margin: "-8px 0 16px 0" }}>
        {weekLabel}
      </Text>

      {alerts.length > 0 && (
        <EmailCallout tone="danger" title={t("admin.attention")}>
          {alerts.map((a) => (
            <div key={a}>{a}</div>
          ))}
        </EmailCallout>
      )}

      {showBilling && (
        <>
          <Text style={{ ...emailText, fontWeight: 700, margin: "16px 0 4px" }}>
            {t("admin.business")}
          </Text>
          <EmailKeyValue
            rows={[
              { label: "MRR", value: mrr, strong: true },
              {
                label: t("admin.mrrChange"),
                value:
                  mrrChangeTone === "up" || mrrChangeTone === "down" ? (
                    <EmailStatusText
                      tone={mrrChangeTone === "up" ? "success" : "danger"}
                    >
                      {mrrChange}
                    </EmailStatusText>
                  ) : (
                    <span className="tt-muted" style={{ color: MAIL.muted }}>
                      {mrrChange}
                    </span>
                  ),
              },
              {
                label: t("admin.activeSubs"),
                value: String(activeSubscriptions),
              },
              {
                label: t("admin.trialsEnding"),
                value: String(trialsEndingSoon),
              },
            ]}
          />
        </>
      )}

      <Text style={{ ...emailText, fontWeight: 700, margin: "16px 0 4px" }}>
        {t("admin.newUsers", { count: newSignups })}
      </Text>
      {signups.length === 0 ? (
        <Text style={emailMuted}>{t("admin.noNewUsers")}</Text>
      ) : (
        <EmailKeyValue
          rows={signups.map((s) => ({ label: s.name, value: s.detail }))}
        />
      )}

      {cancellations && (
        <>
          <Text style={{ ...emailText, fontWeight: 700, margin: "16px 0 4px" }}>
            {t("admin.cancellations", { count: cancellations.total })}
          </Text>
          {cancellations.total === 0 ? (
            <Text style={emailMuted}>{t("admin.noCancellations")}</Text>
          ) : (
            <EmailKeyValue rows={cancellations.reasons} />
          )}
          {cancellations.comments.length > 0 && (
            <>
              <Text style={{ ...emailMuted, margin: "12px 0 4px" }}>
                {t("admin.cancellationComments")}
              </Text>
              <EmailKeyValue rows={cancellations.comments} />
            </>
          )}
        </>
      )}

      {pauseRequests.length > 0 && (
        <>
          <Text style={{ ...emailText, fontWeight: 700, margin: "16px 0 4px" }}>
            {t("admin.pauseRequests", {
              count: pauseRequestCount ?? pauseRequests.length,
            })}
          </Text>
          <EmailKeyValue rows={pauseRequests} />
        </>
      )}

      <EmailButton href={adminUrl}>{t("admin.open")}</EmailButton>
    </EmailShell>
  );
}

export default AdminDigestEmail;
