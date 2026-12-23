"use client";

import { onlineManager } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Modal } from "@/components/ui/Modal";
import { toIntlLocale } from "@/i18n/format-locale";
import { LONG_TIMER_SECONDS } from "@/lib/timer/long-timer-reminder";
import {
  browserSilenceStorage,
  decideStopEnd,
  elapsedUntil,
  hasSilenceFrom,
  isStopRequestCurrent,
  localSession,
  noteServerTimer,
  readSilences,
  type StopRequest,
  stopRequestOf,
} from "@/lib/timer/stop-at-last-activity";
import { trpc } from "@/providers/trpc-provider";
import { useTimerStore } from "@/stores/timerStore";

/**
 * Valget før et langt web-stop (lib/timer/stop-at-last-activity.ts): har
 * timeren kørt længe uden aktivitet, spørges brugeren, om posten skal slutte
 * ved sidste aktivitet (forvalgt) eller have hele tiden med. Bruges af alle
 * web-stop: timerbaren, genvejen/kommandopaletten/fokus-tilstanden (via
 * timer-stop-shortcut) og timer-widgeten på tidssiden.
 */
export type StopEndChoice =
  /** `request`: sessionen ved klikket — claimet må kun ramme den */
  | {
      kind: "full";
      request: StopRequest;
      /** Brugeren valgte hele tiden i dialogen (ellers blev der ikke spurgt) */
      offered?: true;
    }
  | { kind: "lastActivity"; endAt: number; request: StopRequest }
  | { kind: "cancel" };

type AnswerChoice = "full" | "lastActivity" | "cancel";

/** Loft over opslagene før valget, før cachen/det kendte spor bruges */
const LOOKUP_TIMEOUT_MS = 4000;

interface Pending {
  /** Sessionen brugeren valgte at stoppe */
  request: StopRequest;
  lastActivityMs: number;
  /** Hele sessionens tid til nu (ikke klippet ved 24 t) */
  elapsedSeconds: number;
  /** Tiden, hvis posten slutter ved sidste aktivitet */
  trimmedSeconds: number;
  resolve: (choice: StopEndChoice) => void;
}

function isOffline(): boolean {
  return (
    !onlineManager.isOnline() ||
    (typeof navigator !== "undefined" && navigator.onLine === false)
  );
}

