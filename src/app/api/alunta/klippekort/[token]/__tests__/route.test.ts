import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  tx: undefined as unknown,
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
      webhookEvents: { findFirst: vi.fn(async () => undefined) },
      aluntaPlanMappings: {
        findFirst: vi.fn(async () => ({
          id: "map_1",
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
      throw new Error("ikke mocket");
    }),
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: () => ({ returning: async () => [{ id: "c" }] }),
      }),
    }),
    update: () => ({ set: () => ({ where: async () => undefined }) }),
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
