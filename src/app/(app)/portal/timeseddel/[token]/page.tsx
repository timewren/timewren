"use client";

import { CheckCircle2, Loader2 } from "lucide-react";
import { useParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useId, useState } from "react";
import { SignaturePad } from "@/components/jobs/SignaturePad";
import { fieldClass, labelClass } from "@/components/jobs/shared";
import { TimesheetView } from "@/components/jobs/TimesheetView";
import { Button } from "@/components/ui";
import { toIntlLocale } from "@/i18n/format-locale";
import { trpc } from "@/providers/trpc-provider";

/**
 * Kundens side for en timeseddel (link fra håndværkeren). Ingen login:
 * linket er et engangstoken, der udløber. Kunden ser timer, materialer og
 * kørsel og godkender med navn og underskrift.
 */
export default function JobTimesheetLinkPage() {
  const t = useTranslations("jobs");
  const locale = useLocale();
  const id = useId();
  const params = useParams();
  const token = String(params.token ?? "");
  const [signerName, setSignerName] = useState("");
  const [signature, setSignature] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const { data, isLoading, error, refetch } =
    trpc.publicPortal.getJobTimesheet.useQuery(
      { token },
      { retry: false, enabled: token.length >= 20 },
    );
  const sign = trpc.publicPortal.signJobTimesheet.useMutation({
    onSuccess: () => void refetch(),
    onError: (e) => setFormError(e.message),
  });

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-brand-600" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <main className="mx-auto max-w-lg px-4 py-16 text-center">
        <h1 className="text-xl font-semibold text-gray-900 dark:text-white">
          {t("portal.invalidTitle")}
        </h1>
        <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
          {t("portal.invalidText")}
        </p>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-2xl px-4 py-8">
      <h1 className="mb-4 text-xl font-semibold text-gray-900 dark:text-white">
        {t("portal.title")}
      </h1>
      <div className="rounded-xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-gray-900">
        <TimesheetView
          snapshot={data.snapshot}
          periodStart={data.periodStart}
          periodEnd={data.periodEnd}
        />

        {data.status === "signed" ? (
          <p className="mt-6 flex items-center gap-2 rounded-lg bg-green-50 p-3 text-sm font-medium text-green-900 dark:bg-green-900/20 dark:text-green-200">
            <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
            {t("timesheet.signedBy", {
              name: data.signerName ?? "",
              date: data.signedAt
                ? new Date(data.signedAt).toLocaleString(toIntlLocale(locale), {
                    dateStyle: "medium",
                    timeStyle: "short",
                    timeZone: "Europe/Copenhagen",
                  })
                : "",
            })}
          </p>
        ) : (
          <form
            className="mt-6 space-y-3 border-t border-gray-100 pt-4 dark:border-gray-800"
            onSubmit={(e) => {
              e.preventDefault();
              setFormError(null);
              if (!signature) {
                setFormError(t("timesheet.signatureMissing"));
                return;
              }
              sign.mutate({ token, signerName, signature });
            }}
          >
            <p className="text-sm text-gray-700 dark:text-gray-300">
              {t("portal.intro")}
            </p>
            <div>
              <label htmlFor={`${id}-name`} className={labelClass}>
                {t("timesheet.signerName")}
              </label>
              <input
                id={`${id}-name`}
                className={fieldClass}
                value={signerName}
                onChange={(e) => setSignerName(e.target.value)}
                autoComplete="name"
                required
                minLength={2}
              />
            </div>
            <SignaturePad
              label={t("timesheet.signaturePad")}
              clearLabel={t("timesheet.clear")}
              onChange={setSignature}
            />
            {formError && (
              <p role="alert" className="text-sm text-red-600">
                {formError}
              </p>
            )}
            <Button type="submit" size="lg" isLoading={sign.isPending}>
              {t("timesheet.approve")}
            </Button>
          </form>
        )}
      </div>
    </main>
  );
}
