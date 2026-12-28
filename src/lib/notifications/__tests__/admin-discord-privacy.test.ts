import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Discord is outside the account deletion, so its messages carry the event and
// a link to the admin page, never a name, an address or what a person wrote.
vi.mock("@/lib/db", () => ({
  db: {
    query: {
      adminSettings: {
        findMany: async () => [
          {
            id: "discord_webhook_url",
            value: "https://discord.com/api/webhooks/1/token",
          },
          { id: "notification_email", value: "admin@firma.dk" },
        ],
      },
    },
  },
}));
const sendMail = vi.fn(async (_params: Record<string, unknown>) => {});
vi.mock("@/lib/email/admin-notifications", () => ({
  sendAdminNotificationEmail: (params: Record<string, unknown>) =>
    sendMail(params),
}));
vi.mock("@/lib/email/recipient-locale", () => ({
  getRecipientLocale: vi.fn(async () => "da"),
}));

import { type AdminEventType, notifyAdmin } from "@/lib/notifications/admin";

const fetchMock = vi.fn(
  async (_url: string, _init: RequestInit) => new Response(null),
);
const posted = () => String(fetchMock.mock.calls[0][1].body);

beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const person = {
  userName: "Karen Kunde",
  userEmail: "karen@kundefirma.dk",
  userId: "user-9",
};

describe("admin messages to Discord", () => {
  it.each<AdminEventType>([
    "signup",
    "subscription_cancelled",
    "user_flagged",
    "churn_risk",
    "support_ticket",
    "feedback_received",
    "beta_tester_signup",
  ])("%s has no personal data", async (event) => {
    await notifyAdmin(event, {
      ...person,
      reason: "Karen skrev: ring til mig",
    });
    expect(posted()).not.toMatch(/karen|kundefirma|ring til mig/i);
    expect(posted()).toContain("/admin");
  });

  it("links to the user, or to the page the event belongs to", async () => {
    await notifyAdmin("signup", person);
    expect(posted()).toContain("/admin/users/user-9");
    fetchMock.mockClear();
    await notifyAdmin("feedback_received", person);
    expect(posted()).toContain("/admin/feedback");
  });

  it("keeps the technical reason, without addresses", async () => {
    await notifyAdmin("seat_drift", {
      reason: "Over-seat for org org-1 (karen@kundefirma.dk): 5 > 3",
    });
    expect(posted()).toContain("Over-seat for org org-1");
    expect(posted()).not.toContain("karen@");
  });

  it("keeps the subscription ids when Stripe and TimeWren disagree", async () => {
    await notifyAdmin("subscription_mismatch", {
      reason: "1 betaler uden adgang (sub_1SgX2kAbCdEfGh123456)",
    });
    expect(posted()).toContain("sub_1SgX2kAbCdEfGh123456");
  });

  it("still names the user in the admin mail", async () => {
    await notifyAdmin("signup", person);
    expect(sendMail.mock.calls[0][0]).toMatchObject(person);
  });

  it("says whether the message was sent, and never throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const send = () => notifyAdmin("webhook_rejected", { reason: "test" });

    await expect(send()).resolves.toBe(true);
    fetchMock.mockResolvedValueOnce(new Response("down", { status: 503 }));
    await expect(send()).resolves.toBe(false);
    fetchMock.mockRejectedValueOnce(new Error("no connection"));
    await expect(send()).resolves.toBe(false);
    await expect(send()).resolves.toBe(true);
  });

  it("says no when only the mail failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    sendMail.mockRejectedValueOnce(new Error("down"));
    await expect(notifyAdmin("signup", person)).resolves.toBe(false);
  });
});
