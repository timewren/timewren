"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { isModuleDisabledError } from "@/lib/modules/forbidden-error";
import { ModuleDisabledState } from "./EmptyState";
import { ErrorState } from "./ErrorState";
import { useUiScope } from "./use-ui-text";

interface LoadFailedQuery {
  error: { message: string; data?: { code?: string } | null } | null;
  isPaused?: boolean;
}

/**
 * Sandt, når data mangler, fordi hentningen ikke lykkedes, og ikke fordi det
 * ikke findes. Kun serverens NOT_FOUND (eller et vellykket tomt svar) må vises
 * som "findes ikke". En sat-på-pause forespørgsel (offline) er heller ikke det.
 */
export function isLoadFailure({ error, isPaused }: LoadFailedQuery): boolean {
  if (isPaused) return true;
  return !!error && error.data?.code !== "NOT_FOUND";
}

export function LoadFailed({
  error,
  onRetry,
  isRetrying,
  backHref,
  backLabel,
}: {
  error: LoadFailedQuery["error"];
  onRetry: () => void;
  isRetrying?: boolean;
  backHref: string;
  backLabel: string;
}) {
  const t = useUiScope("loadFailed");
  if (isModuleDisabledError(error)) return <ModuleDisabledState />;
  return (
    <div className="mx-auto max-w-lg py-12 text-center">
      <ErrorState
        title={t("title")}
        // Uden svar (offline) er der ingen fejltekst: så siges netværket
        error={error as Error | null}
        errorType={error ? undefined : "network"}
        onRetry={onRetry}
        isRetrying={isRetrying}
        showDetails={false}
      />
      <p className="mt-3 text-sm text-gray-600 dark:text-gray-400">
        {t("notDeleted")}
      </p>
      <Link
        href={backHref}
        className="mt-4 inline-flex items-center gap-2 text-brand-600 dark:text-brand-400"
      >
        <ArrowLeft className="h-4 w-4" />
        {backLabel}
      </Link>
    </div>
  );
}
