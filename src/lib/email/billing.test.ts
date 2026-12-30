import { beforeEach, describe, expect, it, vi } from "vitest";

// Rykkerens mailtype afhænger af niveauet, så cron'en kan deduplikere uden
// at læse det oversatte emne (#1108).

const h = vi.hoisted(() => ({
  contexts: [] as Array<Record<string, unknown>>,
  tracking: [] as Array<Record<string, unknown> | undefined>,
  skipped: [] as string[],
  sentRecently: false,
  sends: [] as Array<Record<string, unknown>>,
  sendResult: { data: { id: "x" }, error: null } as {
    data: { id: string } | null;
    error: unknown;
  },
  /** Svar til de næste kald, før sendResult. */
  queuedResults: [] as Array<{ data: { id: string } | null; error: unknown }>,
  sendOptions: [] as Array<Record<string, unknown> | undefined>,
  /** Den senest rendererede skabelons props. */
  props: {} as Record<string, unknown>,
  testRecipient: false,
  mailAvailable: true,
  handOver: true,
  transport: "resend" as "resend" | "smtp" | "log",
}));

vi.mock("@/lib/db", () => ({
  db: { query: { users: { findFirst: vi.fn(async () => undefined) } } },
}));
vi.mock("@/lib/resend", () => ({
  DEFAULT_FROM_EMAIL: "noreply@example.com",
  resend: {
    emails: {
      send: vi.fn(
        async (
          args: Record<string, unknown>,
          opts?: Record<string, unknown>,
        ) => {
          h.sends.push(args);
          h.sendOptions.push(opts);
          return h.queuedResults.shift() ?? h.sendResult;
        },
      ),
    },
  },
}));
vi.mock("@/lib/email/transport", () => ({
  isMailAvailable: () => h.mailAvailable,
  getMailTransport: () => h.transport,
}));
vi.mock("@/lib/email/test-recipient", () => ({
  isTestEmailRecipientOrAllow: async () => h.testRecipient,
}));
vi.mock("@react-email/render", () => ({
  render: async (
    el: { props: Record<string, unknown> },
    opts?: { plainText?: boolean },
  ) => {
    h.props = el.props;
    return opts?.plainText ? "plain text" : "<html/>";
  },
}));

vi.mock("./logger", () => ({
  withEmailLogging: (
    ctx: Record<string, unknown>,
    fn: () => unknown,
    tracking?: Record<string, unknown>,
    beforeSend?: () => Promise<boolean>,
  ) => {
    h.contexts.push(ctx);
    h.tracking.push(tracking);
    if (!beforeSend) return fn();
    return beforeSend().then((ok) => (ok ? fn() : { skipped: true }));
  },
  logEmailSkipped: (_ctx: unknown, reason: string) => {
    h.skipped.push(reason);
  },
  wasEmailSentRecently: vi.fn(async () => h.sentRecently),
}));

import {
  MailOutcomeUnknownError,
  sendCancellationConfirmedEmail,
  sendPauseRequestedEmail,
  sendPaymentReminderEmail,
  sendPlanEndEmail,
  sendTrialExpiredEmail,
} from "./billing";
import { wasEmailSentRecently } from "./logger";

const send = (urgency: "warning" | "urgent") =>
  sendPaymentReminderEmail({
    to: "anna@example.com",
    userName: "Anna",
    urgency,
    daysOverdue: urgency === "urgent" ? 8 : 4,
    billingPortalUrl: "https://example.com/portal",
    userId: "u-1",
  });

describe("sendPaymentReminderEmail: mailtype pr. niveau", () => {
  beforeEach(() => {
    h.contexts = [];
    h.tracking = [];
    h.sends = [];
  });

  it("logger advarslen som dunning_warning", async () => {
    await send("warning");
    expect(h.contexts[0].emailType).toBe("dunning_warning");
    expect(h.tracking[0]).toEqual({
      userId: "u-1",
      emailType: "dunning_warning",
    });
  });

  it("logger sidste advarsel som dunning_urgent", async () => {
    await send("urgent");
    expect(h.contexts[0].emailType).toBe("dunning_urgent");
    expect(h.tracking[0]).toEqual({
      userId: "u-1",
      emailType: "dunning_urgent",
    });
  });

  it("sender betalingslinket til fakturaen og samme mailtype (#1299)", async () => {
    await sendPaymentReminderEmail({
      to: "anna@example.com",
      userName: "Anna",
      urgency: "urgent",
      daysOverdue: 5,
      billingPortalUrl: "https://example.com/portal",
      userId: "u-1",
      payment: {
        url: "https://example.com/api/billing/pay-invoice?token=t",
        invoice: {
          id: "inv-1",
          number: "1042",
          outstanding: 9875,
          currency: "DKK",
          state: "open",
          payUrl: "https://pay.example.test/hemmelig",
        },
      },
    });
    const mail = h.sends[0] as { subject: string };
    expect(h.tracking[0]).toEqual({
      userId: "u-1",
      emailType: "dunning_urgent",
    });
    expect(mail.subject).toBe(
      "Sidste advarsel: faktura 1042 til TimeTrack er ikke betalt",
    );
  });
});

