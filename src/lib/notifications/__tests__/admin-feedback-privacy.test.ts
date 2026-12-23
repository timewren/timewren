import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  db: { query: { adminSettings: { findMany: async () => [] } } },
}));
vi.mock("@/lib/email/recipient-locale", () => ({
  getRecipientLocale: async () => "da",
}));
vi.mock("@/lib/email/admin-notifications", () => ({
  sendAdminNotificationEmail: vi.fn(),
}));

const { notifyAdmin } = await import("@/lib/notifications/admin");

describe("Discord-payload for feedback", () => {
  const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
  beforeEach(() => {
    vi.stubEnv(
      "ADMIN_DISCORD_WEBHOOK_URL",
      "https://discord.com/api/webhooks/1/x",
    );
    vi.stubGlobal("fetch", fetchMock);
  });

  it("indeholder hverken navn, mail eller beskedtekst", async () => {
    await notifyAdmin("feedback_received", {
      userName: "Karen Testesen",
      userEmail: "karen@firma.dk",
      reason: "Kunden Hansen",
      reportNumber: "1a2b3c4d",
      appVersion: "1.0.0",
      link: "https://app.timetrack.dk/admin/feedback?report=1a2b3c4d",
    });

    const body = String(
      (fetchMock.mock.calls[0] as unknown[])[1] &&
        (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body,
    );
    expect(body).toContain("1a2b3c4d");
    expect(body).not.toMatch(/Testesen|karen@|Hansen/);
  });
});
