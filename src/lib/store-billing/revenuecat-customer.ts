import { BRAND_KEYS, type BrandKey } from "@/lib/brands/registry";
import { revenueConfig } from "./revenuecat";

const API = "https://api.revenuecat.com/v2";
const TIMEOUT_MS = 10_000;

/**
 * Sletter RevenueCat-kunden for en slettet konto i hvert brands projekt
 * (TimeTrack og TimeWren). Appen logger ind i RevenueCat med kontoens id
 * (`Purchases.logIn(userId)`), så kunden hedder det samme som kontoen. Vi
 * ved ikke, hvilken app brugeren har købt i, og en kunde, der ikke findes,
 * giver 404, så begge projekter forsøges (samtidig).
 *
 * Kræver `REVENUECAT_<BRAND>_API_KEY` (v2 secret key med "Customer
 * information: Read & write") og `REVENUECAT_<BRAND>_PROJECT_ID`. Uden dem
 * springes brandet over; er brandets webhook sat op, logges det til manuel
 * opfølgning (privatlivsteksten lover sletningen).
 *
 * Kaster aldrig: kontoen er allerede slettet, når den kaldes, og en fejl hos
 * RevenueCat må ikke vælte sletningen. Fejl logges med HTTP-status eller
 * fejltype til manuel opfølgning, aldrig med svarteksten.
 */
export async function deleteRevenueCatCustomer(userId: string): Promise<void> {
  await Promise.allSettled(
    BRAND_KEYS.map((brand) => deleteForBrand(brand, userId)),
  );
}

async function deleteForBrand(brand: BrandKey, userId: string): Promise<void> {
  const prefix = `REVENUECAT_${brand.toUpperCase()}`;
  const key = process.env[`${prefix}_API_KEY`];
  const project = process.env[`${prefix}_PROJECT_ID`];
  if (!key || !project) {
    if (revenueConfig(brand))
      console.error(
        `[Account Deletion] MANUEL OPFØLGNING PÅKRÆVET: ${prefix}_API_KEY/_PROJECT_ID mangler, så RevenueCat-kunden (${brand}) for bruger ${userId} blev ikke slettet`,
      );
    return;
  }
  try {
    const res = await fetch(
      `${API}/projects/${encodeURIComponent(project)}/customers/${encodeURIComponent(userId)}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
    if (res.ok || res.status === 404) return;
    console.error(
      `[Account Deletion] MANUEL OPFØLGNING PÅKRÆVET: RevenueCat-kunden (${brand}) for bruger ${userId} blev ikke slettet: HTTP ${res.status}`,
    );
  } catch (err) {
    console.error(
      `[Account Deletion] MANUEL OPFØLGNING PÅKRÆVET: RevenueCat-kunden (${brand}) for bruger ${userId} blev ikke slettet:`,
      err instanceof Error ? err.name : "ukendt fejl",
    );
  }
}