// #1763: uden feltet lover mailen adgang til slutdatoen.
it("bekræftelsen får at vide, at den seneste faktura ikke er betalt", async () => {
  const unpaid = {
    canKeepAccess: true,
    subscriptionUrl: "https://example.com/dashboard/settings/subscription",
  };
  const mail = {
    to: "anna@example.com",
    userName: "Anna",
    endDate: "20. januar 2027",
  };
  await sendCancellationConfirmedEmail({ ...mail, unpaid });
  expect(h.props.unpaid).toEqual(unpaid);
  await sendCancellationConfirmedEmail(mail);
  expect(h.props.unpaid).toBeUndefined();
});

// #1683: pladser, der er betalt længere end planen, står i mailene.
describe("betalte ekstra pladser efter planen", () => {
  const paidSeats = [
    // Samme sidste dag i Danmark: én linje
    { quantity: 3, endsAt: new Date("2027-09-02T21:59:59Z") },
    { quantity: 1, endsAt: new Date("2027-09-02T21:59:59Z") },
    { quantity: 2, endsAt: new Date("2027-10-31T22:59:59Z") },
  ];
  const lines = [
    { count: 4, date: "2. september 2027" },
    { count: 2, date: "31. oktober 2027" },
  ];
  const planEnd = (kind: "ending" | "ended") =>
    sendPlanEndEmail({
      kind,
      to: "anna@example.com",
      userName: "Anna",
      userId: "u-1",
      organizationId: "org-1",
      endsAt: new Date("2027-01-20T22:59:59Z"),
      paidSeats,
      exportUrl: "https://example.com/data",
      idempotencyKey: "plan/1",
      handOver: async () => true,
    });
  it.each([
    [
      "bekræftelsen",
      () =>
        sendCancellationConfirmedEmail({
          to: "anna@example.com",
          userName: "Anna",
          endDate: "20. januar 2027",
          paidSeats,
        }),
    ],
    ["mailen før slutdatoen", () => planEnd("ending")],
    ["mailen efter slutdatoen", () => planEnd("ended")],
  ])("%s får antal pr. slutdato", async (_n, sendMail) => {
    await sendMail();
    expect(h.props.paidSeats).toEqual(lines);
  });
});

