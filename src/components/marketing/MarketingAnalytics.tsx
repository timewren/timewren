"use client";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import {
  rememberCampaign,
  trackDocsSearch,
  trackInstallCopy,
  trackLink,
  trackVisit,
} from "@/lib/umami-events";
import { marketingSite } from "@/lib/umami-site";
import { StatisticsPreference } from "./StatisticsPreference";
import { UmamiToolAnalytics } from "./UmamiToolAnalytics";

export function MarketingAnalytics({
  children,
  timewren = false,
  docsSearchPath,
}: {
  children?: ReactNode;
  timewren?: boolean;
  /** TimeWren docs: the search endpoint, to count searches (never the text). */
  docsSearchPath?: string;
}) {
  const [websiteId, setWebsiteId] = useState<string>();
  useEffect(() => setWebsiteId(marketingSite(location.hostname)), []);
  const pathname = usePathname();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!ready || !pathname) return;
    trackVisit();
    if (timewren) rememberCampaign();
    document.addEventListener("click", trackLink, true);
    if (timewren) document.addEventListener("click", trackInstallCopy, true);
    return () => {
      document.removeEventListener("click", trackLink, true);
      document.removeEventListener("click", trackInstallCopy, true);
    };
  }, [ready, pathname, timewren]);
  useEffect(() => {
    if (!ready || !timewren || !docsSearchPath) return;
    return trackDocsSearch(docsSearchPath);
  }, [ready, timewren, docsSearchPath]);
  return (
    <UmamiToolAnalytics
      websiteId={websiteId ?? ""}
      scriptUrl={process.env.NEXT_PUBLIC_UMAMI_SCRIPT_URL}
      collectUrl={process.env.NEXT_PUBLIC_UMAMI_COLLECT_URL}
      onReady={setReady}
    >
      {children}
      {websiteId && process.env.NEXT_PUBLIC_UMAMI_SCRIPT_URL && (
        <StatisticsPreference />
      )}
    </UmamiToolAnalytics>
  );
}
