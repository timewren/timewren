"use client";

import { Play } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { trpc } from "@/providers/trpc-provider";
import { requestTimerStart } from "@/stores/pausedStartStore";
import { isGenuinePause, useTimerStore } from "@/stores/timerStore";

export function FirstTimer({ allowExample }: { allowExample: boolean }) {
  const t = useTranslations("home.welcome");
  const busy = useTimerStore((s) => s.isRunning || isGenuinePause(s));
  const startTimer = useTimerStore((s) => s.startTimer);
  const utils = trpc.useUtils();
  const create = trpc.onboarding.createExampleProject.useMutation();
  const startExample = async () => {
    try {
      const target = await create.mutateAsync();
      const state = useTimerStore.getState();
      if (target && !state.isRunning && !isGenuinePause(state))
        startTimer({ ...target, example: true });
      else if (!target) toast.error(t("exampleFailed"));
      await utils.invalidate();
    } catch {
      toast.error(t("exampleFailed"));
    }
  };

  const primary =
    "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-tt-gran px-4 py-2 text-sm font-medium text-tt-paa-gran hover:bg-tt-gran-moerk focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2";
  const secondary =
    "min-h-11 px-2 text-sm font-medium underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-brand-500";
  if (busy) return <p className="mt-2 text-sm">{t("timerBusy")}</p>;
  return (
    <>
      {allowExample && (
        <p className="mt-1 text-sm text-gray-700 dark:text-gray-300">
          {t("intro")}
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {allowExample && (
          <button
            type="button"
            className={primary}
            disabled={create.isPending}
            onClick={startExample}
          >
            <Play aria-hidden="true" className="h-4 w-4 shrink-0" />
            {t("startExample")}
          </button>
        )}
        <button
          type="button"
          disabled={create.isPending}
          className={allowExample ? secondary : primary}
          onClick={() => {
            requestTimerStart(
              () => startTimer({}),
              () => toast.success(t("timerStarted")),
            );
          }}
        >
          {t("startFirstTimer")}
        </button>
      </div>
    </>
  );
}