/** Løftet, eller undefined efter LOOKUP_TIMEOUT_MS (et hængende kald) */
async function withTimeout<T>(promise: Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), LOOKUP_TIMEOUT_MS);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function useStopEndChoice() {
  const utils = trpc.useUtils();
  const t = useTranslations("timer");
  const [pending, setPending] = useState<Pending | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  // Et stop er ved at slå op før valget (to tryk på stop)
  const askingRef = useRef(false);

  // Svaret gælder kun den session, dialogen blev åbnet for. Stoppes den et
  // andet sted, og fanen adopterer en ny, mens dialogen står åben, lukkes
  // den uden stop — ellers ville et klik claime den nye session. Et dovent
  // id til samme ældre række er samme session (isStopRequestCurrent).
  const closeIfSessionChanged = useCallback((): boolean => {
    const current = pendingRef.current;
    if (
      !current ||
      isStopRequestCurrent(current.request, useTimerStore.getState())
    ) {
      return false;
    }
    pendingRef.current = null;
    setPending(null);
    toast.error(t("bar.stoppedElsewhere"));
    current.resolve({ kind: "cancel" });
    return true;
  }, [t]);

  useEffect(() => {
    if (!pending) return;
    return useTimerStore.subscribe(() => {
      closeIfSessionChanged();
    });
  }, [pending, closeIfSessionChanged]);

  // Brugerens autoPauseAfterMinutes. undefined = ukendt (intet tilbud). Uden
  // net bruges den indstilling, fanen allerede har (TimerEnhancements): et
  // fetch, mens browseren er offline, sætter TanStack Query på pause, og
  // løftet ville aldrig afgøres. Et hængende kald har samme loft.
  const loadAutoPause = useCallback(async (): Promise<
    number | null | undefined
  > => {
    const cached = () =>
      utils.timerSync.getIdleSettings.getData()?.autoPauseAfterMinutes;
    if (isOffline()) return cached();
    try {
      const result = await withTimeout(
        utils.timerSync.getIdleSettings
          .fetch()
          .then((s) => s.autoPauseAfterMinutes),
      );
      return result === undefined ? cached() : result;
    } catch {
      return cached();
    }
  }, [utils]);

  // Sporet kan mangle (fx genåbnet, før første afstemning er færdig) eller
  // være bagud (heartbeats siden sidste afstemning): serverens friske række
  // noteres i sporet her, før valget træffes.
  const noteFreshServerTimer = useCallback(async (): Promise<void> => {
    const storage = browserSilenceStorage();
    if (!storage || isOffline()) return;
    try {
      await withTimeout(
        utils.timerSync.getState
          .fetch(undefined, { staleTime: 0 })
          .then((server) => {
            if (server) noteServerTimer(storage, server, Date.now());
          }),
      );
    } catch {
      // Uden frisk læsning: som før (det spor fanen har)
    }
  }, [utils]);

  const ask = useCallback(async (): Promise<StopEndChoice> => {
    // Et åbent eller igangværende valg besvares ikke to gange (dobbeltklik)
    if (pendingRef.current || askingRef.current) return { kind: "cancel" };
    const st = useTimerStore.getState();
    // Stoppet gælder netop denne session, også efter valget (claimTimerForStop)
    const request = stopRequestOf(st);
    const full: StopEndChoice = { kind: "full", request };
    const storage = browserSilenceStorage();
    if (!storage || !st.isRunning) return full;
    // Kun et langt stop kan få valget (decideStopEnd)
    if (st.elapsedTime <= LONG_TIMER_SECONDS) return full;
    askingRef.current = true;
    let autoPause: number | null | undefined;
    try {
      [autoPause] = await Promise.all([
        loadAutoPause(),
        noteFreshServerTimer(),
      ]);
    } finally {
      askingRef.current = false;
    }
    // Skiftede sessionen, mens der blev slået op: brugeren stoppede en
    // session, der ikke kører længere — stop intet
    if (!isStopRequestCurrent(request, useTimerStore.getState())) {
      toast.error(t("bar.stoppedElsewhere"));
      return { kind: "cancel" };
    }
    // Uden indstillingen: som før (hele tiden)
    if (autoPause === undefined) return full;
    const now = Date.now();
    const current = useTimerStore.getState();
    // Sporet læses efter opslaget: en afstemning undervejs kan have ryddet
    // det. Det findes også, når serveren har givet rækken et id, fanen endnu
    // ikke kender (readSilences matcher så på starten)
    const decision = decideStopEnd({
      isRunning: current.isRunning,
      elapsedSeconds: current.elapsedTime,
      startMs: current.startTime,
      autoPauseAfterMinutes: autoPause,
      silences: readSilences(storage, localSession(current)),
      nowMs: now,
    });
    if (!decision.ask) return full;
    return new Promise<StopEndChoice>((resolve) => {
      const next: Pending = {
        request,
        lastActivityMs: decision.lastActivityMs,
        elapsedSeconds: elapsedUntil(current, now),
        trimmedSeconds: elapsedUntil(current, decision.lastActivityMs),
        resolve,
      };
      pendingRef.current = next;
      setPending(next);
    });
  }, [loadAutoPause, noteFreshServerTimer, t]);

  const answer = useCallback(
    (choice: AnswerChoice) => {
      if (closeIfSessionChanged()) return;
      const current = pendingRef.current;
      pendingRef.current = null;
      setPending(null);
      if (!current) return;
      if (choice === "cancel") {
        current.resolve({ kind: "cancel" });
        return;
      }
      if (choice === "full") {
        current.resolve({
          kind: "full",
          request: current.request,
          offered: true,
        });
        return;
      }
      // Er der sket noget på timeren, mens dialogen stod åben (afstemningen
      // ryddede sporet), er tidspunktet ikke længere sidste aktivitet.
      if (
        !hasSilenceFrom(
          browserSilenceStorage(),
          localSession(useTimerStore.getState()),
          current.lastActivityMs,
        )
      ) {
        toast.error(t("stopAtActivity.changed"));
        current.resolve({ kind: "cancel" });
        return;
      }
      current.resolve({
        kind: "lastActivity",
        endAt: current.lastActivityMs,
        request: current.request,
      });
    },
    [closeIfSessionChanged, t],
  );

  const dialog = (
    <StopAtLastActivityDialog pending={pending} onAnswer={answer} />
  );

  return { ask, dialog };
}

function StopAtLastActivityDialog({
  pending,
  onAnswer,
}: {
  pending: Pending | null;
  onAnswer: (choice: AnswerChoice) => void;
}) {
  const t = useTranslations("timer");
  const locale = toIntlLocale(useLocale());
  if (!pending) return null;

  const activity = new Date(pending.lastActivityMs);
  const time = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
  }).format(activity);
  const date = new Intl.DateTimeFormat(locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(activity);
  const hoursFormat = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 2,
  });
  return (
    <Modal
      isOpen
      onClose={() => onAnswer("cancel")}
      title={t("stopAtActivity.title", {
        hours: Math.floor(pending.elapsedSeconds / 3600),
      })}
      description={t("stopAtActivity.description", { date, time })}
      size="sm"
      showCloseButton={false}
    >
      <div className="mt-4 flex flex-col gap-2">
        {/* Først i DOM'en: får fokus og er forvalgt */}
        <button
          type="button"
          onClick={() => onAnswer("lastActivity")}
          className="w-full rounded-lg bg-tt-gran px-4 py-2 text-left text-sm font-medium text-tt-paa-gran transition-colors hover:bg-tt-gran-moerk"
        >
          <span className="block">
            {t("stopAtActivity.saveToActivity", { time })}
          </span>
          <span className="block text-xs font-normal opacity-80">
            {t("stopAtActivity.hoursToActivity", {
              hours: hoursFormat.format(pending.trimmedSeconds / 3600),
            })}
          </span>
        </button>
        <button
          type="button"
          onClick={() => onAnswer("full")}
          className="w-full rounded-lg border border-gray-200 bg-white px-4 py-2 text-left text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-300 dark:hover:bg-gray-800"
        >
          <span className="block">{t("stopAtActivity.saveAll")}</span>
          <span className="block text-xs font-normal text-gray-500 dark:text-gray-400">
            {t("stopAtActivity.hoursAll", {
              hours: hoursFormat.format(pending.elapsedSeconds / 3600),
            })}
          </span>
        </button>
        <button
          type="button"
          onClick={() => onAnswer("cancel")}
          className="self-end px-4 py-2 text-sm font-medium text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-100"
        >
          {t("stopAtActivity.cancel")}
        </button>
      </div>
    </Modal>
  );
}
