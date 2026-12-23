"use client";

import { useTranslations } from "next-intl";
import { useEffect } from "react";
import { useBrand } from "@/components/BrandContext";
import { documentTitle, usePageName } from "@/hooks/usePageName";

/** Sætter fanens titel til sidens navn. `clock` er uret, mens timeren kører. */
export function PageTitle({ clock = null }: { clock?: string | null }) {
  const t = useTranslations("timer");
  const brand = useBrand();
  const title = documentTitle({
    clock,
    page: usePageName(),
    brand: brand.name,
    fallback: t("bar.documentTitle", { brand: brand.name }),
  });
  useEffect(() => {
    const apply = () => {
      if (document.title !== title) document.title = title;
    };
    apply();
    // Next sætter sidens metadata-titel efter hydrering og ved navigation
    const observer = new MutationObserver(apply);
    observer.observe(document.head, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => observer.disconnect();
  }, [title]);
  return null;
}
