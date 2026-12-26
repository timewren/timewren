"use client";

import { AlertTriangle } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { formatTimeHuman } from "@/lib/format";
import type { MissingPriceLine } from "@/lib/trpc/app-code";
import { trpc } from "@/providers/trpc-provider";

/** The panel's id on the invoice page, so a refused action can point to it. */
export const MISSING_PRICES_ANCHOR = "missing-prices";

/** The refusal on every way to issue, send or export (`data.appCode`). */
export function isPriceMissingError(error: unknown): boolean {
  const data = (error as { data?: { appCode?: unknown } | null } | null)?.data;
  return data?.appCode === "INVOICE_PRICE_MISSING";
}

const lineKey = (line: MissingPriceLine) =>
  line.lineId ?? line.timeEntryId ?? line.description;

/** "700,50" or "700.50" as "700.50"; null when it is not a price above 0. */
export function parsePrice(text: string): string | null {
  const value = text.trim().replace(/\s/g, "").replace(",", ".");
  return /^\d+(\.\d{1,2})?$/.test(value) && Number(value) > 0 ? value : null;
}

/**
 * The lines of an invoice without a price. Each one gets a price, or the user
 * confirms that the time is free. An issued invoice cannot change, so there
 * only the last is possible.
 */
export function MissingPricePanel({
  invoiceId,
  lines,
  status,
  id,
}: {
  invoiceId: string;
  lines: MissingPriceLine[];
  status: string | null;
  id?: string;
}) {
  const t = useTranslations("invoices");
  const fieldId = useId();
  const currency = t("detail.currencyShort");
  const isDraft = status === "draft";
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [free, setFree] = useState<Record<string, boolean>>({});
  const utils = trpc.useUtils();
  const save = trpc.invoices.setMissingPrices.useMutation({
    onSuccess: (result) => {
      toast.success(
        t(
          result.lines.length > 0
            ? "priceMissing.savedSome"
            : "priceMissing.saved",
        ),
      );
      return utils.invoices.invalidate();
    },
    onError: (error) => {
      toast.error(error.message || t("priceMissing.failed"));
    },
  });
  if (lines.length === 0) return null;

  const answers: {
    lineId?: string;
    timeEntryId?: string;
    unitPrice?: string;
    confirmZero?: true;
  }[] = [];
  for (const line of lines) {
    const key = lineKey(line);
    const target = {
      lineId: line.lineId ?? undefined,
      timeEntryId: line.timeEntryId ?? undefined,
    };
    const unitPrice = isDraft ? parsePrice(prices[key] ?? "") : null;
    if (free[key]) answers.push({ ...target, confirmZero: true });
    else if (unitPrice) answers.push({ ...target, unitPrice });
  }
  // A half-typed price is never skipped in silence.
  const hasInvalid = lines.some((line) => {
    const key = lineKey(line);
    const text = prices[key]?.trim();
    return !free[key] && !!text && parsePrice(text) === null;
  });

  return (
    <section
      id={id}
      aria-labelledby={`${fieldId}-title`}
      className="scroll-mt-24 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-gray-900 sm:p-6 dark:border-amber-800 dark:bg-amber-950/30 dark:text-gray-100"
    >
      <h2
        id={`${fieldId}-title`}
        className="flex items-center gap-2 font-semibold"
      >
        <AlertTriangle
          className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300"
          aria-hidden="true"
        />
        {t("priceMissing.title")}
      </h2>
      <p className="mt-2 max-w-prose text-gray-700 dark:text-gray-300">
        {t(isDraft ? "priceMissing.draft" : "priceMissing.issued")}
      </p>
      <ul className="mt-4 divide-y divide-amber-200 dark:divide-amber-900">
        {lines.map((line, index) => {
          const key = lineKey(line);
          const inputId = `${fieldId}-${index}`;
          const text = prices[key] ?? "";
          const invalid =
            !free[key] && text.trim() !== "" && parsePrice(text) === null;
          return (
            <li key={key} className="py-3 first:pt-0">
              <fieldset disabled={save.isPending} className="min-w-0">
                <legend className="w-full break-words font-medium">
                  {line.description}
                </legend>
                <div className="mt-2 flex flex-wrap items-end gap-x-6 gap-y-2">
                  <span className="min-h-11 content-center tabular-nums text-gray-700 dark:text-gray-300">
                    {formatTimeHuman(line.quantity)}
                  </span>
                  {isDraft && (
                    <div>
                      <label htmlFor={inputId} className="block font-medium">
                        {t("priceMissing.price", { currency })}
                      </label>
                      <input
                        id={inputId}
                        type="text"
                        inputMode="decimal"
                        autoComplete="off"
                        value={text}
                        disabled={free[key]}
                        aria-invalid={invalid}
                        onChange={(event) =>
                          setPrices({ ...prices, [key]: event.target.value })
                        }
                        className="mt-1 min-h-11 w-36 rounded-lg border border-tt-kant bg-white px-3 text-right tabular-nums disabled:opacity-60 aria-invalid:border-danger-600 dark:bg-gray-900"
                      />
                    </div>
                  )}
                  <label className="flex min-h-11 cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={free[key] ?? false}
                      onChange={(event) =>
                        setFree({ ...free, [key]: event.target.checked })
                      }
                      className="h-5 w-5 accent-tt-gran"
                    />
                    {t("priceMissing.free", { currency })}
                  </label>
                </div>
              </fieldset>
            </li>
          );
        })}
      </ul>
      <Button
        type="button"
        className="mt-3"
        disabled={answers.length === 0 || hasInvalid}
        isLoading={save.isPending}
        onClick={() => save.mutate({ id: invoiceId, lines: answers })}
      >
        {t("priceMissing.save")}
      </Button>
    </section>
  );
}
