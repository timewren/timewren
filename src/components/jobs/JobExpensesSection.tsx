"use client";

import { Archive, Camera, Package, Paperclip } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import {
  expenseUnitPrice,
  parseDecimalInput,
  unitCostExVat,
} from "@/lib/jobs/calc";
import { trpc } from "@/providers/trpc-provider";
import {
  fieldClass,
  formatDate,
  formatMoney,
  formatNumber,
  JobCard,
  labelClass,
  todayStr,
} from "./shared";
import { uploadProjectFile } from "./uploadProjectFile";

const UNITS = ["stk", "m", "m2", "m3", "l", "kg", "pk", "t"] as const;

/**
 * Materialer og udlæg på sagen. Indtastningen er én linje på telefonen
 * (beskrivelse, antal, kostpris) med avance, moms og kvittering under
 * "Mere". Salgsprisen vises mens man skriver.
 */
export function JobExpensesSection({
  projectId,
  canWrite,
}: {
  projectId: string;
  canWrite: boolean;
}) {
  const t = useTranslations("jobs");
  const locale = useLocale();
  const formId = useId();
  const utils = trpc.useUtils();
  const { data: expenses } = trpc.jobs.expenses.list.useQuery({ projectId });

  const [description, setDescription] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [unit, setUnit] = useState<string>("stk");
  const [unitCost, setUnitCost] = useState("");
  const [markup, setMarkup] = useState("");
  const [costInclVat, setCostInclVat] = useState(false);
  const [billable, setBillable] = useState(true);
  const [date, setDate] = useState(todayStr());
  const [showMore, setShowMore] = useState(false);
  const [vatRate, setVatRate] = useState<"25" | "0">("25");
  const [unitPrice, setUnitPrice] = useState("");
  const [receipt, setReceipt] = useState<File | null>(null);
  // Kvittering, der ikke blev uploadet: materialet er gemt, filen bevares,
  // så den kan sendes igen til samme række.
  const [failedReceipt, setFailedReceipt] = useState<{
    file: File;
    expenseId: string;
  } | null>(null);
  const [retrying, setRetrying] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const refresh = () => {
    void utils.jobs.expenses.list.invalidate({ projectId });
    void utils.jobs.summary.invalidate({ projectId });
  };

  const create = trpc.jobs.expenses.create.useMutation({
    onError: (e) => toast.error(e.message),
  });
  const archive = trpc.jobs.expenses.archive.useMutation({
    onSuccess: () => {
      toast.success(t("expenses.archived"));
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });

  // Samme tal-fortolkning og momsberegning som serveren (jobs.ts), så
  // forhåndsvisningen er det beløb, der gemmes.
  const num = (v: string) => (v.trim() === "" ? null : parseDecimalInput(v));
  const invalid = [quantity, unitCost, markup, unitPrice].some(
    (v) => v.trim() !== "" && parseDecimalInput(v) === null,
  );
  const previewPrice = expenseUnitPrice({
    unitCost: unitCostExVat(num(unitCost) ?? 0, costInclVat, Number(vatRate)),
    markupPercent: num(markup),
    unitPrice: num(unitPrice),
  });

  const uploadReceipt = async (file: File, expenseId: string) => {
    try {
      await uploadProjectFile({ file, projectId, kind: "receipt", expenseId });
      setFailedReceipt(null);
      return true;
    } catch {
      setFailedReceipt({ file, expenseId });
      toast.error(t("expenses.receiptFailed"));
      return false;
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!description.trim() || invalid) return;
    try {
      const row = await create.mutateAsync({
        projectId,
        date,
        description: description.trim(),
        quantity: quantity || "1",
        unit,
        unitCost: unitCost || "0",
        markupPercent: markup === "" ? null : markup,
        unitPrice: unitPrice === "" ? null : unitPrice,
        costIncludesVat: costInclVat,
        vatRate,
        billable,
      });
      const file = receipt;
      toast.success(t("expenses.added"));
      setDescription("");
      setQuantity("1");
      setUnitCost("");
      setUnitPrice("");
      setReceipt(null);
      if (fileRef.current) fileRef.current.value = "";
      if (file) await uploadReceipt(file, row.id);
      refresh();
    } catch {
      // Fejlen vises af mutationens onError.
    }
  };

  const retryReceipt = async () => {
    if (!failedReceipt) return;
    setRetrying(true);
    const ok = await uploadReceipt(failedReceipt.file, failedReceipt.expenseId);
    setRetrying(false);
    if (ok) {
      toast.success(t("expenses.receiptAdded"));
      refresh();
    }
  };

  const addReceiptTo = async (expenseId: string, file: File | undefined) => {
    if (!file) return;
    if (await uploadReceipt(file, expenseId)) {
      toast.success(t("expenses.receiptAdded"));
      refresh();
    }
  };

  const totalSale = (expenses ?? []).reduce((s, x) => s + x.totals.sale, 0);
  const totalCost = (expenses ?? []).reduce((s, x) => s + x.totals.cost, 0);

  return (
    <JobCard
      id={`${formId}-title`}
      icon={<Package className="h-4 w-4" />}
      title={t("expenses.title")}
      aside={
        expenses && expenses.length > 0 ? (
          <span className="text-xs tabular-nums text-gray-500 dark:text-gray-400">
            {t("expenses.totals", {
              cost: formatMoney(locale, totalCost),
              sale: formatMoney(locale, totalSale),
            })}
          </span>
        ) : null
      }
    >
      {canWrite && (
        <form
          onSubmit={submit}
          className="mb-4 space-y-2"
          aria-label={t("expenses.formLabel")}
        >
          <div className="grid grid-cols-6 gap-2 sm:grid-cols-12">
            <div className="col-span-6 sm:col-span-5">
              <label htmlFor={`${formId}-desc`} className={labelClass}>
                {t("expenses.description")}
              </label>
              <input
                id={`${formId}-desc`}
                className={fieldClass}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={t("expenses.descriptionPlaceholder")}
                maxLength={500}
                required
              />
            </div>
            <div className="col-span-2 sm:col-span-2">
              <label htmlFor={`${formId}-qty`} className={labelClass}>
                {t("expenses.quantity")}
              </label>
              <input
                id={`${formId}-qty`}
                className={fieldClass}
                inputMode="decimal"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
              />
            </div>
            <div className="col-span-2 sm:col-span-2">
              <label htmlFor={`${formId}-unit`} className={labelClass}>
                {t("expenses.unit")}
              </label>
              <select
                id={`${formId}-unit`}
                className={fieldClass}
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
              >
                {UNITS.map((u) => (
                  <option key={u} value={u}>
                    {t(`units.${u}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className="col-span-2 sm:col-span-3">
              <label htmlFor={`${formId}-cost`} className={labelClass}>
                {costInclVat
                  ? t("expenses.unitCostInclVat")
                  : t("expenses.unitCost")}
              </label>
              <input
                id={`${formId}-cost`}
                className={fieldClass}
                inputMode="decimal"
                value={unitCost}
                onChange={(e) => setUnitCost(e.target.value)}
                placeholder="0,00"
              />
            </div>
          </div>

          {showMore && (
            <div className="grid grid-cols-2 gap-2 rounded-lg bg-gray-50 p-3 sm:grid-cols-4 dark:bg-gray-800/50">
              <div>
                <label htmlFor={`${formId}-markup`} className={labelClass}>
                  {t("expenses.markup")}
                </label>
                <input
                  id={`${formId}-markup`}
                  className={fieldClass}
                  inputMode="decimal"
                  value={markup}
                  onChange={(e) => setMarkup(e.target.value)}
                  placeholder="0"
                />
              </div>
              <div>
                <label htmlFor={`${formId}-price`} className={labelClass}>
                  {t("expenses.unitPrice")}
                </label>
                <input
                  id={`${formId}-price`}
                  className={fieldClass}
                  inputMode="decimal"
                  value={unitPrice}
                  onChange={(e) => setUnitPrice(e.target.value)}
                  placeholder="0,00"
                />
              </div>
              <div>
                <label htmlFor={`${formId}-vat`} className={labelClass}>
                  {t("expenses.vatRate")}
                </label>
                <select
                  id={`${formId}-vat`}
                  className={fieldClass}
                  value={vatRate}
                  onChange={(e) => setVatRate(e.target.value as "25" | "0")}
                >
                  <option value="25">{t("expenses.vat25")}</option>
                  <option value="0">{t("expenses.vat0")}</option>
                </select>
              </div>
              <div>
                <label htmlFor={`${formId}-date`} className={labelClass}>
                  {t("common.date")}
                </label>
                <input
                  id={`${formId}-date`}
                  type="date"
                  className={fieldClass}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
              </div>
              <label className="col-span-2 flex min-h-11 items-center gap-2 text-sm text-gray-700 sm:col-span-1 dark:text-gray-300">
                <input
                  type="checkbox"
                  checked={costInclVat}
                  onChange={(e) => setCostInclVat(e.target.checked)}
                  className="h-5 w-5"
                />
                {t("expenses.costInclVat")}
              </label>
              <label className="col-span-2 flex min-h-11 items-center gap-2 text-sm text-gray-700 sm:col-span-1 dark:text-gray-300">
                <input
                  type="checkbox"
                  checked={billable}
                  onChange={(e) => setBillable(e.target.checked)}
                  className="h-5 w-5"
                />
                {t("common.billable")}
              </label>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" isLoading={create.isPending}>
              {t("expenses.add")}
            </Button>
            <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-tt-kant px-3 text-sm text-tt-blaek hover:bg-tt-flade sm:min-h-8">
              <Camera className="h-4 w-4" aria-hidden="true" />
              {receipt ? receipt.name : t("expenses.receipt")}
              <input
                ref={fileRef}
                type="file"
                accept="image/*,application/pdf"
                capture="environment"
                className="sr-only"
                onChange={(e) => setReceipt(e.target.files?.[0] ?? null)}
              />
            </label>
            <button
              type="button"
              onClick={() => setShowMore((v) => !v)}
              aria-expanded={showMore}
              className="min-h-11 px-2 text-sm font-medium text-brand-700 hover:underline sm:min-h-8 dark:text-brand-400"
            >
              {showMore ? t("common.less") : t("common.more")}
            </button>
            {invalid ? (
              <span
                role="alert"
                className="text-xs text-red-700 dark:text-red-400"
              >
                {t("expenses.invalidNumber")}
              </span>
            ) : (
              (unitCost !== "" || unitPrice !== "") && (
                <span className="text-xs tabular-nums text-gray-500 dark:text-gray-400">
                  {t("expenses.salePreview", {
                    price: formatMoney(locale, previewPrice),
                  })}
                </span>
              )
            )}
          </div>
          {failedReceipt && (
            <p
              role="alert"
              className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-900/20 dark:text-amber-300"
            >
              {t("expenses.receiptFailedFor", {
                name: failedReceipt.file.name,
              })}
              <Button
                type="button"
                size="sm"
                variant="secondary"
                isLoading={retrying}
                onClick={() => void retryReceipt()}
              >
                {t("expenses.retryReceipt")}
              </Button>
            </p>
          )}
        </form>
      )}

      {expenses && expenses.length > 0 ? (
        <ul className="divide-y divide-gray-100 dark:divide-gray-800">
          {expenses.map((x) => (
            <li
              key={x.id}
              className="flex items-start justify-between gap-3 py-2"
            >
              <div className="min-w-0">
                <p className="truncate text-sm text-gray-900 dark:text-white">
                  {x.description}
                </p>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  {formatDate(locale, x.date)},{" "}
                  {formatNumber(locale, x.quantity)}{" "}
                  {x.unit ? t(`units.${x.unit as (typeof UNITS)[number]}`) : ""}{" "}
                  × {formatMoney(locale, x.unitPrice)}
                  {x.userName ? `, ${x.userName}` : ""}
                  {!x.billable && `, ${t("common.notBillable")}`}
                  {x.invoiceId && `, ${t("common.invoiced")}`}
                </p>
                {x.receipts.map((r) => (
                  <a
                    key={r.id}
                    href={r.url}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-0.5 inline-flex items-center gap-1 text-xs text-brand-700 hover:underline dark:text-brand-400"
                  >
                    <Paperclip className="h-3 w-3" aria-hidden="true" />
                    {t("expenses.showReceipt")}
                  </a>
                ))}
                {canWrite && x.receipts.length === 0 && (
                  <label className="mt-0.5 inline-flex min-h-11 cursor-pointer items-center gap-1 text-xs text-brand-700 hover:underline sm:min-h-0 dark:text-brand-400">
                    <Camera className="h-3 w-3" aria-hidden="true" />
                    {t("expenses.addReceipt")}
                    <input
                      type="file"
                      accept="image/*,application/pdf"
                      capture="environment"
                      className="sr-only"
                      onChange={(e) => {
                        void addReceiptTo(x.id, e.target.files?.[0]);
                        e.target.value = "";
                      }}
                    />
                  </label>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <span className="text-sm font-medium tabular-nums text-gray-900 dark:text-white">
                  {formatMoney(locale, x.totals.sale)}
                </span>
                {canWrite && !x.invoiceId && (
                  <button
                    type="button"
                    onClick={() => archive.mutate({ id: x.id })}
                    aria-label={t("expenses.archive", {
                      name: x.description,
                    })}
                    className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-gray-400 hover:bg-gray-100 hover:text-gray-700 sm:h-8 sm:w-8 dark:hover:bg-gray-800"
                  >
                    <Archive className="h-4 w-4" />
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {t("expenses.empty")}
        </p>
      )}
    </JobCard>
  );
}
