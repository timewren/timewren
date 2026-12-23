"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { use, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import {
  type PackageForm,
  PackageFormFields,
  type PriceMode,
  packageFormValues,
  usePackageFormResolver,
} from "@/components/klippekort/PackageFormFields";
import { ClientSearchCombobox } from "@/components/ui/ClientSearchCombobox";
import { isLoadFailure, LoadFailed } from "@/components/ui/LoadFailed";
import { LoadingScreen } from "@/components/ui/LoadingScreen";
import { formatDecimalHours, toLocalDateStr } from "@/lib/format";
import {
  overdraftUpdateFromForm,
  toOverdraftPolicy,
} from "@/lib/prepaid/overdraft-form";
import { trpc } from "@/providers/trpc-provider";

export default function EditPackagePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const t = useTranslations("klippekort");
  const tc = useTranslations("common");
  const router = useRouter();
  const [priceMode, setPriceMode] = useState<PriceMode>("hourly");
  const [error, setError] = useState("");

  const utils = trpc.useUtils();
  const {
    data: pkg,
    isLoading,
    error: loadError,
    isPaused: loadPaused,
    isFetching: loadFetching,
    refetch: reload,
  } = trpc.prepaid.getById.useQuery({ id });
  const { data: clients } = trpc.clients.list.useQuery();
  const updateMutation = trpc.prepaid.update.useMutation({
    onSuccess: () => {
      void utils.prepaid.invalidate();
      router.push(`/dashboard/klippekort/${id}`);
    },
    onError: (err) => {
      setError(err.message);
    },
  });

  const formValues = pkg
    ? {
        name: pkg.name,
        clientId: pkg.clientId,
        totalHours: pkg.totalHours,
        hourlyRate: pkg.hourlyRate,
        totalPrice: pkg.totalValue,
        purchaseDate: toLocalDateStr(new Date(pkg.purchaseDate)),
        expiryDate: pkg.expiryDate
          ? toLocalDateStr(new Date(pkg.expiryDate))
          : "",
        description: pkg.description || "",
        clipSizeMinutes: pkg.clipSizeMinutes
          ? pkg.clipSizeMinutes.toString()
          : "",
        overdraftPolicy: toOverdraftPolicy(pkg.overdraftPolicy),
        overdraftRate: pkg.overdraftRate ?? "",
      }
    : undefined;

  const form = useForm<PackageForm>({
    resolver: usePackageFormResolver(),
    values: formValues,
    // En refetch (fx efter global invalidering fra en anden mutation) må ikke
    // overskrive det brugeren er i gang med at taste.
    resetOptions: { keepDirtyValues: true },
  });

  const onSubmit = async (data: PackageForm) => {
    setError("");
    const { values, error: priceError } = packageFormValues(data, priceMode);
    if (!values) {
      setError(t(priceError));
      return;
    }
    try {
      await updateMutation.mutateAsync({
        id,
        data: {
          ...values,
          ...overdraftUpdateFromForm(data.overdraftPolicy, data.overdraftRate),
        },
      });
    } catch {
      // Fejlen vises af mutationens onError.
    }
  };

  if (isLoading) {
    return <LoadingScreen message={t("form.loading")} />;
  }

  if (!pkg) {
    if (isLoadFailure({ error: loadError, isPaused: loadPaused })) {
      return (
        <LoadFailed
          error={loadError}
          onRetry={() => void reload()}
          isRetrying={loadFetching}
          backHref="/dashboard/klippekort"
          backLabel={t("form.back")}
        />
      );
    }
    return (
      <div className="py-12 text-center">
        <p className="text-gray-600 dark:text-gray-400">{t("form.notFound")}</p>
        <Link
          href="/dashboard/klippekort"
          className="mt-4 inline-flex items-center gap-2 text-brand-600 dark:text-brand-400"
        >
          <ArrowLeft className="h-4 w-4" />
          {t("form.back")}
        </Link>
      </div>
    );
  }

  const usedHours = parseFloat(pkg.usedHours || "0");

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div>
        <Link
          href={`/dashboard/klippekort/${id}`}
          className="inline-flex items-center gap-2 text-sm text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          {t("form.back")}
        </Link>

        <h1 className="mt-3 text-2xl font-semibold text-gray-900 dark:text-white">
          {t("form.editTitle")}
        </h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          {t("form.editSubtitle")}
        </p>
      </div>

      {usedHours > 0 && (
        <div className="rounded-lg border border-orange-200 dark:border-orange-800 bg-orange-50 dark:bg-orange-900/20 p-4">
          <p className="text-sm text-orange-900 dark:text-orange-200">
            {t.rich("form.usedWarning", {
              used: formatDecimalHours(usedHours),
              b: (chunks) => <strong>{chunks}</strong>,
            })}
          </p>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20 p-4">
          <p className="text-sm text-red-800 dark:text-red-400">{error}</p>
        </div>
      )}

      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
        <PackageFormFields
          mode="edit"
          form={form}
          priceMode={priceMode}
          onPriceModeChange={setPriceMode}
          clients={clients}
          usedHours={usedHours}
        />

        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={updateMutation.isPending}
            className="flex-1 rounded-lg bg-tt-gran px-4 py-2 text-sm font-medium text-tt-paa-gran hover:bg-tt-gran-moerk disabled:opacity-50"
          >
            {updateMutation.isPending
              ? t("form.saving")
              : t("form.saveChanges")}
          </button>
          <Link
            href={`/dashboard/klippekort/${id}`}
            className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800"
          >
            {tc("cancel")}
          </Link>
        </div>
      </form>
    </div>
  );
}
