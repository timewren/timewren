import type { MailBrand } from "@/lib/email/mail-brand";
import { MAIL, MAIL_FONT } from "./brand";
import { PersonalEmailLayout } from "./PersonalEmailLayout";

interface AdminBulkEmailProps {
  subject: string;
  /** Skrevet af en admin; brugerens egne felter er escapet (admin/users.ts). */
  bodyHtml: string;
  unsubscribeUrl?: string;
  locale?: string;
  mailBrand?: MailBrand;
}

/** Massemail fra admin: admins egen tekst i det fælles personlige layout. */
export function AdminBulkEmail({
  subject,
  bodyHtml,
  unsubscribeUrl,
  locale = "da",
  mailBrand,
}: AdminBulkEmailProps) {
  return (
    <PersonalEmailLayout
      preview={subject}
      showReplyCta={false}
      unsubscribeUrl={unsubscribeUrl}
      locale={locale}
      mailBrand={mailBrand}
    >
      <div
        style={{
          color: MAIL.text,
          fontFamily: MAIL_FONT,
          fontSize: "16px",
          lineHeight: "24px",
        }}
        // biome-ignore lint/security/noDangerouslySetInnerHtml: teksten er skrevet af en platform-admin, og flettede felter er escapet
        dangerouslySetInnerHTML={{ __html: bodyHtml }}
      />
    </PersonalEmailLayout>
  );
}

export default AdminBulkEmail;
