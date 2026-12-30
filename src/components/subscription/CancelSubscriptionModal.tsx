"use client";

import { Info } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import {
  CANCELLATION_FEEDBACK_MAX,
  type CancellationReason,
  OFFERED_CANCELLATION_REASONS,
} from "@/lib/billing/cancellation";
import type { CancelInput } from "@/lib/billing/cancellation-flow";
import { trpc } from "@/providers/trpc-provider";
import { CancellationEndDates } from "./CancellationEndDates";
import { PauseOffer } from "./PauseOffer";

interface CancelSubscriptionModalProps {
  organizationId: string | null;
  isOpen: boolean;
  onClose: () => void;
  /** Pause tilbydes kun et aktivt, betalt abonnement. */
  pauseAvailable: boolean;
  /** Den seneste faktura er ikke betalt, som siden så det. */
  invoiceUnpaid: boolean;
  isPending: boolean;
  formatDate: (date: Date) => string;
  onConfirm: (input: NonNullable<CancelInput>) => void;
}

/**
 * Opsigelse i to trin (#1292): først årsag (valg plus valgfri fritekst), så
 * hvad der sker bagefter (kontoen fortsætter på Gratis) og tilbud om pause,
 * før den endelige bekræftelse.
 */
export function CancelSubscriptionModal(props: CancelSubscriptionModalProps) {
  return props.isOpen ? <CancellationForm {...props} /> : null;
}

function CancellationForm({
  organizationId,
  onClose,
  pauseAvailable,
  invoiceUnpaid,
  isPending,
  formatDate,
  onConfirm,
}: CancelSubscriptionModalProps) {
  const t = useTranslations("settingsSubscription.cancel");
  const id = useId();
  // Hentes, mens kunden vælger årsag, så datoerne er klar før bekræftelsen.
  const preview = trpc.subscription.cancellationPreview.useQuery(undefined, {
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  // Opslaget er nyere end siden, men kan fejle.
  const unpaid = preview.data?.unpaid ?? invoiceUnpaid;
  const [step, setStep] = useState<"reason" | "offer">("reason");
  const [reason, setReason] = useState<CancellationReason | null>(null);
  const [feedback, setFeedback] = useState("");

  // Behold organisationen fra åbningen, selv hvis en anden fane skifter den.
  const [openedOrganizationId] = useState(organizationId);

  const secondary =
    "w-full sm:w-auto px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors";

  return (
    <Modal isOpen onClose={onClose} title={t("title")} size="md">
      {step === "reason" ? (
        <div className="space-y-4">
          <fieldset>
            <legend className="text-sm font-medium text-gray-900 dark:text-white">
              {t("reasonTitle")}
            </legend>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
              {t("reasonLead")}
            </p>
            <div className="mt-3 space-y-2">
              {OFFERED_CANCELLATION_REASONS.map((r) => (
                <label
                  key={r}
                  className="flex cursor-pointer items-center gap-3 rounded-lg border border-gray-200 dark:border-gray-700 px-3 py-2 text-sm text-gray-800 dark:text-gray-200 has-[:checked]:border-tt-gran has-[:checked]:bg-gray-50 dark:has-[:checked]:bg-gray-800"
                >
                  <input
                    type="radio"
                    name={`${id}-reason`}
                    value={r}
                    checked={reason === r}
                    onChange={() => setReason(r)}
                    className="h-4 w-4 accent-tt-gran"
                  />
                  {t(`reasons.${r}`)}
                </label>
              ))}
            </div>
          </fieldset>
          <div>
            <label
              htmlFor={`${id}-feedback`}
              className="text-sm font-medium text-gray-900 dark:text-white"
            >
              {t("feedbackLabel")}
            </label>
            <textarea
              id={`${id}-feedback`}
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
              maxLength={CANCELLATION_FEEDBACK_MAX}
              rows={3}
              placeholder={t("feedbackPlaceholder")}
              className="mt-1 w-full rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-2 text-sm text-gray-900 dark:text-white"
            />
          </div>
          <div className="flex flex-col-reverse sm:flex-row items-center justify-end gap-3 pt-4 border-t border-gray-200 dark:border-gray-700">
            <button type="button" onClick={onClose} className={secondary}>
              {t("keep")}
            </button>
            <button
              type="button"
              onClick={() => setStep("offer")}
              disabled={!reason}
              className="w-full sm:w-auto px-4 py-2.5 text-sm font-medium text-white bg-gray-900 dark:bg-white dark:text-gray-900 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {t("next")}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm font-medium text-gray-900 dark:text-white">
            {t("offerTitle")}
          </p>
          <div className="flex items-start gap-3 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/50 p-4">
            <Info
              className="h-5 w-5 shrink-0 text-gray-500 dark:text-gray-400 mt-0.5"
              aria-hidden
            />
            <div className="text-sm">
              <p className="font-medium text-gray-900 dark:text-white">
                {t("freeTitle")}
              </p>
              <div className="mt-1 space-y-2 text-gray-600 dark:text-gray-400">
                {unpaid ? (
                  <>
                    <p>{t("unpaidBody")}</p>
                    <p>{t("unpaidKeep")}</p>
                    <p>{t("unpaidInvoice")}</p>
                  </>
                ) : (
                  <p>
                    {preview.data?.planEndsAt
                      ? t("freeBody", {
                          date: formatDate(preview.data.planEndsAt),
                        })
                      : t("freeBodyNoDate")}
                  </p>
                )}
              </div>
            </div>
          </div>
          <CancellationEndDates
            unpaid={unpaid}
            preview={preview.data}
            isPending={preview.isPending}
            isError={preview.isError}
            formatDate={formatDate}
          />
          {pauseAvailable && (
            <PauseOffer
              organizationId={openedOrganizationId}
              onRequested={onClose}
            />
          )}
          <div className="flex flex-col-reverse sm:flex-row items-center justify-between gap-3 pt-4 border-t border-gray-200 dark:border-gray-700">
            <button
              type="button"
              onClick={() => setStep("reason")}
              className={secondary}
            >
              {t("back")}
            </button>
            <div className="flex w-full sm:w-auto flex-col-reverse sm:flex-row gap-3">
              <button type="button" onClick={onClose} className={secondary}>
                {t("keep")}
              </button>
              <button
                type="button"
                onClick={() =>
                  reason &&
                  onConfirm({
                    organizationId: openedOrganizationId,
                    reason,
                    feedback: feedback.trim() || undefined,
                  })
                }
                disabled={isPending || !reason || preview.isPending}
                className="w-full sm:w-auto px-4 py-2.5 text-sm font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isPending ? t("canceling") : t("confirm")}
              </button>
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
