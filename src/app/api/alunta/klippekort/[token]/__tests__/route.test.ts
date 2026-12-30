import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  tx: undefined as unknown,
  // Fejlen, når kortet oprettes
  txCode: undefined as string | undefined,
  // En anden levering har taget beskeden, og den har denne status
  taken: undefined as string | undefined,
  recorded: [] as Record<string, unknown>[],
  prefs: undefined as Record<string, boolean> | undefined,
}));

const token = {
  id: "tok_1",
  userId: "user_1",
  organizationId: null,
  isActive: true,
};

vi.mock("@/lib/db", () => ({
  db: {
    query: {
      aluntaKlippekortTokens: { findFirst: vi.fn(async () => token) },
      webhookEvents: {
        findFirst: async () => h.taken && { status: h.taken },
      },
      aluntaPlanMappings: {
        findFirst: vi.fn(async () => ({
          id: "map_1",
          isActive: true,
          clientId: "client_mapped",
          hoursPerPeriod: "10",
          hourlyRate: "800",
          client: { id: "client_mapped", name: "Mappet Kunde ApS" },
        })),
      },
      prepaidPackages: { findFirst: vi.fn(async () => undefined) },
      users: {
        findFirst: async () => ({ email: "ejer@example.com", name: "Ejer" }),
      },
      emailPreferences: { findFirst: async () => h.prefs },
      clients: {
        findFirst: vi.fn(async () => ({
          id: "client_cvr",
          name: "Testkunde ApS",
        })),
      },
    },
    // Pakke-oprettelsen er ikke i fokus her; fejlen fanges af handleren.
    transaction: vi.fn(async () => {
      if (h.tx) return h.tx;
      throw Object.assign(new Error("ikke mocket"), { code: h.txCode });
    }),
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: () => ({
          returning: async () => (h.taken ? [] : [{ id: "c" }]),
        }),
      }),
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          h.recorded.push(values);
        },
      }),
    }),
  },
}));
vi.mock("@/lib/utils/sentry", () => ({ captureRouteError: vi.fn() }));
vi.mock("@/lib/email/alunta-klippekort", () => ({
  sendAluntaKlippekortCreatedEmail: vi.fn(),
}));

vi.mock("@/lib/email/recipient-locale", () => ({
  getRecipientLocale: async () => "da",
}));

import { sendAluntaKlippekortCreatedEmail } from "@/lib/email/alunta-klippekort";
import { POST } from "../route";

const payload = {
  event: "invoice.created",
  timestamp: "2026-11-10T10:00:00Z",
  data: {
    plan: { uuid: "plan_1", name: "10 timer" },
    invoice: { uuid: "inv_1", status: "paid" },
    customer: {
      uuid: "cust_1",
      reg_number: "12345678",
      name: "Testkunde ApS",
      email: "anna@example.com",
    },
  },
};

describe("POST /api/alunta/klippekort/[token]", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("logger hverken payload-data, CVR eller kundenavn", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await POST(
      new Request("http://localhost/api/alunta/klippekort/abc", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
      { params: Promise.resolve({ token: "abc" }) },
    );
    // Fejlen (transaktionen er ikke mocket) kan prøves igen.
    expect(res.status).toBe(500);

    const logged = JSON.stringify([...warn.mock.calls, ...error.mock.calls]);
    expect(logged).toContain("CVR match");
    expect(logged).not.toContain("Testkunde ApS");
    expect(logged).not.toContain("12345678");
    expect(logged).not.toContain("anna@example.com");
  });

  const deliver = async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.recorded = [];
    const res = await POST(
      new Request("http://localhost/api/alunta/klippekort/abc", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
      { params: Promise.resolve({ token: "abc" }) },
    );
    return res.status;
  };

  it.each([
    ["forbindelsen brast", "CONNECTION_CLOSED"],
    ["en samtidig levering oprettede kortet", "23505"],
    ["ukendt", undefined],
  ])("en fejl leveres igen: %s", async (_name, code) => {
    h.txCode = code;
    expect(await deliver()).toBe(500);
    expect(h.recorded).toEqual([expect.objectContaining({ status: "error" })]);
  });

  it.each([
    ["processing", 503],
    ["error", 503],
    ["success", 200],
    ["needs_review", 200],
  ])("en anden levering tog beskeden: %s", async (taken, status) => {
    h.taken = taken;
    expect(await deliver()).toBe(status);
    h.taken = undefined;
    expect(h.recorded).toEqual([]);
  });

  const allOff = {
    weeklyReport: false,
    monthlyReport: false,
    unbilledReminder: false,
    tipsAndTricks: false,
    productUpdates: false,
  };
  it.each([
    ["ingen valg gemt", undefined, 1],
    ["kun nyheder er fra", { productUpdates: false }, 1],
    ["alt afmeldt via linket", allOff, 0],
    [
      "afmeldt, men én rapport slået til igen",
      { ...allOff, weeklyReport: true },
      1,
    ],
  ])("mail om nyt klippekort, %s", async (_name, prefs, times) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(sendAluntaKlippekortCreatedEmail).mockClear();
    h.tx = { id: "pkg_1", totalHours: "10" };
    h.prefs = prefs;
    await POST(
      new Request("http://localhost/api/alunta/klippekort/abc", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
      { params: Promise.resolve({ token: "abc" }) },
    );
    h.tx = undefined;
    expect(sendAluntaKlippekortCreatedEmail).toHaveBeenCalledTimes(times);
  });
});
