/**
 * Kreditnotaer eksporteres ikke som negative fakturaer: alle tre
 * regnskabseksporter afviser dem, før der sendes noget til udbyderen.
 */

import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { clients, invoices, users } from "@/lib/db/schema";
import { encrypt } from "@/lib/utils/encryption";
import { seedAccount, webCaller } from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";
process.env.ENCRYPTION_KEY ??= "a".repeat(64);

describe.skipIf(!enabled)("eksport af en kreditnota", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(["billy", "dinero", "economic"] as const)(
    "%s: afvises uden kald til udbyderen",
    async (provider) => {
      const acc = await seedAccount();
      await db
        .update(users)
        .set({
          billyApiKey: encrypt("billy-test-key"),
          dineroApiKey: encrypt("dinero-access"),
          dineroRefreshToken: encrypt("dinero-refresh"),
          dineroTokenExpiry: new Date(Date.now() + 86_400_000),
          dineroOrganizationId: "123",
          economicAppSecretToken: encrypt("secret"),
          economicAgreementGrantToken: encrypt("grant"),
          economicDefaultPaymentTermsNumber: 1,
        } as never)
        .where(eq(users.id, acc.userId));
      const [client] = await db
        .insert(clients)
        .values({
          userId: acc.userId,
          organizationId: acc.orgId,
          name: "Kreditkunde ApS",
          billyId: "contact-1",
          dineroId: "contact-1",
          economicCustomerNumber: 7,
        } as never)
        .returning();
      const [note] = await db
        .insert(invoices)
        .values({
          invoiceNumber: `K-${acc.userId}`,
          clientId: client.id,
          userId: acc.userId,
          organizationId: acc.orgId,
          amount: "-7000",
          status: "paid",
          kind: "credit_note",
          issueDate: new Date("2026-11-01"),
        } as never)
        .returning();
      const fetchSpy = vi.fn(async () => new Response("{}", { status: 404 }));
      vi.stubGlobal("fetch", fetchSpy);
      vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.spyOn(console, "error").mockImplementation(() => {});

      const api = webCaller(acc).integrations;
      const input = { invoiceId: note.id };
      const run =
        provider === "billy"
          ? api.exportInvoiceToBilly(input)
          : provider === "dinero"
            ? api.exportInvoiceToDinero({ ...input, accountNumber: 1000 })
            : api.exportInvoiceToEconomic(input);
      await expect(run).rejects.toThrow(/[Kk]reditnota/);
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );
});
