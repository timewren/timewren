/** Customers imported from e-conomic, without duplicates of our own clients. */
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { clients } from "@/lib/db/schema";
import { webCaller } from "../ext/__tests__/fixture";
import { AccountingFakes, type Row } from "./accounting-fakes";
import { type Seeded, seedInvoice } from "./accounting-seed";

const enabled = process.env.TT_DB_TESTS === "1";
let fakes: AccountingFakes;
let seeded: Seeded;

const customer = (customerNumber: number, extra: Row = {}): Row => ({
  customerNumber,
  name: `Kunde ${customerNumber}`,
  vatZone: { vatZoneNumber: 1 },
  ...extra,
});
const run = (...customerNumbers: number[]) =>
  webCaller(seeded.acc).integrations.syncEconomicToTimeTrack({
    customerNumbers,
  });
const names = async () =>
  (
    await db
      .select()
      .from(clients)
      .where(eq(clients.organizationId, seeded.acc.orgId))
  )
    .map((c) => c.name)
    .sort();

describe.skipIf(!enabled)("e-conomic customer import", () => {
  // The organisation has "Kunde ApS": customer 42, CVR 12345678.
  beforeEach(async () => {
    fakes = new AccountingFakes();
    vi.stubGlobal("fetch", vi.fn(fakes.fetch));
    seeded = await seedInvoice(fakes);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("imports a new customer once, also when it is chosen again", async () => {
    fakes.economic.customers.push(
      customer(50, { corporateIdentificationNumber: "87654321" }),
    );
    expect(await run(50)).toEqual({ imported: 1, skipped: 0, total: 1 });
    expect(await run(50)).toEqual({ imported: 0, skipped: 1, total: 1 });
    expect(await names()).toEqual(["Kunde 50", "Kunde ApS"]);
  });

  it("skips a customer that is linked to a client", async () => {
    await db
      .update(clients)
      .set({ cvrNumber: null })
      .where(eq(clients.id, seeded.client.id));
    expect(await run(42)).toEqual({ imported: 0, skipped: 1, total: 1 });
    expect(await names()).toEqual(["Kunde ApS"]);
  });

  it.each([
    ["CVR number", { corporateIdentificationNumber: "12 34 56 78" }],
    ["VAT number", { vatNumber: "12345678" }],
  ])("skips a customer with a client's %s", async (_name, extra) => {
    fakes.economic.customers.push(customer(51, extra));
    expect(await run(51)).toEqual({ imported: 0, skipped: 1, total: 1 });
    expect(await names()).toEqual(["Kunde ApS"]);
    // The list shows the same before anything is chosen.
    const list = await webCaller(
      seeded.acc,
    ).integrations.importEconomicCustomers();
    expect(
      list.customers.find((c) => c.customerNumber === 51)?.alreadyImported,
    ).toBe(true);
  });

  it("imports one of two chosen customers with the same number", async () => {
    fakes.economic.customers.push(
      customer(52, { corporateIdentificationNumber: "87654321" }),
      customer(53, { corporateIdentificationNumber: "8765 4321" }),
    );
    expect(await run(52, 53)).toEqual({ imported: 1, skipped: 1, total: 2 });
    expect(await names()).toEqual(["Kunde 52", "Kunde ApS"]);
  });

  it("imports customers without a number, whatever they are called", async () => {
    fakes.economic.customers.push(customer(54, { name: "Kunde ApS" }));
    fakes.economic.customers.push(customer(55, { name: "Kunde ApS" }));
    expect(await run(54, 55)).toEqual({ imported: 2, skipped: 0, total: 2 });
  });

  it("does not look at another organisation's clients", async () => {
    const other = seeded;
    seeded = await seedInvoice(fakes, { linked: false, cvrNumber: "11111111" });
    expect(other.acc.orgId).not.toBe(seeded.acc.orgId);
    expect(await run(42)).toEqual({ imported: 1, skipped: 0, total: 1 });
  });
});
