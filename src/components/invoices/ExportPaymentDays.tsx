import { useTranslations } from "next-intl";
import { useId } from "react";

/** What the user typed; null = untouched, so the invoice's own terms count. */
export type TypedPaymentDays = string | null;

/** The days to export with; undefined = the invoice's own due date. */
export const chosenPaymentDays = (
  typed: TypedPaymentDays,
): number | undefined => (typed ? Number(typed) : undefined);

export function ExportPaymentDays({
  typed,
  onChange,
  invoiceDays,
}: {
  typed: TypedPaymentDays;
  onChange: (typed: string) => void;
  /** The invoice's own terms; left out when several invoices are exported. */
  invoiceDays?: number;
}) {
  const id = useId();
  const t = useTranslations("invoices.exportCommon");

  return (
    <div>
      <label
        htmlFor={id}
        className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1.5"
      >
        {t("paymentDays")}
      </label>
      <input
        id={id}
        type="number"
        value={typed ?? invoiceDays ?? ""}
        onChange={(e) => onChange(e.target.value)}
        min={0}
        // The invoice's own terms may be longer, and they are valid as they are.
        max={Math.max(365, invoiceDays ?? 0)}
        aria-describedby={`${id}-hint`}
        className="w-full px-3 py-1.5 text-sm bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-lg focus:ring-1 focus:ring-brand-500/20 focus:border-brand-500"
      />
      <p
        id={`${id}-hint`}
        className="mt-1 text-xs text-gray-500 dark:text-gray-400"
      >
        {t("paymentDaysHint")}
      </p>
    </div>
  );
}
