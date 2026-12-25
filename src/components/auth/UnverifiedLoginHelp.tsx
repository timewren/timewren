"use client";

import { MailWarning } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { useSignupChallenge } from "@/components/auth/SignupChallenge";
import { authClient } from "@/lib/auth-client";

type SendState = "idle" | "sending" | "sent" | "error";

/**
 * Login med en adresse, der ikke er bekræftet endnu: i stedet for en rød
 * fejl får brugeren en vej videre. Primært et nyt bekræftelseslink (beholder
 * adgangskoden, medmindre adressen er inviteret, og linket åbnes i en anden
 * browser end tilmeldingens; så kommer der en mail om at vælge en ny);
 * sekundært et login-link, der også bekræfter adressen, men
 * hvor better-auth fjerner adgangskoden fra den ubeviste tilmelding.
 */
export function UnverifiedLoginHelp({
  email,
  callbackURL,
}: {
  email: string;
  callbackURL: string;
}) {
  const t = useTranslations("authLogin");
  const [resend, setResend] = useState<SendState>("idle");
  const [magic, setMagic] = useState<SendState>("idle");
  // Login-linket går gennem samme botværn som tilmelding (signup-guard)
  const challenge = useSignupChallenge();

  const sendVerification = async () => {
    setResend("sending");
    try {
      const result = await authClient.sendVerificationEmail({
        email,
        callbackURL,
      });
      setResend(result.error ? "error" : "sent");
    } catch {
      setResend("error");
    }
  };

  const sendMagicLink = async () => {
    setMagic("sending");
    try {
      const result = await authClient.signIn.magicLink(
        { email, callbackURL },
        challenge.fetchOptions,
      );
      setMagic(result.error ? "error" : "sent");
    } catch {
      setMagic("error");
    } finally {
      challenge.reset();
    }
  };

  return (
    <div
      role="status"
      className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200"
    >
      <p className="flex items-center gap-2 font-medium">
        <MailWarning className="h-5 w-5 shrink-0" aria-hidden="true" />
        {t("unverified.title")}
      </p>
      <p>{t("unverified.text", { email })}</p>
      <button
        type="button"
        onClick={sendVerification}
        disabled={resend === "sending" || resend === "sent"}
        className="inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-tt-gran px-4 py-2 text-sm font-semibold text-tt-paa-gran hover:bg-tt-gran-moerk disabled:opacity-60"
      >
        {resend === "sending"
          ? t("unverified.sending")
          : t("unverified.resend")}
      </button>
      {resend === "sent" && <p>{t("unverified.sent")}</p>}
      {resend === "error" && <p>{t("unverified.failed")}</p>}
      <div className="border-t border-amber-200 pt-3 dark:border-amber-800">
        {magic === "sent" ? (
          <p>{t("unverified.magicLinkSent")}</p>
        ) : (
          <>
            {challenge.widget}
            <button
              type="button"
              onClick={sendMagicLink}
              disabled={magic === "sending" || challenge.pending}
              className="min-h-11 font-medium underline underline-offset-4 disabled:opacity-60"
            >
              {magic === "sending"
                ? t("unverified.sending")
                : t("unverified.magicLink")}
            </button>
            <p className="mt-1 text-xs">{t("unverified.magicLinkNote")}</p>
            {magic === "error" && <p>{t("unverified.failed")}</p>}
          </>
        )}
      </div>
    </div>
  );
}
