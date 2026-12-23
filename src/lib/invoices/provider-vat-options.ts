/**
 * The places in the user's own books that decide the VAT, read through each
 * accounting system's API (docs/integrations/accounting-vat.md).
 */
import type {
  BillyIntegration,
  BillyVatContact,
} from "@/lib/integrations/billy";
import type { DineroIntegration } from "@/lib/integrations/dinero";
import type { EconomicIntegration } from "@/lib/integrations/economic";
import type { VatOption } from "./provider-vat";

/** A product in a VAT zone: e-conomic needs both to choose the VAT. */
export const economicVatId = (productNumber: string, zoneNumber: number) =>
  `${zoneNumber}|${productNumber}`;

export function parseEconomicVatId(id: string | undefined) {
  const match = id?.match(/^(\d+)\|(.+)$/);
  return match
    ? { zoneNumber: Number(match[1]), productNumber: match[2] }
    : null;
}

export async function economicVatOptions(
  economic: Pick<EconomicIntegration, "getProductVat">,
  productNumber: string,
): Promise<VatOption[]> {
  return (await economic.getProductVat(productNumber)).map((sales) => ({
    id: economicVatId(productNumber, sales.vatZoneNumber),
    name: sales.zoneName,
    vatCode: sales.vatCode,
    vatName: sales.vatName,
    rate: sales.rate,
  }));
}

/** Dinero: the sales accounts, each with its VAT code. */
export async function dineroVatOptions(
  dinero: Pick<DineroIntegration, "getSalesAccountsWithVat">,
): Promise<VatOption[]> {
  return (await dinero.getSalesAccountsWithVat()).map((account) => ({
    id: String(account.accountNumber),
    name: `${account.accountNumber} ${account.name}`,
    vatCode: account.vatCode,
    vatName: account.vatName,
    rate: account.rate,
  }));
}

/** Billy: the products, with the tax rate each gets for a contact. */
export async function billyVatOptions(
  billy: Pick<BillyIntegration, "loadProductVat">,
): Promise<(contact: BillyVatContact) => VatOption[]> {
  const productsFor = await billy.loadProductVat();
  return (contact) =>
    productsFor(contact).map((product) => ({
      id: product.id,
      name: product.name,
      vatCode: product.taxRateId,
      vatName: product.taxRateName,
      rate: product.rate,
    }));
}
