import type { prepaidPackages } from "@/lib/db/schema";

type PackageRow = typeof prepaidPackages.$inferSelect;

/**
 * Kortets indstillinger, som et nyt kort arver, når det gamle fornyes eller
 * kopieres. En ny kolonne skal enten med her eller på listen over nulstillede
 * kolonner i inherited-settings.test.ts.
 */
export function inheritedCardSettings(card: PackageRow) {
  return {
    description: card.description,
    clipSizeMinutes: card.clipSizeMinutes,
    autoDeduct: card.autoDeduct,
    overdraftPolicy: card.overdraftPolicy,
    overdraftRate: card.overdraftRate,
    hiddenFromPortal: card.hiddenFromPortal,
  };
}
