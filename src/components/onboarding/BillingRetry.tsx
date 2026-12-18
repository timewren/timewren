import { useTranslations } from "next-intl";

export function BillingRetry({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations("onboarding.modal");
  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <p role="alert" className="text-sm text-tt-blaek">
        {t("billingError")}
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="rounded-lg bg-tt-gran px-4 py-3 text-sm font-semibold text-tt-paa-gran"
      >
        {t("retryBilling")}
      </button>
    </div>
  );
}
