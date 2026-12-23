import { getTableColumns } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { prepaidPackages } from "@/lib/db/schema";
import { inheritedCardSettings } from "./inherited-settings";

/**
 * Columns renewal and duplication set themselves: identity, balance, dates,
 * the renewal chain, sent alerts and links to an external subscription.
 */
const SET_BY_THE_CALLER = [
  "id",
  "name",
  "clientId",
  "userId",
  "organizationId",
  "totalHours",
  "usedHours",
  "remainingHours",
  "hourlyRate",
  "totalValue",
  "purchaseDate",
  "expiryDate",
  "isActive",
  "isArchived",
  "overdraftHours",
  "renewalInterval",
  "renewalRollover",
  "renewalNextAt",
  "renewalBaseHours",
  "renewedFromId",
  "lowBalanceAlertSentAt",
  "expiryAlertSentAt",
  "aluntaMappingId",
  "aluntaInvoiceUuid",
  "createdAt",
  "updatedAt",
];

describe("inheritedCardSettings", () => {
  it("every column on the card is either inherited or set by the caller", () => {
    const inherited = Object.keys(inheritedCardSettings({} as never));
    expect([...inherited, ...SET_BY_THE_CALLER].sort()).toEqual(
      Object.keys(getTableColumns(prepaidPackages)).sort(),
    );
  });
});
