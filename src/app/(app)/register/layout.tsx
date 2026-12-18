import { NextIntlClientProvider } from "next-intl";
import { TurnstileSiteKey } from "@/components/auth/SignupChallenge";
import { getClientMessages } from "@/i18n/server";
import { turnstileSiteKey } from "@/lib/auth/turnstile";

export default async function RegisterLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <NextIntlClientProvider
      messages={await getClientMessages("auth", "authRegister")}
    >
      <TurnstileSiteKey value={turnstileSiteKey()}>{children}</TurnstileSiteKey>
    </NextIntlClientProvider>
  );
}
