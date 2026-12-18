import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminDigestEmailProps } from "@/components/email/AdminDigestEmail";

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  render: vi.fn(),
  locale: "da",
}));
vi.mock("@/lib/email/recipient-locale", () => ({
  getRecipientLocale: async () => mocks.locale,
}));
vi.mock("@/lib/resend", () => ({
  DEFAULT_FROM_EMAIL: "test@example.invalid",
  resend: { emails: { send: mocks.send } },
}));
vi.mock("../render-email", () => ({ renderEmail: mocks.render }));

import { type AdminDigestStats, sendAdminDigest } from "../admin-digest";

const stats: AdminDigestStats = {
  newSignups: 0,
  newSignupsLabels: [],
  activeSubscriptions: 0,
  trialsEndingSoon: 0,
  pastDuePayments: 0,
  paymentFailures: 0,
  webhookErrors: 0,
  flaggedUsers: 0,
  openTickets: 0,
  prepaidIntegrityOrphans: 0,
  mrrActual: 0,
  mrrChangePercent: null,
  billingEnabled: true,
  weekRange: { start: new Date("2026-10-26"), end: new Date("2026-11-02") },
  cancellations: [],
  pauseRequests: [],
};

describe("admin digest prepaid integrity alerts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.locale = "da";
    mocks.render.mockResolvedValue({ html: "test", text: "test" });
  });

  it.each([0, 3])(
    "shows an alert only for a positive orphan count (%i)",
    async (count) => {
      await sendAdminDigest({
        to: ["admin@example.invalid"],
        stats: { ...stats, prepaidIntegrityOrphans: count },
        appUrl: "http://localhost:3000",
      });
      const element = mocks.render.mock
        .calls[0][0] as ReactElement<AdminDigestEmailProps>;
      expect(element.props.alerts).toEqual(
        count > 0
          ? [
              "3 klippekort-tidsposter uden forbrugsrække. Kræver manuel undersøgelse.",
            ]
          : [],
      );
      expect(mocks.send).toHaveBeenCalledOnce();
    },
  );

  it("translates the alert for an English recipient", async () => {
    mocks.locale = "en";
    await sendAdminDigest({
      to: ["admin@example.invalid"],
      stats: { ...stats, prepaidIntegrityOrphans: 2 },
      appUrl: "http://localhost:3000",
    });
    const element = mocks.render.mock
      .calls[0][0] as ReactElement<AdminDigestEmailProps>;
    expect(element.props.alerts).toEqual([
      "2 prepaid time entries without a usage row. Needs manual review.",
    ]);
  });
});

describe("admin digest: opsigelser og pause (#1292)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.locale = "da";
    mocks.render.mockResolvedValue({ html: "test", text: "test" });
  });

  const props = async (over: Partial<AdminDigestStats>) => {
    await sendAdminDigest({
      to: ["admin@example.invalid"],
      stats: { ...stats, ...over },
      appUrl: "http://localhost:3000",
    });
    return (
      mocks.render.mock.calls[0][0] as ReactElement<AdminDigestEmailProps>
    ).props;
  };

  it("årsager pr. antal, fritekst og pause-anmodninger", async () => {
    const p = await props({
      cancellations: [
        { reason: "unused", feedback: null, label: "a@x.test" },
        { reason: "too_expensive", feedback: "For dyrt", label: "b@x.test" },
        { reason: "unused", feedback: null, label: "c@x.test" },
      ],
      pauseRequests: [{ label: "d@x.test", months: 2 }],
    });
    expect(p.cancellations).toEqual({
      total: 3,
      reasons: [
        { label: "Jeg bruger det ikke nok", value: "2" },
        { label: "Det er for dyrt", value: "1" },
      ],
      comments: [{ label: "b@x.test", value: "For dyrt" }],
    });
    expect(p.pauseRequests).toEqual([
      { label: "d@x.test", value: "2 måneder" },
    ]);
  });

  it("counts all 51 entries but only includes the latest 50 details", async () => {
    const p = await props({
      cancellations: Array.from({ length: 51 }, (_, i) => ({
        label: String(i),
        feedback: "text",
        reason: i === 50 ? "other" : "unused",
      })),
      pauseRequests: Array.from({ length: 51 }, (_, i) => ({
        label: String(i),
        months: 1,
      })),
    });
    expect(p.cancellations?.total).toBe(51);
    expect(p.cancellations?.reasons.map((r) => r.value)).toEqual(["50", "1"]);
    expect(p.cancellations?.comments).toHaveLength(50);
    expect(p.pauseRequestCount).toBe(51);
    expect(p.pauseRequests).toHaveLength(50);
  });

  it("engelsk modtager får engelske årsager", async () => {
    mocks.locale = "en";
    const p = await props({
      cancellations: [{ reason: "other", feedback: null, label: "a@x.test" }],
      pauseRequests: [{ label: "d@x.test", months: 1 }],
    });
    expect(p.cancellations?.reasons).toEqual([{ label: "Other", value: "1" }]);
    expect(p.pauseRequests).toEqual([{ label: "d@x.test", value: "1 month" }]);
  });

  it("uden betalingsudbyder: intet afsnit", async () => {
    const p = await props({
      billingEnabled: false,
      cancellations: [{ reason: "other", feedback: "x", label: "a@x.test" }],
      pauseRequests: [{ label: "d@x.test", months: 1 }],
    });
    expect(p.cancellations).toBeUndefined();
    expect(p.pauseRequests).toEqual([]);
  });
});
