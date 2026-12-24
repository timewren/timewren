import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BaseIntegration, IntegrationError, isRateLimited } from "../base";
import { BillyIntegration } from "../billy";
import { DineroIntegration } from "../dinero";
import { EconomicIntegration } from "../economic";

class TestIntegration extends BaseIntegration {
  protected integrationName = "Test";
  waits: number[] = [];

  protected async delay(ms: number) {
    this.waits.push(ms);
  }
  testConnection() {
    return Promise.resolve("active" as const);
  }
  get(url = "https://example.test/x") {
    return this.fetchWithRetry(url, {}, async () => "ok");
  }
}

const json = (body: unknown, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers });

function stubFetch(...responses: (() => Response)[]) {
  let i = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => responses[Math.min(i++, responses.length - 1)]()),
  );
}

let logged: string[] = [];
beforeEach(() => {
  logged = [];
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => {
      logged.push(
        args.map((a) => (a instanceof Error ? a.message : String(a))).join(" "),
      );
    });
  }
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("Retry-After", () => {
  const limited = (value: string) => () =>
    json({}, 429, { "Retry-After": value });

  it("venter højst 30 sekunder", async () => {
    stubFetch(limited("3600"), () => json({}));
    const client = new TestIntegration();
    await client.get();
    expect(client.waits).toEqual([30_000]);
  });

  it("følger en kort ventetid, også som dato", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-01T10:00:00Z") });
    stubFetch(limited("5"), limited("Tue, 01 Dec 2026 10:00:12 GMT"), () =>
      json({}),
    );
    const client = new TestIntegration();
    await client.get();
    expect(client.waits).toEqual([5_000, 12_000]);
  });

  it("en dato i fortiden giver ingen negativ ventetid", async () => {
    stubFetch(limited("Tue, 01 Dec 2020 10:00:00 GMT"), () => json({}));
    const client = new TestIntegration();
    await client.get();
    expect(client.waits[0]).toBeGreaterThanOrEqual(0);
  });

  it("er kvoten stadig brugt efter forsøgene, kan kalderen kende den fejl", async () => {
    stubFetch(limited("1"));
    const error = await new TestIntegration().get().catch((e) => e);
    expect(isRateLimited(error)).toBe(true);
    expect(isRateLimited(new Error("x"))).toBe(false);
  });
});

describe("fejl fra udbyderen", () => {
  it("er en Error med udbyderens egen besked og kode", async () => {
    stubFetch(() => json({ message: "Konto 1000 findes ikke" }, 422));
    const error = await new EconomicIntegration("a", "b")
      .getCustomers()
      .catch((e) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(IntegrationError);
    expect(error).toMatchObject({
      message: "Konto 1000 findes ikke",
      code: "HTTP_422",
      statusCode: 422,
      retryable: false,
    });
  });
});

describe("log uden persondata", () => {
  const person = {
    name: "Karen Kunde",
    email: "karen@kunde.test",
    street: "Kundevej 7",
  };
  const contact = { ...person, countryKey: "DK" };
  const secrets = /Karen|karen@|Kundevej|12345678/;

  it("skriver handling og id, når kontakter og fakturaer oprettes", async () => {
    stubFetch(() => json({ contacts: [{ id: "b-1", ...person }] }));
    const billy = new BillyIntegration("key");
    await billy.createContact(person as never);
    await billy.updateContact("b-1", person as never);
    stubFetch(() => json({ invoices: [{ id: "i-1", contact: person }] }));
    await billy.createInvoice({} as never);
    await billy.approveInvoice("i-1");
    stubFetch(() => json({ Guid: "d-1", ...person }));
    const dinero = new DineroIntegration("key", "org");
    await dinero.createContact(contact as never);
    await dinero.createInvoice(person as never);

    expect(logged.join("\n")).not.toMatch(secrets);
    expect(logged.join("\n")).toContain("createContact: b-1");
    expect(logged.join("\n")).toContain("createInvoice: d-1");
  });

  it("skriver heller ikke fejlsvar, søgetekst eller uventede svar", async () => {
    stubFetch(() => json({ message: "karen@kunde.test findes allerede" }, 422));
    const dinero = new DineroIntegration("key", "org");
    await dinero.createContact(contact as never).catch(() => {});
    await dinero.findContactByVat("12345678").catch(() => {});
    stubFetch(() => json({ uventet: person }));
    const error = await new BillyIntegration("key")
      .createContact(person as never)
      .catch((e) => e);

    expect(logged.join("\n")).not.toMatch(secrets);
    expect(error.message).toContain("uventet");
    expect(error.message).not.toMatch(secrets);
  });
});
