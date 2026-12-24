"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef } from "react";
import { LANDING_PARAM, STATISTICS_PARAM } from "@/lib/marketing/signup-refs";
import { trackSignup } from "@/lib/umami-events";

/**
 * Fyrer signup-konverteringen for OAuth-signups. Email-flowet tracker på
 * /register, men OAuth redirecter direkte til dashboardet — nye
 * OAuth-brugere lander derfor med ?signup=oauth (newUserCallbackURL i
 * SocialAuthButtons) og trackes her. Nye SMS-brugere lander med ?signup=sms:
 * de er talt i Umami på /register, men siden forlades, før Googles tag
 * nødvendigvis er hentet, så Ads-konverteringen fyres her. Ligger kun i app-layoutet, så den også
 * dækker `redirect`-mål uden for dashboardet (invitation, /auth/device).
 * Parametret fjernes fra URL'en efter første fyring, så en reload ikke
 * dobbelt-tæller.
 */
function OAuthSignupTrackerInner() {
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const fired = useRef(false);

  useEffect(() => {
    if (fired.current) return;
    const method = searchParams.get("signup");
    if (method !== "oauth" && method !== "sms") return;
    fired.current = true;

    if (method === "oauth") trackSignup("signup_completed", "oauth");
    import("@/components/GoogleAds").then(({ trackGoogleConversion }) => {
      trackGoogleConversion("signup");
    });

    const params = new URLSearchParams(searchParams.toString());
    params.delete("signup");
    params.delete("kilde");
    params.delete("ref");
    params.delete(STATISTICS_PARAM);
    params.delete(LANDING_PARAM);
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, {
      scroll: false,
    });
  }, [searchParams, pathname, router]);

  return null;
}

export function OAuthSignupTracker() {
  // useSearchParams kræver en Suspense-boundary på statisk renderede sider.
  return (
    <Suspense fallback={null}>
      <OAuthSignupTrackerInner />
    </Suspense>
  );
}
