"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useLocale, useTranslations } from "next-intl";
import { type ComponentProps, useMemo } from "react";
import type { UseFormReturn } from "react-hook-form";
import { z } from "zod";
import { ClientSearchCombobox } from "@/components/ui/ClientSearchCombobox";
import { toIntlLocale } from "@/i18n/format-locale";
import { formatDecimalHours } from "@/lib/format";
import { round2 } from "@/lib/math/round";

type PackageSchemaMessages = {
  nameMin: string;
  selectClient: string;
  enterHours: string;
  selectPurchaseDate: string;
};

const createPackageSchema = (m: PackageSchemaMessages) =>
  z.object({
    name: z.string().min(2, m.nameMin),
    clientId: z.string().uuid(m.selectClient),
    totalHours: z.string().min(1, m.enterHours),
    // One of these must be set - validation handled in onSubmit
    totalPrice: z.string().optional(),
    hourlyRate: z.string().optional(),
    purchaseDate: z.string().min(1, m.selectPurchaseDate),
    expiryDate: z.string().optional(),
    description: z.string().optional(),
    clipSizeMinutes: z.string().optional(),
    overdraftPolicy: z.enum(["block", "allow", "invoice"]).optional(),
    overdraftRate: z.string().optional(),
  });

export type PackageForm = z.infer<ReturnType<typeof createPackageSchema>>;

export type PriceMode = "package" | "hourly";

export function usePackageFormResolver() {
  const t = useTranslations("klippekort");
  return useMemo(
    () =>
      zodResolver(
        createPackageSchema({
          nameMin: t("form.nameMin"),
          selectClient: t("form.selectClient"),
          enterHours: t("form.enterHours"),
          selectPurchaseDate: t("form.selectPurchaseDate"),
        }),
      ),
    [t],
  );
}

/**
 * The form as `prepaid.create` and `prepaid.update` take it, without the
 * overdraft fields. `error` is a message key when the price is missing.
 */
export function packageFormValues(data: PackageForm, priceMode: PriceMode) {
  const totalHours = parseFloat(data.totalHours);
  const price = parseFloat(
    (priceMode === "package" ? data.totalPrice : data.hourlyRate) || "0",
  );
  if (!price || price <= 0) {
    return {
      error:
        priceMode === "package"
          ? ("form.enterPackagePrice" as const)
          : ("form.enterHourlyRate" as const),
    };
  }
  const clipSize = data.clipSizeMinutes
    ? parseInt(data.clipSizeMinutes, 10)
    : null;
  return {
    values: {
      name: data.name,
      clientId: data.clientId,
      totalHours,
      hourlyRate: round2(priceMode === "package" ? price / totalHours : price),
      purchaseDate: data.purchaseDate,
      expiryDate: data.expiryDate || undefined,
      description: data.description || undefined,
      clipSizeMinutes: clipSize && clipSize > 0 ? clipSize : null,
    },
  };
}

