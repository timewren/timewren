"use client";

import Script from "next/script";
import { useTranslations } from "next-intl";
import { createContext, useContext, useEffect, useRef, useState } from "react";

export const TurnstileSiteKey = createContext<string | null>(null);

type Turnstile = {
  render(
    element: HTMLElement,
    options: {
      sitekey: string;
      size: "flexible";
      callback(token: string): void;
      "expired-callback"(): void;
      "error-callback"(): void;
    },
  ): string;
  remove(id: string): void;
};

function Widget({
  siteKey,
  onToken,
}: {
  siteKey: string;
  onToken: (token: string) => void;
}) {
  const t = useTranslations("auth.errors");
  const element = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!ready || !element.current) return;
    const turnstile = (window as typeof window & { turnstile: Turnstile })
      .turnstile;
    const id = turnstile.render(element.current, {
      sitekey: siteKey,
      size: "flexible",
      callback(token) {
        setFailed(false);
        onToken(token);
      },
      "expired-callback": () => onToken(""),
      "error-callback": () => {
        setFailed(true);
        onToken("");
      },
    });
    return () => {
      turnstile.remove(id);
      onToken("");
    };
  }, [ready, siteKey, onToken]);
  return (
    <>
      <Script
        src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
        onReady={() => setReady(true)}
        onError={() => setFailed(true)}
      />
      <div ref={element} />
      {failed && (
        <p role="alert" className="text-sm text-red-600">
          {t("challenge")}
        </p>
      )}
    </>
  );
}

export function useSignupChallenge() {
  const siteKey = useContext(TurnstileSiteKey);
  const [token, setToken] = useState("");
  const [attempt, setAttempt] = useState(0);
  return {
    widget: siteKey ? (
      <Widget key={attempt} siteKey={siteKey} onToken={setToken} />
    ) : null,
    pending: Boolean(siteKey && !token),
    fetchOptions: token
      ? { headers: { "x-captcha-response": token } }
      : undefined,
    reset() {
      if (siteKey) {
        setToken("");
        setAttempt((n) => n + 1);
      }
    },
  };
}
