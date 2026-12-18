"use client";

import { authClient } from "@/lib/auth-client";
import { clearPrivateCaches } from "@/lib/pwa/private-caches";

/**
 * Skift aktiv organisation og genindlæs. Persisterede Zustand-stores kan
 * pege på den forrige organisations projekter og kunder, så de ryddes.
 * `nextHref` udeladt = genindlæs siden uden mailens org-binding. Et afvist skift kaster,
 * før noget ryddes eller genindlæses.
 */
export async function switchActiveOrganization(
  organizationId: string,
  nextHref?: string,
): Promise<void> {
  // better-fetch kaster ikke ved fejlsvar; fejlen kommer som { error }.
  const { error } = await authClient.organization.setActive({
    organizationId,
  });
  if (error) {
    throw new Error(error.message || "Could not switch organization");
  }
  localStorage.removeItem("timer-storage");
  localStorage.removeItem("task-preferences");
  await clearPrivateCaches();
  if (nextHref) window.location.replace(nextHref);
  else {
    const url = new URL(window.location.href);
    if (url.searchParams.has("org")) {
      url.searchParams.delete("org");
      window.location.replace(url.href);
    } else window.location.reload();
  }
}
