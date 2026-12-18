import { NextIntlClientProvider } from "next-intl";
import { TurnstileSiteKey } from "@/components/auth/SignupChallenge";
import { getClientMessages } from "@/i18n/server";
import { turnstileSiteKey } from "@/lib/auth/turnstile";
import { isDemoMode } from "@/lib/demo/demo-mode";

export default async function LoginLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <NextIntlClientProvider
      messages={
        await getClientMessages(
          "auth",
          "authLogin",
          // Kun demoen (DEMO_MODE=1) bruger demo-teksterne.
          ...(isDemoMode() ? ["demo"] : []),
        )
      }
    >
      <TurnstileSiteKey value={turnstileSiteKey()}>{children}</TurnstileSiteKey>
    </NextIntlClientProvider>
  );
}
