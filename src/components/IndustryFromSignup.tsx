"use client";

import { useEffect } from "react";
import { sharedCookieDomain } from "@/lib/consent";
import { INDUSTRY_COOKIE } from "@/lib/org/industry";

/**
 * Signup fra en brancheside (`?branche=haandvaerk`, gemt af
 * AttributionCapture): branchen sættes på serveren i selve signup-forløbet,
 * på den arbejdsplads, der oprettes til den nye konto (createPersonalWorkspace
 * i src/lib/auth.ts). Her ryddes cookien bare, når brugeren er inde i appen,
 * så den ikke ligger og venter. En eksisterende organisation skifter aldrig
 * branche af et kampagnelink; onboardingen kan sætte den med
 * organization.setIndustry({ onlyIfUnset: true }).
 */
export function IndustryFromSignup() {
  useEffect(() => {
    if (!document.cookie.includes(`${INDUSTRY_COOKIE}=`)) return;
    const domain = sharedCookieDomain();
    // biome-ignore lint/suspicious/noDocumentCookie: Cookie Store API mangler i Safari/Firefox
    document.cookie = `${INDUSTRY_COOKIE}=; path=/; max-age=0; SameSite=Lax${
      domain ? `; domain=${domain}` : ""
    }`;
  }, []);

  return null;
}
