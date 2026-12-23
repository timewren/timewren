"use client";

import { ChevronDown, ChevronUp, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { toast } from "sonner";
import {
  type AccountingProviderId,
  PROVIDER_NAMES,
  type VatOption,
} from "@/lib/invoices/provider-vat";
import type { VatCase } from "@/lib/invoices/vat-case";
import { toastError } from "@/lib/trpc/error-toast";
import { trpc } from "@/providers/trpc-provider";

const SELECT =
  "w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 disabled:opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-white";

/**
 * Where an accounting system books the sales that are not ordinary 25 % VAT:
 * one choice per kind of sale, made once. Loaded when it is opened, because
 * it reads the user's whole VAT setup at the provider.
 */
export function VatChoices({ provider }: { provider: AccountingProviderId }) {
  const t = useTranslations("settingsIntegrations.vat");
  const id = useId();
  const [open, setOpen] = useState(false);
  const name = PROVIDER_NAMES[provider];
  const { data, isLoading, error } = trpc.accountingVat.settings.useQuery(
    { provider },
    { enabled: open },
  );
  return (
    <div className="rounded-lg border border-gray-200 dark:border-gray-700">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={id}
        className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-3 text-left"
      >
        <span className="text-sm font-medium text-gray-900 dark:text-white">
          {t("title")}
        </span>
        {open ? (
          <ChevronUp className="h-4 w-4 shrink-0 text-gray-500" />
        ) : (
          <ChevronDown className="h-4 w-4 shrink-0 text-gray-500" />
        )}
      </button>
      {open && (
        <div
          id={id}
          className="space-y-5 border-t border-gray-200 p-4 dark:border-gray-700"
        >
          <p className="max-w-prose text-sm text-gray-600 dark:text-gray-400">
            {t("intro", { provider: name })}
          </p>
          {isLoading && (
            <Loader2 className="h-5 w-5 animate-spin text-gray-400" />
          )}
          {error && (
            <p role="alert" className="text-sm text-red-700 dark:text-red-400">
              {t("loadFailed", { provider: name })} {error.message}
            </p>
          )}
          {data?.cases.map((row) =>
            provider === "economic" ? (
              <EconomicRow
                key={row.vatCase}
                vatCase={row.vatCase}
                initialProduct={row.savedProduct ?? data.productNumber ?? ""}
              />
            ) : (
              <Row
                key={row.vatCase}
                provider={provider}
                label={t(provider === "billy" ? "placeBilly" : "placeDinero")}
                {...row}
              />
            ),
          )}
        </div>
      )}
    </div>
  );
}

interface RowProps {
  provider: AccountingProviderId;
  vatCase: VatCase;
  rate: number;
  options: VatOption[];
  selectedId: string | null;
  savedId: string | null;
  label: string;
}

function CaseText({ vatCase, rate }: { vatCase: VatCase; rate: number }) {
  const t = useTranslations("settingsIntegrations.vat.cases");
  const key = vatCase.startsWith("rate_") ? "rate" : vatCase;
  return (
    <div>
      <h4 className="text-sm font-medium text-gray-900 dark:text-white">
        {t(`${key}.name`, { rate })}
      </h4>
      <p className="mt-0.5 text-sm text-gray-600 dark:text-gray-400">
        {t(`${key}.help`)}
      </p>
    </div>
  );
}

/** The select with the places that have the right rate. */
function PlaceSelect({
  provider,
  vatCase,
  rate,
  options,
  selectedId,
  savedId,
  label,
  hint,
}: RowProps & { hint?: string }) {
  const t = useTranslations("settingsIntegrations.vat");
  const id = useId();
  const utils = trpc.useUtils();
  const choose = trpc.accountingVat.choose.useMutation({
    onSuccess: async () => {
      await utils.accountingVat.settings.invalidate();
      toast.success(t("saved"));
    },
    onError: (error) => toastError(error, t("saveFailed")),
  });
  const selected = options.find((option) => option.id === selectedId);
  // Found by TimeTrack, not by the user: say so, since it can be changed.
  const automatic = selected && selected.id !== savedId;
  return (
    <div>
      <label
        htmlFor={id}
        className="mb-1 block text-xs font-medium text-gray-700 dark:text-gray-300"
      >
        {label}
      </label>
      <select
        id={id}
        value={selectedId ?? ""}
        disabled={choose.isPending || options.length === 0}
        onChange={(e) =>
          choose.mutate({ provider, vatCase, id: e.target.value || null })
        }
        aria-describedby={`${id}-hint`}
        className={SELECT}
      >
        <option value="">{t("choose")}</option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.name} ({option.vatName ?? option.vatCode ?? t("noVatCode")})
          </option>
        ))}
      </select>
      <p
        id={`${id}-hint`}
        className="mt-1 text-xs text-gray-600 dark:text-gray-400"
      >
        {options.length === 0
          ? t("noOptions", { provider: PROVIDER_NAMES[provider], rate })
          : automatic
            ? t("automatic", { name: selected.name })
            : selected
              ? hint
              : t("missing")}
      </p>
    </div>
  );
}

function Row(props: RowProps) {
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <CaseText vatCase={props.vatCase} rate={props.rate} />
      <PlaceSelect {...props} />
    </div>
  );
}

/** e-conomic needs a product and a VAT zone; the zones follow the product. */
function EconomicRow({
  vatCase,
  initialProduct,
}: {
  vatCase: VatCase;
  initialProduct: string;
}) {
  const t = useTranslations("settingsIntegrations.vat");
  const id = useId();
  const [productNumber, setProductNumber] = useState(initialProduct);
  const { data: products } = trpc.integrations.getEconomicProducts.useQuery();
  const { data } = trpc.accountingVat.settings.useQuery(
    { provider: "economic", productNumber },
    { enabled: !!productNumber },
  );
  const row = data?.cases.find((c) => c.vatCase === vatCase);
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <CaseText vatCase={vatCase} rate={row?.rate ?? 0} />
      <div className="space-y-3">
        <div>
          <label
            htmlFor={id}
            className="mb-1 block text-xs font-medium text-gray-700 dark:text-gray-300"
          >
            {t("product")}
          </label>
          <select
            id={id}
            value={productNumber}
            onChange={(e) => setProductNumber(e.target.value)}
            className={SELECT}
          >
            <option value="">{t("chooseProduct")}</option>
            {products?.map((product) => (
              <option key={product.productNumber} value={product.productNumber}>
                {product.name} ({product.productNumber})
              </option>
            ))}
          </select>
        </div>
        {productNumber && row && (
          <PlaceSelect
            provider="economic"
            label={t("zone")}
            hint={t("zoneHint")}
            {...row}
          />
        )}
      </div>
    </div>
  );
}
