import { afterEach, describe, expect, it, vi } from "vitest";
import { DineroIntegration } from "../dinero";

describe("DineroIntegration.findContactByVat", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** Dinero sammenligner nummeret bogstaveligt, som det er gemt. */
  function stubContact(stored: string) {
    const fetchMock = vi.fn(async (url: string) => {
      const filter = new URL(url).searchParams.get("queryFilter");
      return Response.json({
        Collection:
          filter === `VatNumber eq '${stored}'`
            ? [{ ContactGuid: "c-1", Name: "Kunde ApS", VatNumber: stored }]
            : [],
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it.each(["12345678", "DK12345678"])("finder %s", async (stored) => {
    stubContact(stored);
    const dinero = new DineroIntegration("key", "org");
    const contact = await dinero.findContactByVat("DK 12 34 56 78");
    expect(contact?.vatNumber).toBe(stored);
  });

  it("svarer null, når ingen af formerne findes", async () => {
    const fetchMock = stubContact("87654321");
    const dinero = new DineroIntegration("key", "org");
    expect(await dinero.findContactByVat("12345678")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