/** The fields shared by the screens for a new and an existing prepaid card. */
export function PackageFormFields({
  mode,
  form,
  priceMode,
  onPriceModeChange,
  clients,
  onCreateClient,
  usedHours = 0,
}: {
  mode: "new" | "edit";
  form: UseFormReturn<PackageForm>;
  priceMode: PriceMode;
  onPriceModeChange: (mode: PriceMode) => void;
  clients: ComponentProps<typeof ClientSearchCombobox>["clients"];
  onCreateClient?: (name: string) => Promise<string | null>;
  usedHours?: number;
}) {
  const t = useTranslations("klippekort");
  const locale = useLocale();
  const isNew = mode === "new";
  const {
    register,
    watch,
    setValue,
    formState: { errors },
  } = form;

  const totalHours = parseFloat(watch("totalHours") || "0");
  const totalPrice = parseFloat(watch("totalPrice") || "0");
  const hourlyRate = parseFloat(watch("hourlyRate") || "0");

  // Derived values based on price mode
  const calculatedHourlyRate =
    priceMode === "package" && totalHours > 0 && totalPrice > 0
      ? totalPrice / totalHours
      : hourlyRate;
  const calculatedTotalValue =
    priceMode === "hourly" ? totalHours * hourlyRate : totalPrice;

  const inactiveTab = `text-gray-600 dark:text-gray-400 hover:text-gray-900 ${
    isNew ? "dark:hover:text-gray-200" : "dark:hover:text-white"
  }`;
  const summaryAmount = `text-sm font-semibold text-brand-900 ${
    isNew ? "dark:text-brand-100" : "dark:text-brand-200"
  }`;

  return (
    <>
      <div className="rounded-xl border border-gray-200/80 dark:border-gray-800 bg-white dark:bg-gray-900 p-6">
        <h2 className="mb-4 text-sm font-semibold text-gray-900 dark:text-white">
          {t("form.about")}
        </h2>

        <div className="space-y-4">
          <div>
            <label
              htmlFor="name"
              className="block text-xs font-medium text-gray-700 dark:text-gray-300"
            >
              {t("form.name")}
            </label>
            <input
              id="name"
              type="text"
              {...register("name")}
              placeholder={t("form.namePlaceholder")}
              className="mt-1 w-full rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-1.5 text-sm text-gray-900 dark:text-white focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500/20"
            />
            {errors.name && (
              <p className="mt-1 text-sm text-red-600">{errors.name.message}</p>
            )}
          </div>

          <div>
            <label
              htmlFor="clientId"
              className="block text-xs font-medium text-gray-700 dark:text-gray-300"
            >
              {t("form.client")}
            </label>
            <ClientSearchCombobox
              clients={clients}
              onCreate={onCreateClient}
              value={watch("clientId") || ""}
              onChange={(id) => setValue("clientId", id)}
              placeholder={t("form.clientPlaceholder")}
            />
            {errors.clientId && (
              <p className="mt-1 text-sm text-red-600">
                {errors.clientId.message}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="totalHours"
              className="block text-xs font-medium text-gray-700 dark:text-gray-300"
            >
              {t("form.hours")}
            </label>
            <input
              id="totalHours"
              type="number"
              step="0.5"
              min="0.5"
              {...register("totalHours")}
              placeholder="50"
              className="mt-1 w-full rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-1.5 text-sm text-gray-900 dark:text-white focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500/20"
            />
            {errors.totalHours && (
              <p className="mt-1 text-sm text-red-600">
                {errors.totalHours.message}
              </p>
            )}
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-gray-200/80 dark:border-gray-800 bg-white dark:bg-gray-900 p-6">
        <h2 className="mb-4 text-sm font-semibold text-gray-900 dark:text-white">
          {t("form.pricing")}
        </h2>

        {/* Price mode toggle */}
        <div className="mb-4 flex rounded-lg bg-gray-100 dark:bg-gray-800 p-1">
          <button
            type="button"
            onClick={() => onPriceModeChange("package")}
            className={`flex-1 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
              priceMode === "package"
                ? "bg-tt-gran text-tt-paa-gran"
                : inactiveTab
            }`}
          >
            {t("form.fixedPrice")}
          </button>
          <button
            type="button"
            onClick={() => onPriceModeChange("hourly")}
            className={`flex-1 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
              priceMode === "hourly"
                ? "bg-tt-gran text-tt-paa-gran"
                : inactiveTab
            }`}
          >
            {t("form.hourlyRate")}
          </button>
        </div>

        {priceMode === "package" ? (
          <div>
            <label
              htmlFor="totalPrice"
              className="block text-xs font-medium text-gray-700 dark:text-gray-300"
            >
              {t("form.packagePriceLabel")}
            </label>
            <input
              id="totalPrice"
              type="number"
              step="1"
              min="1"
              {...register("totalPrice")}
              placeholder={t("form.packagePricePlaceholder")}
              className="mt-1 w-full rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-1.5 text-sm text-gray-900 dark:text-white focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500/20"
            />
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              {t(
                isNew
                  ? "form.packagePriceHintNew"
                  : "form.packagePriceHintEdit",
              )}
            </p>
          </div>
        ) : (
          <div>
            <label
              htmlFor="hourlyRate"
              className="block text-xs font-medium text-gray-700 dark:text-gray-300"
            >
              {t("form.hourlyRateLabel")}
            </label>
            <input
              id="hourlyRate"
              type="number"
              step="1"
              min="0"
              {...register("hourlyRate")}
              placeholder="800"
              className="mt-1 w-full rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-1.5 text-sm text-gray-900 dark:text-white focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500/20"
            />
            {isNew && (
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                {t("form.hourlyRateHint")}
              </p>
            )}
          </div>
        )}

        {/* Price summary */}
        {totalHours > 0 && calculatedTotalValue > 0 && (
          <div className="mt-4 rounded-lg bg-brand-50 dark:bg-tt-gran-lys p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className={summaryAmount}>
                  {t("form.amountKr", {
                    amount: calculatedTotalValue.toLocaleString(
                      toIntlLocale(locale),
                    ),
                  })}
                </p>
                <p className="text-xs text-brand-700 dark:text-brand-300">
                  {t("form.totalPackagePrice")}
                </p>
              </div>
              <div className="text-right">
                <p className={summaryAmount}>
                  {t("form.rateKrPerHour", {
                    rate: calculatedHourlyRate.toFixed(0),
                  })}
                </p>
                <p className="text-xs text-brand-700 dark:text-brand-300">
                  {priceMode === "package"
                    ? t("form.calculatedRate")
                    : t("form.hourlyRate")}
                </p>
              </div>
            </div>
            {isNew && (
              <p className="mt-2 text-xs text-brand-600 dark:text-brand-400">
                {t("form.formula", {
                  hours: formatDecimalHours(totalHours),
                  rate: calculatedHourlyRate.toFixed(0),
                  total: calculatedTotalValue.toLocaleString(
                    toIntlLocale(locale),
                  ),
                })}
              </p>
            )}
            {usedHours > 0 && (
              <p className="mt-2 text-xs text-brand-600 dark:text-brand-400">
                {t("form.usedLeft", {
                  used: formatDecimalHours(usedHours),
                  left: formatDecimalHours(totalHours - usedHours),
                })}
              </p>
            )}
          </div>
        )}
      </div>

      <div className="rounded-xl border border-gray-200/80 dark:border-gray-800 bg-white dark:bg-gray-900 p-6">
        <h2 className="mb-4 text-sm font-semibold text-gray-900 dark:text-white">
          {t("form.settings")}
        </h2>

        <div className="space-y-4">
          <div>
            <label
              htmlFor="clipSizeMinutes"
              className="block text-xs font-medium text-gray-700 dark:text-gray-300"
            >
              {t("form.clipSize")}
            </label>
            <select
              id="clipSizeMinutes"
              {...register("clipSizeMinutes")}
              className="mt-1 w-full rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-1.5 text-sm text-gray-900 dark:text-white focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500/20"
            >
              <option value="">{t("form.clipNone")}</option>
              <option value="15">
                {t("form.clipMinutes", { minutes: 15 })}
              </option>
              <option value="20">
                {t("form.clipMinutes", { minutes: 20 })}
              </option>
              <option value="30">
                {t("form.clipMinutes", { minutes: 30 })}
              </option>
              <option value="60">{t("form.clip60")}</option>
              <option value="120">{t("form.clip120")}</option>
            </select>
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              {t(isNew ? "form.clipHintNew" : "form.clipHintEdit")}
            </p>
          </div>

          {/* Overtræks-politik (#93) */}
          <div>
            <label
              htmlFor="overdraftPolicy"
              className="block text-xs font-medium text-gray-700 dark:text-gray-300"
            >
              {t("form.overdraftLabel")}
            </label>
            <select
              id="overdraftPolicy"
              {...register("overdraftPolicy")}
              aria-describedby={isNew ? undefined : "overdraftPolicyHint"}
              className="mt-1 w-full rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-1.5 text-sm text-gray-900 dark:text-white focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500/20"
            >
              <option value="block">{t("form.overdraftBlock")}</option>
              <option value="allow">{t("form.overdraftAllow")}</option>
              <option value="invoice">{t("form.overdraftInvoice")}</option>
            </select>
            {!isNew && (
              <p
                id="overdraftPolicyHint"
                className="mt-1 text-xs text-gray-500 dark:text-gray-400"
              >
                {t("form.overdraftHintEdit")}
              </p>
            )}
            {watch("overdraftPolicy") === "invoice" && (
              <div className="mt-2">
                <label
                  htmlFor="overdraftRate"
                  className="block text-xs font-medium text-gray-700 dark:text-gray-300"
                >
                  {t("form.overdraftRateLabel")}
                </label>
                <input
                  id="overdraftRate"
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder={t("form.overdraftRatePlaceholder")}
                  {...register("overdraftRate")}
                  className="mt-1 w-full rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-1.5 text-sm text-gray-900 dark:text-white focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500/20"
                />
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="purchaseDate"
                className="block text-xs font-medium text-gray-700 dark:text-gray-300"
              >
                {t("form.purchaseDate")}
              </label>
              <input
                id="purchaseDate"
                type="date"
                {...register("purchaseDate")}
                className="mt-1 w-full rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-1.5 text-sm text-gray-900 dark:text-white focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500/20"
              />
              {errors.purchaseDate && (
                <p className="mt-1 text-sm text-red-600">
                  {errors.purchaseDate.message}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="expiryDate"
                className="block text-xs font-medium text-gray-700 dark:text-gray-300"
              >
                {t("form.expiryDate")}
              </label>
              <input
                id="expiryDate"
                type="date"
                {...register("expiryDate")}
                className="mt-1 w-full rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-1.5 text-sm text-gray-900 dark:text-white focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500/20"
              />
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                {t("form.expiryHint")}
              </p>
            </div>
          </div>

          <div>
            <label
              htmlFor="description"
              className="block text-xs font-medium text-gray-700 dark:text-gray-300"
            >
              {t("form.description")}
            </label>
            <textarea
              id="description"
              {...register("description")}
              rows={3}
              placeholder={t(
                isNew
                  ? "form.descriptionPlaceholderNew"
                  : "form.descriptionPlaceholderEdit",
              )}
              className="mt-1 w-full rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-1.5 text-sm text-gray-900 dark:text-white focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500/20"
            />
          </div>
        </div>
      </div>
    </>
  );
}
