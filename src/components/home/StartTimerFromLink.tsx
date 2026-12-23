"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { trpc } from "@/providers/trpc-provider";
import { isGenuinePause, useTimerStore } from "@/stores/timerStore";

/** Mål for "Start timeren i dag" i dag 2-mailen: `/dashboard?start=timer`. */
export const START_TIMER_PARAM = "start";

/**
 * Ét klik fra dag 2-mailen til en kørende timer: Hjem starter timeren på
 * samme kunde og projekt som sidste rigtige, ufakturerede registrering
 * (eksempeldata tæller ikke; uden beskrivelse), ellers uden kunde. Kører allerede en timer, røres den ikke.
 * Parameteren fjernes bagefter, så en genindlæsning ikke starter igen.
 */
export function StartTimerFromLink({
  showProjects,
}: {
  showProjects: boolean;
}) {
  const t = useTranslations("home.startFromLink");
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const requested = params.get(START_TIMER_PARAM) === "timer";
  const { data: recent, isSuccess } = trpc.time.getRecent.useQuery(
    { limit: 1, realOnly: true },
    { enabled: requested },
  );
  const handled = useRef(false);

  useEffect(() => {
    if (!requested || !isSuccess || handled.current) return;
    handled.current = true;
    const state = useTimerStore.getState();
    if (state.isRunning || isGenuinePause(state)) {
      toast.info(t("alreadyRunning"));
    } else {
      const last = recent?.[0];
      state.startTimer({
        clientId: last?.clientId ?? undefined,
        projectId: showProjects ? (last?.projectId ?? undefined) : undefined,
      });
      toast.success(t("started"));
    }
    const next = new URLSearchParams(params.toString());
    next.delete(START_TIMER_PARAM);
    const qs = next.toString();
    router.replace(`${pathname}${qs ? `?${qs}` : ""}`, { scroll: false });
  }, [requested, isSuccess, recent, showProjects, params, pathname, router, t]);

  return null;
}
