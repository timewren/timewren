"use client";

import { type AnchorHTMLAttributes, useEffect, useState } from "react";

/**
 * Klik-id og UTM'er der må følge med et internt link og videre til signup.
 * Alt andet (plan, ref, vilkårlige parametre) bliver hvor det er, så et
 * link aldrig kan bruge den aktuelle URL til at overstyre sit eget mål.
 */
const FORWARDED_PARAMS = [
  "gclid",
  "gbraid",
  "wbraid",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
] as const;

/**
 * Lægger de betalte klik-parametre, den aktuelle URL bærer, oven i `href`.
 * Parametre der allerede står i `href`, vindes: signup-linket bestemmer selv
 * plan og ref. Returnerer `href` uændret når der ikke er noget at føre med,
 * så SSR- og klientmarkup er ens.
 */
export function withCampaignParams(href: string, search: string): string {
  if (!search) return href;
  const from = new URLSearchParams(search);
  const url = new URL(href, location.origin);
  let added = false;
  for (const key of FORWARDED_PARAMS) {
    const value = from.get(key);
    if (value && !url.searchParams.has(key)) {
      url.searchParams.set(key, value);
      added = true;
    }
  }
  return added ? url.href : href;
}

/**
 * Link der bevarer Google Ads-attributionen (gclid/gbraid/wbraid og UTM'er)
 * hele vejen fra landingssiden over fx /pricing til signup på app-hosten.
 *
 * AttributionCapture gemmer samme parametre i en cookie, men cookien alene
 * rækker ikke: gtag på app-hosten læser klik-id'et fra URL'en, og uden det
 * kan konverteringen ikke tilskrives kampagnen i Google Ads. href renderes
 * uden parametre på serveren og dekoreres i en effekt, så der ikke opstår
 * hydrationsforskel.
 */
export function CampaignLink({
  href,
  children,
  ...rest
}: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  const [resolved, setResolved] = useState(href);

  useEffect(() => {
    setResolved(withCampaignParams(href, window.location.search));
  }, [href]);

  return (
    <a href={resolved} {...rest}>
      {children}
    </a>
  );
}
