/**
 * An ordinary Danish invoice with 25 % VAT is sent to Billy, Dinero and
 * e-conomic exactly as in 0.42.0. The snapshots were written by running this
 * file against the 0.42.0 router (d0ed9fec1), before credit notes and other
 * VAT were added; every write request, header key and body is compared.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webCaller } from "../ext/__tests__/fixture";
import { AccountingFakes } from "./accounting-fakes";
import { type Seeded, seedInvoice } from "./accounting-seed";

const enabled = process.env.TT_DB_TESTS === "1";

const PROVIDERS = ["billy", "dinero", "economic"] as const;
let fakes: AccountingFakes;

/** All write requests, with the ids that change per run replaced. */
function written(
  provider: (typeof PROVIDERS)[number],
  { client, invoice }: Seeded,
) {
  const text = JSON.stringify(
    fakes.writes(provider).map((r) => ({
      request: `${r.method} ${r.path}`,
      body: r.body,
    })),
  );
  return JSON.parse(
    text
      .replaceAll(client.id, "<client>")
      .replaceAll(invoice.invoiceNumber, "<number>")
      .replace(/(contact|invoice)-[a-z0-9]{6,8}-\d+/g, "<$1>")
      .replace(/"(customerNumber|draftInvoiceNumber)":(\d{3,})/g, '"$1":"<n>"')
      .replace(/invoices\/\d+/g, "invoices/<n>"),
  );
}

function send(
  { acc, invoice }: Seeded,
  provider: (typeof PROVIDERS)[number],
  lineType: "per_entry" | "combined",
): Promise<unknown> {
  const api = webCaller(acc).integrations;
  const input = { invoiceId: invoice.id, lineType };
  if (provider === "billy") {
    return api.exportInvoiceToBilly({
      ...input,
      action: "send",
      contactMessage: "Tak",
    });
  }
  if (provider === "dinero") {
    return api.exportInvoiceToDinero({
      ...input,
      action: "send",
      contactMessage: "Tak",
    });
  }
  return api.exportInvoiceToEconomic({ ...input, autoBook: true });
}

describe.skipIf(!enabled)(
  "an ordinary 25 % invoice is sent as in 0.42.0",
  () => {
    beforeEach(() => {
      fakes = new AccountingFakes();
      vi.stubGlobal("fetch", vi.fn(fakes.fetch));
      for (const level of ["log", "warn", "error"] as const) {
        vi.spyOn(console, level).mockImplementation(() => {});
      }
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    describe.each(PROVIDERS)("%s", (provider) => {
      it.each([
        ["every line", "per_entry", {}],
        ["combined time", "combined", {}],
        ["euro", "per_entry", { currency: "EUR" }],
        ["a new customer", "per_entry", { linked: false }],
      ] as const)("%s", async (_name, lineType, options) => {
        const seeded = await seedInvoice(fakes, options);
        await send(seeded, provider, lineType);
        expect(written(provider, seeded)).toMatchSnapshot();
      });
    });
  },
);