// #1290: sendTrialExpiredEmail giver emne og Resend-id tilbage, så køen i
// trial-expire kan markere beskeden som sendt, og kaster, når Resend fejler.
describe("sendTrialExpiredEmail", () => {
  const expired = () =>
    sendTrialExpiredEmail({
      to: "anna@example.com",
      userName: "Anna",
      upgradeUrl: "https://example.com/dashboard/settings/subscription",
      userId: "u-1",
      organizationId: "org-1",
      pausedMembers: ["Bo"],
      activeClients: 2,
      maxSeats: 3,
      maxActiveClients: 3,
      idempotencyKey: "trial-expired/row-1/123",
      handOver: async () => h.handOver,
    });

  beforeEach(() => {
    h.contexts = [];
    h.tracking = [];
    h.sends = [];
    h.sendOptions = [];
    h.testRecipient = false;
    h.mailAvailable = true;
    h.handOver = true;
    h.sendResult = { data: { id: "re_1" }, error: null };
    h.queuedResults = [];
    h.transport = "resend";
  });

  const noAnswer = {
    data: null,
    error: { name: "application_error", statusCode: null, message: "x" },
  };

  it("sender intet, når køen siger nej lige før transporten", async () => {
    h.handOver = false;
    await expect(expired()).resolves.toBeNull();
    expect(h.sends).toEqual([]);
  });

  it("sender med køens idempotensnøgle", async () => {
    await expired();
    expect(h.sendOptions).toEqual([
      { idempotencyKey: "trial-expired/row-1/123" },
    ]);
  });

  it("kaster uden mailtransport, så køen prøver igen i stedet for at springe over", async () => {
    h.mailAvailable = false;
    await expect(expired()).rejects.toThrow("Mail transport not configured");
    expect(h.sends).toEqual([]);
  });

  it("sender HTML og tekstversion og giver emne og Resend-id tilbage", async () => {
    await expect(expired()).resolves.toEqual({
      subject: "Din prøveperiode er slut, og kontoen er nu på Gratis",
      messageId: "re_1",
    });
    expect(h.sends).toHaveLength(1);
    expect(h.sends[0]).toMatchObject({ to: "anna@example.com" });
    expect(h.sends[0].html).toBeTruthy();
    expect(h.sends[0].text).toBeTruthy();
    expect(h.sends[0].subject).toBe(
      "Din prøveperiode er slut, og kontoen er nu på Gratis",
    );
    expect(h.tracking[0]).toEqual({
      userId: "u-1",
      organizationId: "org-1",
      emailType: "trial_expired",
    });
  });

  it("kaster en almindelig fejl uden nyt kald, når Resend afviser mailen", async () => {
    h.sendResult = {
      data: null,
      error: { name: "internal_server_error", statusCode: 503, message: "x" },
    };
    const err = await expired().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(MailOutcomeUnknownError);
    expect(h.sends).toHaveLength(1);
  });

  it("prøver én gang til med samme nøgle, når Resend ikke svarer", async () => {
    h.queuedResults = [noAnswer];
    await expect(expired()).resolves.toEqual({
      subject: "Din prøveperiode er slut, og kontoen er nu på Gratis",
      messageId: "re_1",
    });
    expect(h.sendOptions).toEqual([
      { idempotencyKey: "trial-expired/row-1/123" },
      { idempotencyKey: "trial-expired/row-1/123" },
    ]);
  });

  it("melder ukendt udfald, når Resend heller ikke svarer anden gang", async () => {
    h.queuedResults = [
      noAnswer,
      {
        data: null,
        error: {
          name: "concurrent_idempotent_requests",
          statusCode: 409,
          message: "x",
        },
      },
    ];
    await expect(expired()).rejects.toThrow(MailOutcomeUnknownError);
    expect(h.sends).toHaveLength(2);
  });

  it("behandler en SMTP-fejl som en afvisning uden nyt kald", async () => {
    h.transport = "smtp";
    h.sendResult = noAnswer;
    const err = await expired().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(MailOutcomeUnknownError);
    expect(h.sends).toHaveLength(1);
  });

  it("sender ikke til testkonti", async () => {
    h.testRecipient = true;
    await expect(expired()).resolves.toBeNull();
    expect(h.sends).toEqual([]);
  });
});

describe("sendPauseRequestedEmail (#1292)", () => {
  beforeEach(() => {
    h.contexts = [];
    h.tracking = [];
    h.sends = [];
    h.testRecipient = false;
    h.sendResult = { data: { id: "x" }, error: null };
    h.skipped = [];
    h.sentRecently = false;
  });

  const sendPause = () =>
    sendPauseRequestedEmail({
      to: "anna@example.com",
      userName: "Anna",
      months: 2,
      subscriptionUrl: "https://example.com/dashboard/settings/subscription",
      userId: "u-1",
    });

  it("sender HTML og tekstversion og sporer mailtypen", async () => {
    await sendPause();
    expect(h.sends).toHaveLength(1);
    expect(h.sends[0]).toMatchObject({
      to: "anna@example.com",
      html: "<html/>",
      text: "plain text",
    });
    expect(h.sends[0].subject).toBe(
      "Vi har fået din anmodning om pause i TimeTrack",
    );
    expect(h.tracking[0]).toEqual({
      userId: "u-1",
      emailType: "pause_requested",
    });
    expect(wasEmailSentRecently).toHaveBeenCalledWith(
      "u-1",
      "pause_requested",
      30 * 24 * 60 * 60 * 1000,
    );
  });

  it("allerede sendt for nylig: ingen ny mail", async () => {
    h.sentRecently = true;
    await sendPause();
    expect(h.sends).toHaveLength(0);
    expect(h.skipped).toEqual(["already_sent_recently"]);
  });
});
