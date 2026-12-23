import { afterEach, describe, expect, it, vi } from "vitest";
import { EconomicIntegration } from "../economic";

const customers = Array.from({ length: 2300 }, (_, i) => ({
  customerNumber: i + 1,
  name: `Kunde ${i + 1}`,
  ...(i + 1 === 2200 ? { vatNumber: "DK12345678" } : {}),
}));

/** Pages and filters as restapi.e-conomic.com does. */
function fakeEconomic() {
  return vi.fn(async (input: string) => {
    const { searchParams } = new URL(input);
    const size = Number(searchParams.get("pagesize"));
    const skip = Number(searchParams.get("skippages") ?? 0);
    const conditions = searchParams.get("filter")?.split("$or:");
    const rows = customers.filter(
      (c) =>
        !conditions ||
        conditions.some((condition) => {
          const [field, value] = condition.split("$eq:");
          return (c as Record<string, unknown>)[field] === value;
        }),
    );
    return Response.json({
      collection: rows.slice(skip * size, (skip + 1) * size),
      pagination: {},
    });
  });
}

describe("e-conomic customers", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads every page", async () => {
    vi.stubGlobal("fetch", fakeEconomic());
    const all = await new EconomicIntegration("a", "b").getAllCustomers();
    expect(all).toHaveLength(2300);
  });

  it("finds a customer by CVR number beyond the first page, with one call", async () => {
    const fetchMock = fakeEconomic();
    vi.stubGlobal("fetch", fetchMock);
    const client = new EconomicIntegration("a", "b");
    expect(
      (await client.findCustomerByCvr("12 34 56 78"))?.customerNumber,
    ).toBe(2200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await client.findCustomerByCvr("87654321")).toBeNull();
  });
});
