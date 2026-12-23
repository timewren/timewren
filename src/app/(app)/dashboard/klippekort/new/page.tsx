"use client";

import { ArrowLeft, BookmarkPlus, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import {
  type PackageForm,
  PackageFormFields,
  type PriceMode,
  packageFormValues,
  usePackageFormResolver,
} from "@/components/klippekort/PackageFormFields";
import { ConfirmDialog } from "@/components/ui/Modal";
import { useInlineClientCreate } from "@/hooks/useInlineClientCreate";
import { formatDecimalHours, toLocalDateStr } from "@/lib/format";
import { round2 } from "@/lib/math/round";
import { trpc } from "@/providers/trpc-provider";

export default function NewPackagePage() {
  const t = useTranslations("klippekort");
  const tc = useTranslations("common");
  const router = useRouter();
  // Forudfyldning (#90): ?clientId=…&hours=…&rate=…&name=… fra kundesiden
  // og klippekort-forslagene. Kun gyldige værdier bruges.
  const searchParams = useSearchParams();
  const positive = (key: string) => {
    const value = searchParams.get(key);
    return value && Number(value) > 0 ? value : undefined;
  };
  const prefill = {
    clientId: searchParams.get("clientId") ?? undefined,
    hours: positive("hours"),
    rate: positive("rate"),
    name: searchParams.get("name")?.slice(0, 100) || undefined,
  };
  const [error, setError] = useState("");
  const [priceMode, setPriceMode] = useState<PriceMode>(
    prefill.rate ? "hourly" : "package",
  );
  const [showSaveTemplate, setShowSaveTemplate] = useState(false);
  const [templateName, setTemplateName] = useState("");

  const utils = trpc.useUtils();
  const { createClient } = useInlineClientCreate();
  const { data: clients } = trpc.clients.list.useQuery();
  const { data: templates } = trpc.prepaid.listTemplates.useQuery();

  const createMutation = trpc.prepaid.create.useMutation({
    onSuccess: () => {
      utils.prepaid.invalidate();
      router.push("/dashboard/klippekort");
    },
    onError: (err) => {
      setError(err.message);
    },
  });

  const createTemplateMutation = trpc.prepaid.createTemplate.useMutation({
    onSuccess: () => {
      utils.prepaid.listTemplates.invalidate();
      setShowSaveTemplate(false);
      setTemplateName("");
      toast.success(t("form.templateSaved"));
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [showDeleteTemplateConfirm, setShowDeleteTemplateConfirm] =
    useState(false);

  const deleteTemplateMutation = trpc.prepaid.deleteTemplate.useMutation({
    onSuccess: () => {
      utils.prepaid.listTemplates.invalidate();
      setSelectedTemplateId("");
      toast.success(t("form.templateDeleted"));
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  const form = useForm<PackageForm>({
    resolver: usePackageFormResolver(),
    defaultValues: {
      purchaseDate: toLocalDateStr(new Date()),
      clientId: prefill.clientId,
      totalHours: prefill.hours,
      hourlyRate: prefill.rate,
      name: prefill.name,
    },
  });

  const { watch, setValue } = form;

  const handleTemplateSelect = (templateId: string) => {
    if (!templateId) return;
    const template = templates?.find((tpl) => tpl.id === templateId);
    if (!template) return;

    setValue("totalHours", template.totalHours);
    if (template.hourlyRate) {
      setValue("hourlyRate", template.hourlyRate);
      setPriceMode("hourly");
    }
    if (template.clipSizeMinutes) {
      setValue("clipSizeMinutes", template.clipSizeMinutes.toString());
    } else {
      setValue("clipSizeMinutes", "");
    }
    if (template.description) {
      setValue("description", template.description);
    }
  };

  const handleSaveTemplate = () => {
    if (!templateName.trim()) return;

    const hours = parseFloat(watch("totalHours") || "0");
    if (hours <= 0) {
      toast.error(t("form.fillHoursFirst"));
      return;
    }

    let rate: number | undefined;
    if (priceMode === "hourly") {
      rate = parseFloat(watch("hourlyRate") || "0");
      if (rate <= 0) rate = undefined;
    } else {
      const price = parseFloat(watch("totalPrice") || "0");
      if (price > 0 && hours > 0) {
        rate = round2(price / hours);
      }
    }

    const clipSize = watch("clipSizeMinutes")
      ? parseInt(watch("clipSizeMinutes") || "0", 10)
      : null;

    createTemplateMutation.mutate({
      name: templateName.trim(),
      totalHours: hours,
      hourlyRate: rate,
      clipSizeMinutes: clipSize && clipSize > 0 ? clipSize : null,
      description: watch("description") || undefined,
    });
  };

  const onSubmit = async (data: PackageForm) => {
    setError("");
    const { values, error: priceError } = packageFormValues(data, priceMode);
    if (!values) {
      setError(t(priceError));
      return;
    }
    try {
      await createMutation.mutateAsync({
        ...values,
        overdraftPolicy: data.overdraftPolicy || "block",
        overdraftRate:
          data.overdraftPolicy === "invoice" && data.overdraftRate
            ? Number.parseFloat(data.overdraftRate)
            : null,
      });
    } catch {
      // Fejlen vises af mutationens onError.
    }
  };

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div>
        <Link
          href="/dashboard/klippekort"
          className="inline-flex items-center gap-2 text-sm text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-200"
        >
          <ArrowLeft className="h-4 w-4" />
          {t("form.back")}
        </Link>

        <h1 className="mt-3 text-2xl font-semibold text-gray-900 dark:text-white">
          {t("form.newTitle")}
        </h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          {t("form.newSubtitle")}
        </p>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 dark:border-red-800 dark:bg-red-950">
          <p className="text-sm text-red-800 dark:text-red-200">{error}</p>
        </div>
      )}

      {/* Template selector */}
      {templates && templates.length > 0 && (
        <div className="rounded-xl border border-gray-200/80 dark:border-gray-800 bg-white dark:bg-gray-900 p-4">
          <label
            htmlFor="templateSelect"
            className="block text-xs font-medium text-gray-700 dark:text-gray-300"
          >
            {t("form.fromTemplate")}
          </label>
          <div className="mt-1 flex items-center gap-2">
            <select
              id="templateSelect"
              value={selectedTemplateId}
              onChange={(e) => {
                setSelectedTemplateId(e.target.value);
                handleTemplateSelect(e.target.value);
              }}
              className="flex-1 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-1.5 text-sm text-gray-900 dark:text-white focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500/20"
            >
              <option value="">{t("form.chooseTemplate")}</option>
              {templates.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {tpl.hourlyRate
                    ? t("form.templateOptionRate", {
                        name: tpl.name,
                        hours: formatDecimalHours(tpl.totalHours),
                        rate: tpl.hourlyRate,
                      })
                    : t("form.templateOption", {
                        name: tpl.name,
                        hours: formatDecimalHours(tpl.totalHours),
                      })}
                </option>
              ))}
            </select>
            {selectedTemplateId && (
              <button
                type="button"
                aria-label={t("form.deleteTemplateSelected")}
                title={t("form.deleteTemplateSelected")}
                onClick={() => setShowDeleteTemplateConfirm(true)}
                disabled={deleteTemplateMutation.isPending}
                className="rounded-lg border border-gray-200 dark:border-gray-700 p-2.5 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 disabled:opacity-50"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </div>
          <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
            {t("form.templateHint")}
          </p>

          <ConfirmDialog
            isOpen={showDeleteTemplateConfirm}
            onClose={() => setShowDeleteTemplateConfirm(false)}
            onConfirm={() => {
              deleteTemplateMutation.mutate({ id: selectedTemplateId });
              setShowDeleteTemplateConfirm(false);
            }}
            title={t("form.deleteTemplateTitle")}
            description={t("form.deleteTemplateConfirm", {
              name:
                templates.find((tpl) => tpl.id === selectedTemplateId)?.name ??
                "",
            })}
            confirmLabel={tc("delete")}
            variant="danger"
            isLoading={deleteTemplateMutation.isPending}
          />
        </div>
      )}

      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
        <PackageFormFields
          mode="new"
          form={form}
          priceMode={priceMode}
          onPriceModeChange={setPriceMode}
          clients={clients}
          onCreateClient={createClient}
        />

        <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center gap-3">
          <Link
            href="/dashboard/klippekort"
            className="text-center rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800"
          >
            {tc("cancel")}
          </Link>

          {/* Save as template toggle */}
          {!showSaveTemplate ? (
            <button
              type="button"
              onClick={() => setShowSaveTemplate(true)}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800"
            >
              <BookmarkPlus className="h-4 w-4" />
              {t("form.saveAsTemplate")}
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={templateName}
                onChange={(e) => setTemplateName(e.target.value)}
                placeholder={t("form.templateNamePlaceholder")}
                aria-label={t("form.templateNamePlaceholder")}
                className="w-40 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-1.5 text-sm text-gray-900 dark:text-white focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500/20"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleSaveTemplate();
                  }
                }}
              />
              <button
                type="button"
                onClick={handleSaveTemplate}
                disabled={
                  !templateName.trim() || createTemplateMutation.isPending
                }
                className="rounded-lg bg-tt-gran px-3 py-2 text-sm font-medium text-tt-paa-gran hover:bg-tt-gran-moerk disabled:opacity-50"
              >
                {createTemplateMutation.isPending
                  ? t("form.saving")
                  : tc("save")}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowSaveTemplate(false);
                  setTemplateName("");
                }}
                className="rounded-lg p-2 text-tt-graa hover:text-gray-600 dark:hover:text-gray-200"
                aria-label={t("form.cancelSaveTemplate")}
                title={t("form.undo")}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          <button
            type="submit"
            disabled={createMutation.isPending}
            className="flex-1 rounded-lg bg-tt-gran px-4 py-2 text-sm font-medium text-tt-paa-gran hover:bg-tt-gran-moerk disabled:opacity-50"
          >
            {createMutation.isPending
              ? t("form.creating")
              : t("form.createPackage")}
          </button>
        </div>
      </form>
    </div>
  );
}
