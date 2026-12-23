import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: (req: Request) => unknown) =>
    handler,
}));

const state = vi.hoisted(() => ({
  risk: 0,
  notified: 0,
  users: [] as Record<string, unknown>[],
  reasons: [] as string[],
  mail: vi.fn(async () => true),
  recent: undefined as { id: string } | undefined,
  inserted: 0,
}));

vi.mock("@/lib/db", () => ({
  db: {
    query: { churnPlaybookRuns: { findFirst: async () => state.recent } },
    insert: () => ({
      values: async () => {
        state.inserted++;
      },
    }),
  },
}));
vi.mock("@/lib/admin/churn-playbook-mail", () => ({
  sendChurnPlaybookMail: state.mail,
}));
vi.mock("@/lib/admin/churn-risk", () => ({
  calculateChurnRisk: vi.fn(async () => {
    state.risk++;
    return state.users;
  }),
}));
vi.mock("@/lib/notifications/admin", () => ({
  notifyAdmin: vi.fn(async (_type: string, data: { reason: string }) => {
    state.notified++;
    state.reasons.push(data.reason);
  }),
}));

import { GET } from "./route";

type Result = { itemsProcessed: number; metadata?: Record<string, unknown> };
const run = () =>
  (GET as unknown as (r: Request) => Promise<Result>)(
    new Request("http://localhost/api/cron/churn-playbooks"),
  );

const stalling = {
  userId: "u1",
  name: "Kim",
  email: "kim@firma.dk",
  riskScore: 70,
  riskLevel: "low",
  reasons: [],
  daysSinceLastEntry: 9,
  subscriptionStatus: "trialing",
  trialEndsAt: null,
};

describe("churn-playbooks cron", () => {
  beforeEach(() => {
    state.risk = 0;
    state.notified = 0;
    state.users = [];
    state.reasons = [];
    state.recent = undefined;
    state.inserted = 0;
    state.mail.mockReset().mockResolvedValue(true);
    vi.stubEnv("ALUNTA_API_KEY", "");
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    vi.stubEnv("STORE_BILLING_ENABLED", "");
    vi.stubEnv("CHURN_PLAYBOOKS_DISABLED", "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("er en no-op uden betalingsudbyder: ingen risikoberegning, ingen beskeder", async () => {
    const res = await run();
    expect(res.itemsProcessed).toBe(0);
    expect(res.metadata).toEqual({ skipped: "billing-disabled" });
    expect(state.risk).toBe(0);
    expect(state.notified).toBe(0);
  });

  it("kører som i dag med en betalingsudbyder (Cloud-env)", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
    const res = await run();
    expect(state.risk).toBe(1);
    expect(res.metadata).toMatchObject({ atRiskUsers: 0 });
  });

  it("kill-switchen virker stadig med Cloud-env", async () => {
    vi.stubEnv("ALUNTA_API_KEY", "cloud-key");
    vi.stubEnv("CHURN_PLAYBOOKS_DISABLED", "1");
    const res = await run();
    expect(res.metadata).toEqual({ disabled: true });
    expect(state.risk).toBe(0);
  });

  it("sender stadig Discord-pinget, når kundemailen fejler", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
    state.users = [stalling];
    state.mail.mockRejectedValueOnce(new Error("resend nede"));
    const res = await run();
    expect(state.notified).toBe(1);
    expect(state.reasons[0]).toContain("Mailen til kunden fejlede.");
    expect(res.metadata).toMatchObject({ mailed: 0, mailFailed: 1 });
  });

  it("prøver den udsatte mail igen i cooldown og pinger, når den er sendt", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
    state.users = [stalling];
    state.recent = { id: "i går" };
    const res = await run();
    expect(state.mail).toHaveBeenCalledOnce();
    expect(state.reasons[0]).toContain("Mail er sendt til kunden.");
    expect(state.inserted).toBe(0);
    expect(res.metadata).toMatchObject({ mailed: 1, skippedCooldown: 1 });
    expect(res.itemsProcessed).toBe(0);
  });

  it.each([
    ["ikke skal sendes", () => state.mail.mockResolvedValue(false)],
    ["fejler", () => state.mail.mockRejectedValue(new Error("nede"))],
  ])("pinger ikke i cooldown, når mailen %s", async (_name, arrange) => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
    state.users = [stalling];
    state.recent = { id: "i går" };
    arrange();
    await run();
    expect(state.notified).toBe(0);
    expect(state.inserted).toBe(0);
  });
});
