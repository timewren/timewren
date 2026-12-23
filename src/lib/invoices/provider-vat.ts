/**
 * Where an accounting system books an invoice that is not ordinary 25 % VAT.
 * None of the three APIs take a VAT rate on a line: Billy uses the product's
 * tax ruleset and the contact's country, Dinero the line's account, and
 * e-conomic the product group and the VAT zone. A `VatOption` is one such
 * place in the user's own books, with the VAT code and rate it leads to.
 * See docs/integrations/accounting-vat.md.
 */
import { z } from "zod";
import {
  isVatCase,
  type VatCase,
  vatCaseRate,
  type ZeroVatCase,
} from "./vat-case";

export const ACCOUNTING_PROVIDERS = ["billy", "dinero", "economic"] as const;
export type AccountingProviderId = (typeof ACCOUNTING_PROVIDERS)[number];

export const PROVIDER_NAMES: Record<AccountingProviderId, string> = {
  billy: "Billy",
  dinero: "Dinero",
  economic: "e-conomic",
};

export interface VatOption {
  /** Billy: product id. Dinero: account number. e-conomic: zone|product. */
  id: string;
  /** What the user knows it by: product, account or VAT zone. */
  name: string;
  /** The VAT code as the accounting system names it; null = no VAT code. */
  vatCode: string | null;
  vatName: string | null;
  /** Percent. */
  rate: number;
}

const savedChoice = z.object({
  id: z.string().min(1).max(255),
  vatCode: z.string().max(255).nullable(),
});
export type SavedVatChoice = z.infer<typeof savedChoice>;

/** users.accounting_vat_choices: provider -> VAT situation -> choice. */
export function readVatChoices(
  stored: unknown,
  provider: AccountingProviderId,
): Partial<Record<VatCase, SavedVatChoice>> {
  const all = z.record(z.string(), z.unknown()).safeParse(stored);
  const own = z
    .record(z.string(), z.unknown())
    .safeParse(all.success ? all.data[provider] : undefined);
  if (!own.success) return {};
  const choices: Partial<Record<VatCase, SavedVatChoice>> = {};
  for (const [key, value] of Object.entries(own.data)) {
    const choice = savedChoice.safeParse(value);
    if (isVatCase(key) && choice.success) choices[key] = choice.data;
  }
  return choices;
}

/**
 * Dinero's VAT codes are the same in every account and documented:
 * https://dinero.dk/support/hvilke-momskoder-har-vi-dinero/
 * Billy's and e-conomic's can be renamed and are therefore never guessed.
 */
const DINERO_CODES: Partial<Record<ZeroVatCase, string>> = {
  eu_services: "UEUY",
  eu_goods: "UEUV",
  domestic_reverse_charge: "OBPS",
  export_services: "UVY",
  export_goods: "UVV",
};

export type VatChoiceResult =
  | { status: "ok"; option: VatOption }
  /** `options` are the places with the right rate; the user picks one. */
  | { status: "choose"; options: VatOption[] };

/**
 * The option for a VAT situation: the user's saved choice while it still
 * leads to the same VAT, else the only option known to be right. A 0 % rate
 * alone never decides, since 0 % is booked in different boxes.
 */
export function chooseVatOption(input: {
  provider: AccountingProviderId;
  vatCase: VatCase;
  options: VatOption[];
  saved?: SavedVatChoice;
  /** The product or account the user normally invoices with. */
  defaultId?: string | null;
}): VatChoiceResult {
  const { provider, vatCase, saved, defaultId } = input;
  const rate = vatCaseRate(vatCase);
  const options = input.options.filter((o) => o.rate === rate);

  const chosen = options.find(
    (o) => o.id === saved?.id && o.vatCode === saved.vatCode,
  );
  if (chosen) return { status: "ok", option: chosen };

  const certain = options.filter((option) => {
    if (rate > 0) return true;
    if (vatCase === "not_registered") return option.vatCode === null;
    return (
      provider === "dinero" &&
      option.vatCode !== null &&
      option.vatCode === DINERO_CODES[vatCase as ZeroVatCase]
    );
  });
  const own = certain.find((o) => o.id === defaultId);
  if (own) return { status: "ok", option: own };
  if (certain.length === 1) return { status: "ok", option: certain[0] };
  return { status: "choose", options };
}
