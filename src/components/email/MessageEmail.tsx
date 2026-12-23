import { Text } from "@react-email/components";
import type { MailBrand } from "@/lib/email/mail-brand";
import { EmailButton, EmailShell, emailText } from "./EmailShell";

interface MessageEmailProps {
  heading: string;
  /** Teksten; en tom linje skiller to afsnit. */
  message: string;
  kicker?: string;
  cta?: { label: string; url: string };
  /** Se EmailShell: "kunde", når mailen går til brugerens kunde. */
  audience?: "bruger" | "kunde";
  /** Afsenderens firma, øverst i mails til en kunde. */
  senderName?: string;
  locale?: string;
  mailBrand?: MailBrand;
}

/** En kort besked i det fælles layout: overskrift, afsnit og evt. én knap. */
export function MessageEmail({
  heading,
  message,
  kicker,
  cta,
  audience,
  senderName,
  locale = "da",
  mailBrand,
}: MessageEmailProps) {
  return (
    <EmailShell
      mailBrand={mailBrand}
      locale={locale}
      preview={heading}
      heading={heading}
      kicker={kicker}
      audience={audience}
      brandName={senderName}
    >
      {message
        .split(/\n{2,}/)
        .filter((paragraph) => paragraph.trim())
        .map((paragraph) => (
          <Text
            key={paragraph}
            style={{ ...emailText, whiteSpace: "pre-line" }}
          >
            {paragraph}
          </Text>
        ))}
      {cta && <EmailButton href={cta.url}>{cta.label}</EmailButton>}
    </EmailShell>
  );
}

export default MessageEmail;
