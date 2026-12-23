import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  sub: null as Record<string, unknown> | null,
  prefs: undefined as { dripEmails: boolean } | undefined,
  sentFirst: [] as unknown[],
  billingMails: [] as { emailType: string; sentAt: Date }[],
  role: "owner",
  emailVerified: true,
  suppressed: false,
  help: vi.fn(async () => {}),
  reminder: vi.fn(async () => {}),
}));

vi.mock("@/lib/db", () => ({
  db: {
    query: {
      users: {
        findFirst: async () => ({
          id: "u1",
          email: "kunde@firma.dk",
          name: "Kim",
          emailVerified: state.emailVerified,
        }),
      },
      subscriptions: { findFirst: async () => state.sub },
      emailPreferences: { findFirst: async () => state.prefs },
      sentEmails: {
        findFirst: async () => state.sentFirst.shift(),
        findMany: async () => state.billingMails,
      },
      members: { findFirst: async () => ({ role: state.role }) },
    },
  },
}));
vi.mock("@/lib/email/drip", () => ({ sendDripNeedHelpEmail: state.help }));
vi.mock("@/lib/email/billing", () => ({
  sendPaymentReminderEmail: state.reminder,
}));
vi.mock("@/lib/email/logger", () => ({
  isRecipientSuppressed: async () => state.suppressed,
}));
vi.mock("@/lib/email/test-recipient", () => ({
  isTestEmailRecipient: async () => false,
}));
vi.mock("@/lib/email/transport", () => ({ isMailAvailable: () => true }));

import { sendChurnPlaybookMail } from "./churn-playbook-mail";
import { CHURN_PLAYBOOKS } from "./churn-playbooks";
import type { ChurnRiskUser } from "./churn-risk";

// 09:30 dansk tid
const now = new Date("2026-12-22T08:30:00Z");
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
const risk = { userId: "u1" } as ChurnRiskUser;
const run = (key: string) => {
  const playbook = CHURN_PLAYBOOKS.find((p) => p.key === key);
  if (!playbook) throw new Error(key);
  return sendChurnPlaybookMail(playbook, risk, now);
};

beforeEach(() => {
  state.sub = null;
  state.prefs = undefined;
  state.sentFirst = [];
  state.billingMails = [];
  state.role = "owner";
  state.emailVerified = true;
  state.suppressed = false;
  state.help.mockClear();
  state.reminder.mockClear();
  vi.stubEnv("CHURN_PLAYBOOK_EMAILS", "trial_stalling, past_due_inactive");
  vi.stubEnv("ONBOARDING_BOOKING_URL", "https://book.example.com/15");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.com");
});
afterEach(() => vi.unstubAllEnvs());

describe("trial_stalling-mail", () => {
  beforeEach(() => {
    state.sub = { status: "trialing", trialEndsAt: daysAgo(-5) };
  });

  it("sender hjælp-mailen med bookinglinket", async () => {
    expect(await run("trial_stalling")).toBe(true);
    expect(state.help).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "kunde@firma.dk",
        bookingUrl: "https://book.example.com/15",
      }),
    );
  });

  it.each([
    ["ikke slået til", "CHURN_PLAYBOOK_EMAILS", ""],
    ["uden bookinglink", "ONBOARDING_BOOKING_URL", ""],
    ["usikkert link", "ONBOARDING_BOOKING_URL", "http://book.example.com"],
  ])("sender intet: %s", async (_name, env, value) => {
    vi.stubEnv(env, value);
    expect(await run("trial_stalling")).toBe(false);
    expect(state.help).not.toHaveBeenCalled();
  });

  it.each([
    ["opsagt til periodens udløb", { cancelAtPeriodEnd: true }],
    ["opsagt", { canceledAt: daysAgo(1) }],
    ["udløbet prøve", { trialEndsAt: daysAgo(1) }],
  ])("sender intet: %s", async (_name, fields) => {
    state.sub = { ...state.sub, ...fields };
    expect(await run("trial_stalling")).toBe(false);
    expect(state.help).not.toHaveBeenCalled();
  });

  it("sender intet til en ubekræftet adresse", async () => {
    state.emailVerified = false;
    expect(await run("trial_stalling")).toBe(false);
    expect(state.help).not.toHaveBeenCalled();
  });

  it("melder ikke sendt ved bounce eller klage", async () => {
    state.suppressed = true;
    expect(await run("trial_stalling")).toBe(false);
    expect(state.help).not.toHaveBeenCalled();
  });

  it("respekterer afmelding", async () => {
    state.prefs = { dripEmails: false };
    expect(await run("trial_stalling")).toBe(false);
  });

  it("sender kun én gang og holder drip-pausen", async () => {
    state.sentFirst = [{ id: "før" }];
    expect(await run("trial_stalling")).toBe(false);
    state.sentFirst = [undefined, { id: "drip i går" }];
    expect(await run("trial_stalling")).toBe(false);
    expect(state.help).not.toHaveBeenCalled();
  });

  it("sender ikke ved køb i appen", async () => {
    state.sub = { ...state.sub, storeProvider: "apple", storeStatus: "active" };
    expect(await run("trial_stalling")).toBe(false);
  });
});

describe("past_due_inactive-mail", () => {
  beforeEach(() => {
    state.sub = {
      status: "past_due",
      pastDueSince: daysAgo(20),
      organizationId: "o1",
    };
    state.billingMails = [{ emailType: "dunning_urgent", sentAt: daysAgo(13) }];
  });

  it("sender kortmailen efter dunning", async () => {
    expect(await run("past_due_inactive")).toBe(true);
    expect(state.reminder).toHaveBeenCalledWith(
      expect.objectContaining({
        urgency: "cardUpdate",
        daysOverdue: 20,
        billingPortalUrl:
          "https://app.example.com/dashboard/settings/subscription",
      }),
    );
  });

  it.each([
    ["til periodens udløb", { cancelAtPeriodEnd: true }],
    ["med dato", { canceledAt: daysAgo(1) }],
  ])("sender intet til en opsagt kunde (%s)", async (_name, fields) => {
    state.sub = { ...state.sub, ...fields };
    expect(await run("past_due_inactive")).toBe(false);
    expect(state.reminder).not.toHaveBeenCalled();
  });

  it("venter, mens dunning kører", async () => {
    state.sub = { ...state.sub, pastDueSince: daysAgo(8) };
    expect(await run("past_due_inactive")).toBe(false);
  });

  it.each([
    ["dunning_urgent", 2],
    ["churn_card_update", 9],
  ])("sender intet efter %s for %i dage siden", async (emailType, days) => {
    state.billingMails = [{ emailType, sentAt: daysAgo(days) }];
    expect(await run("past_due_inactive")).toBe(false);
  });

  it("skriver ikke til et menigt medlem", async () => {
    state.role = "member";
    expect(await run("past_due_inactive")).toBe(false);
  });
});

describe("high_risk_paying", () => {
  it("har ingen kundemail", async () => {
    vi.stubEnv("CHURN_PLAYBOOK_EMAILS", "high_risk_paying");
    expect(await run("high_risk_paying")).toBe(false);
  });
});
