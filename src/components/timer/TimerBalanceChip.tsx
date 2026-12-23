"use client";

import { Gauge, Ticket } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { useModules } from "@/hooks/useModules";
import { formatTime } from "@/lib/format";
import { resolveTimerPrepaidSelection } from "@/lib/prepaid/auto-select";
import { canTakePrepaidHours } from "@/lib/prepaid/can-take-hours";
import { type BalanceLevel, liveBalance } from "@/lib/timer/balance";
import { trpc } from "@/providers/trpc-provider";

interface TimerBalanceChipProps {
  clientId: string | null;
  projectId: string | null;
  /** Timerens samlede tid i sekunder (inkl. pauset tid) */
  elapsedSeconds: number;
  isRunning: boolean;
}

/** Hvor ofte saldoen hentes igen, mens timeren kører */
export const BALANCE_REFRESH_MS = 60_000;

const TONE: Record<BalanceLevel, string> = {
  ok: "border-gray-300 text-gray-700 dark:border-gray-700 dark:text-gray-300",
  low: "border-amber-400 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-300",
  over: "border-red-400 bg-red-50 text-red-800 dark:border-red-700 dark:bg-red-950/40 dark:text-red-300",
};

/**
 * Klippekort (ellers projektets månedsbudget) i realtid på timeren, med en
 * advarsel før det er brugt og igen, når det er overskredet
 * (lib/timer/balance.ts). Saldoen trækkes stadig først ved gem.
 */
export function TimerBalanceChip({
  clientId,
  projectId,
  elapsedSeconds,
  isRunning,
}: TimerBalanceChipProps) {
  const t = useTranslations("time.timerBalance");
  const { isEnabled, isPlaceholder } = useModules();
  const active = elapsedSeconds > 0 || isRunning;

  // Saldoen hentes igen hvert minut, mens timeren kører: registrerer en
  // kollega tid på samme kort eller projekt, skal visningen og advarslen
  // følge med (staleTime alene henter ikke noget nyt).
  const refetchInterval = isRunning ? BALANCE_REFRESH_MS : false;
  const { data: packages } = trpc.prepaid.listForTime.useQuery(
    { clientId: clientId ?? "" },
    {
      enabled:
        active && !isPlaceholder && isEnabled("klippekort") && !!clientId,
      staleTime: 60_000,
      refetchInterval,
    },
  );
  // Timerens klippekort-valg (#422) fra cachen, som useTimerSync holder frisk
  const { data: serverTimer } = trpc.timerSync.getState.useQuery(undefined, {
    enabled: false,
  });
  const pkg = resolveTimerPrepaidSelection(
    serverTimer?.prepaidChoice ?? null,
    clientId,
    packages?.filter((p) => canTakePrepaidHours(p)),
  );

  const { data: budget } = trpc.projects.monthlyBudget.useQuery(
    { projectId: projectId ?? "", months: 1 },
    {
      enabled:
        active &&
        !pkg &&
        !isPlaceholder &&
        isEnabled("projects") &&
        !!projectId,
      staleTime: 60_000,
      refetchInterval,
    },
  );

  const source = pkg
    ? {
        kind: "prepaid" as const,
        key: `prepaid:${pkg.id}`,
        name: pkg.name,
        remaining: Number.parseFloat(String(pkg.remainingHours ?? "0")),
        total: Number.parseFloat(String(pkg.totalHours ?? "0")),
      }
    : budget?.budgetHours
      ? {
          kind: "budget" as const,
          key: `budget:${projectId}`,
          name: "",
          remaining: budget.budgetHours - (budget.months[0]?.hours ?? 0),
          total: budget.budgetHours,
        }
      : null;
  const balance = source
    ? liveBalance(source.remaining, source.total, elapsedSeconds)
    : null;

  // Advarsel én gang pr. timersession, kort/budget og niveau. En ny session
  // (eller en nulstillet timer) advarer igen, også uden at baren genindlæses.
  const warnedRef = useRef(new Set<string>());
  const level = balance?.level;
  const sourceKey = source?.key;
  const sourceKind = source?.kind;
  const sourceName = source?.name ?? "";
  const sessionId = serverTimer?.sessionId ?? null;
  const sessionKey = sessionId ?? "local";
  useEffect(() => {
    if (!active) warnedRef.current.clear();
  }, [active]);
  // Serverens første bekræftelse (null → s1) er samme kørsel: flyt de
  // lokale advarsler over på sessionen, så den samme saldo ikke advarer to
  // gange. Skal stå før advarslen (effekter kører i rækkefølge).
  const prevSessionRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevSessionRef.current;
    prevSessionRef.current = sessionId;
    if (prev !== null || sessionId === null) return;
    for (const k of [...warnedRef.current]) {
      if (!k.startsWith("local:")) continue;
      warnedRef.current.delete(k);
      warnedRef.current.add(`${sessionId}:${k.slice("local:".length)}`);
    }
  }, [sessionId]);
  useEffect(() => {
    if (!isRunning || !level || level === "ok" || !sourceKey) return;
    const key = `${sessionKey}:${sourceKey}:${level}`;
    if (warnedRef.current.has(key)) return;
    warnedRef.current.add(key);
    const message =
      sourceKind === "prepaid"
        ? level === "low"
          ? t("prepaidLowToast", { name: sourceName })
          : t("prepaidOverToast", { name: sourceName })
        : level === "low"
          ? t("budgetLowToast")
          : t("budgetOverToast");
    toast.warning(message, { duration: 10_000 });
  }, [isRunning, level, sessionKey, sourceKey, sourceKind, sourceName, t]);

  if (!source || !balance) return null;

  const time = formatTime(Math.abs(balance.remainingHours).toString());
  const label =
    source.kind === "prepaid"
      ? balance.level === "over"
        ? t("prepaidOver", { time })
        : t("prepaidLeft", { time })
      : balance.level === "over"
        ? t("budgetOver", { time })
        : t("budgetLeft", { time });
  const Icon = source.kind === "prepaid" ? Ticket : Gauge;

  // Først fra xl: under det er der ikke plads ved siden af beskrivelsen.
  // Advarslerne ovenfor kommer på alle bredder. `peer timer-balance` lader
  // TimeTrackingBar give beskrivelsen plads, når saldoen vises.
  return (
    <span
      className={`peer timer-balance hidden xl:inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2 py-1.5 text-xs font-medium tabular-nums min-h-[44px] ${TONE[balance.level]}`}
      title={`${label} (${source.kind === "prepaid" ? source.name : t("budgetTitle")})`}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {/* Kort under 2xl, så beskrivelsesfeltet beholder sin plads */}
      <span className="sr-only 2xl:not-sr-only">{label}</span>
      <span className="2xl:hidden" aria-hidden="true">
        {balance.level === "over" ? `−${time}` : time}
      </span>
    </span>
  );
}
