"use client";

import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

/**
 * Navnet på den side, brugeren står på, til fanens titel: sidens overskrift,
 * så en kunde, et projekt eller en faktura får sit eget navn. Hjem hilser på
 * brugeren i overskriften, så dér bruges menunavnet. Mens siden henter, er det
 * menunavnet for området.
 */
export function usePageName(): string | null {
  const pathname = usePathname();
  const t = useTranslations("shell");
  const [heading, setHeading] = useState<{
    pathname: string;
    text: string;
  } | null>(null);

  useEffect(() => {
    const main = document.getElementById("main-content");
    if (!main) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const text = main.querySelector("h1")?.textContent?.trim();
      if (!text) return;
      setHeading((prev) =>
        prev?.pathname === pathname && prev.text === text
          ? prev
          : { pathname, text },
      );
    };
    read();
    const observer = new MutationObserver(() => {
      frame ||= requestAnimationFrame(read);
    });
    observer.observe(main, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [pathname]);

  const isHome = pathname === "/dashboard";
  if (!isHome && heading?.pathname === pathname) return heading.text;
  const section = isHome ? "dashboard" : (pathname?.split("/")[2] ?? "");
  return /^[a-z-]+$/.test(section) && t.has(`routes.${section}`)
    ? t(`routes.${section}`)
    : null;
}

/** "01:24:08 Fakturaer | TimeTrack": uret først, mens timeren kører. */
export function documentTitle({
  clock,
  page,
  brand,
  fallback,
}: {
  clock?: string | null;
  page: string | null;
  brand: string;
  /** Titlen, når siden hverken har overskrift eller menunavn. */
  fallback: string;
}): string {
  const name = page ? `${page} | ${brand}` : clock ? brand : fallback;
  return clock ? `${clock} ${name}` : name;
}
