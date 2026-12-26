import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Afsenderne slår modtagerens brand op (users.brand) og sender TimeWren-
 * konti en TimeWren-mail: afsender, navn, links og sprog. TimeTrack-konti får
 * præcis samme mail som uden multibrand. Se docs/specs/timewren-cloud.md.
 */

const h = vi.hoisted(() => ({
  findUser: vi.fn(),
  findSentEmail: vi.fn(),
  persistSentEmail: vi.fn(),
  findMembership: vi.fn(),
  classifyOrganization: vi.fn(),
  rejection: null as number | null,
  sent: [] as Array<Record<string, unknown>>,
  user: { brand: "timewren", locale: null as string | null },
}));

vi.mock("@/lib/db", () => ({
  db: {
    query: {
      users: { findFirst: h.findUser },
      sentEmails: { findFirst: h.findSentEmail },
      members: { findFirst: h.findMembership },
    },
    select: (fields: { isTest: { sql: SQL } }) => ({
      from: () => h.classifyOrganization(fields.isTest.sql),
    }),
    insert: () => ({ values: h.persistSentEmail }),
  },
}));
vi.mock("@/lib/resend", () => ({
  DEFAULT_FROM_EMAIL: "noreply@timetrack.dk",
  PERSONAL_FROM_EMAIL: "Mads fra TimeTrack <mads@timetrack.dk>",
  resend: {
    emails: {
      send: vi.fn(async (payload: Record<string, unknown>) => {
        if (h.rejection)
          return { data: null, error: { statusCode: h.rejection } };
        h.sent.push(payload);
        return { data: { id: "x" }, error: null };
      }),
    },
  },
}));
vi.mock("@/lib/email/transport", () => ({
  isMailAvailable: vi.fn(() => true),
}));

import { sendPaymentFailedEmail, sendTrialEndingEmail } from "./billing";
import { DeliveryRejected } from "./delivery-rejection";
import { sendDripUpgradeReminderEmail, sendDripWelcomeEmail } from "./drip";
import { sendInvoiceEmail } from "./invoice";
import { sendMagicLinkEmail } from "./magic-link";
import { brandUrl, mailBrandFor, resolveMailBrand } from "./mail-brand";
import { sendOrganizationInviteEmail } from "./organization";
import { sendPasswordResetEmail } from "./password-reset";
import { sendWeeklySummaryEmail } from "./reports";
import {
  sendNewLoginEmail,
  sendPasswordChangedEmail,
  sendTwoFactorCodeEmail,
} from "./security";
import { isMailAvailable } from "./transport";
import { sendVerificationEmail } from "./verification";
import { sendWelcomeEmail } from "./welcome";

const APP = "https://timetrack.dk";

const SENDERS: Record<string, () => Promise<unknown>> = {
  passwordReset: () =>
    sendPasswordResetEmail({
      to: "a@example.com",
      name: "Test",
      resetUrl: "https://timewren.com/reset-password/tok",
      userId: "u1",
    }),
  verification: () =>
    sendVerificationEmail({
      to: "a@example.com",
      name: "Test",
      verificationUrl: "https://timewren.com/api/auth/verify-email?token=x",
      userId: "u1",
    }),
  reminder: () =>
    sendVerificationEmail({
      to: "a@example.com",
      name: "Test",
      verificationUrl: "https://timewren.com/api/auth/verify-email?token=fresh",
      userId: "u1",
      reminder: true,
    }),
  magicLink: () =>
    sendMagicLinkEmail({
      to: "a@example.com",
      magicLinkUrl: "https://timewren.com/api/auth/magic-link/verify?token=x",
    }),
  orgInvite: () =>
    sendOrganizationInviteEmail({
      to: "b@example.com",
      inviterName: "Afsender",
      organizationName: "Firma",
      inviteUrl: "https://timewren.com/auth/accept-invitation?token=x",
      role: "member",
      userId: "u1",
    }),
  newLogin: () =>
    sendNewLoginEmail({
      to: "a@example.com",
      userName: "Test",
      loginAt: new Date("2026-11-08T09:42:00.000Z"),
      userId: "u1",
    }),
  passwordChanged: () =>
    sendPasswordChangedEmail({
      to: "a@example.com",
      userName: "Test",
      changedAt: new Date("2026-11-08T09:42:00.000Z"),
      userId: "u1",
    }),
  twoFactor: () =>
    sendTwoFactorCodeEmail({
      to: "a@example.com",
      userName: "Test",
      code: "123456",
      userId: "u1",
    }),
  dripWelcome: () =>
    sendDripWelcomeEmail({
      to: "account+kunde@company.dk",
      userName: "Test",
      userId: "u1",
    }),
  weeklySummary: () =>
    sendWeeklySummaryEmail({
      to: "a@example.com",
      userName: "Test",
      weekNumber: 45,
      year: 2026,
      hoursThisWeek: 30,
      hoursLastWeek: 25,
      revenueThisWeek: 20000,
      revenueLastWeek: 15000,
      unbilledAmount: 5000,
      topClients: [{ name: "Kunde", hours: 10, revenue: 5000 }],
      daysTracked: 4,
      userId: "u1",
    }),
  // Kalderen (Alunta-webhooken) bygger linket med appens URL.
  trialEnding: () =>
    sendTrialEndingEmail({
      to: "account+kunde@company.dk",
      userName: "Test",
      endsAt: new Date("2027-01-13T12:00:00Z"),
      upgradeUrl: `${APP}/dashboard/settings/subscription`,
      userId: "u1",
    }),
  paymentFailed: () =>
    sendPaymentFailedEmail({
      to: "a@example.com",
      userName: "Test",
      amountDue: "79,00 kr",
      billingPortalUrl: `${APP}/dashboard/settings/subscription`,
      userId: "u1",
    }),
  // Kundemail: afsenderens (kontoens) brand.
  invoice: () =>
    sendInvoiceEmail({
      to: "kunde@example.com",
      invoiceNumber: "2026-0042",
      clientName: "Kunde",
      amount: "8125.00",
      dueDate: "2026-10-25T00:00:00.000Z",
      senderName: "Afsender",
      senderEmail: "a@example.com",
      userId: "u1",
    } as Parameters<typeof sendInvoiceEmail>[0]),
};

beforeEach(() => {
  vi.stubEnv("MULTIBRAND_ENABLED", "1");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", APP);
  vi.stubEnv("DATABASE_URL", "postgres://test");
  h.sent = [];
  h.rejection = null;
  h.findUser.mockReset().mockImplementation(async () => h.user);
  h.findSentEmail.mockReset().mockResolvedValue(undefined);
  h.persistSentEmail.mockReset().mockResolvedValue(undefined);
  h.findMembership.mockReset().mockResolvedValue({ organizationId: "org1" });
  h.classifyOrganization.mockReset().mockResolvedValue([{ isTest: false }]);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it.each(["reminder", "dripWelcome", "welcome"])(
  "preserves an explicit 429 rejection for %s",
  async (name) => {
    h.rejection = 429;
    const send =
      name === "welcome"
        ? () =>
            sendWelcomeEmail({
              to: "account+customer@firma.dk",
              name: "Test",
              brand: "timewren",
              userId: "u1",
            })
        : SENDERS[name];
    await expect(send()).rejects.toBeInstanceOf(DeliveryRejected);
  },
);

const body = (p: Record<string, unknown>) =>
  `${p.subject} ${p.html ?? ""} ${p.text ?? ""} ${JSON.stringify(p.headers ?? {})} ${p.replyTo ?? ""}`;

describe("afsendere for en TimeWren-konto", () => {
  for (const [name, send] of Object.entries(SENDERS)) {
    it(`${name}: TimeWren-afsender, ingen TimeTrack/timetrack.dk`, async () => {
      h.user = { brand: "timewren", locale: null };
      await send();
      expect(h.sent).toHaveLength(1);
      const p = h.sent[0];
      expect(p.from).toBe("TimeWren <noreply@timewren.com>");
      expect(body(p)).not.toMatch(/timetrack/i);
      expect(body(p)).toContain("TimeWren");
    });
  }

  it("includes the fresh link and expiry in HTML and text", async () => {
    h.user = { brand: "timewren", locale: "en" };
    await SENDERS.reminder();
    expect(h.sent[0].subject).toContain("Remember");
    for (const part of [h.sent[0].html, h.sent[0].text]) {
      expect(part).toContain("72 hours");
      expect(part).toContain("verify-email?token=fresh");
    }
  });

  it("sproget falder tilbage til brandets standard (en) uden profilsprog", async () => {
    h.user = { brand: "timewren", locale: null };
    await SENDERS.passwordReset();
    expect(String(h.sent[0].html)).toContain('lang="en"');
  });

  it("profilsproget vinder (de)", async () => {
    h.user = { brand: "timewren", locale: "de" };
    await SENDERS.passwordReset();
    expect(String(h.sent[0].html)).toContain('lang="de"');
  });

  it("links bygget med appens URL flyttes til TimeWren-hosten", async () => {
    h.user = { brand: "timewren", locale: null };
    await SENDERS.trialEnding();
    expect(String(h.sent[0].html)).toContain(
      "https://timewren.com/dashboard/settings/subscription",
    );
  });

  // Stripe-webhooken (trial_will_end): kortet trækkes, når prøven slutter.
  const trialCharge = () =>
    sendTrialEndingEmail({
      // Test-domæner (example.com) springer prøvemailen over.
      to: "account+kunde@company.dk",
      userName: "Test",
      upgradeUrl: "https://timewren.com/dashboard/settings/subscription",
      userId: "u1",
      organizationId: "org_tw",
      endsAt: new Date("2027-01-13T12:00:00Z"),
      charge: { amountCents: 1375 },
      idempotencyKey: "timewren-trial-will-end/sub_1/1799841600",
    });

  // Jobbene kører kl. 9 dansk tid. Dage og dato skal passe sammen, uanset
  // klokkeslæt og sommertid.
  describe.each(["timetrack", "timewren"] as const)(
    "prøvens slutdato (%s)",
    (brand) => {
      afterEach(() => {
        vi.useRealTimers();
      });

      it.each([
        [
          "i dag kl. 22.30",
          "2027-01-11T08:00Z",
          "2027-01-11T21:30Z",
          "i dag",
          "11. januar 2027",
        ],
        [
          "i morgen kl. 9",
          "2027-01-11T08:00Z",
          "2027-01-12T08:00Z",
          "om 1 dag",
          "12. januar 2027",
        ],
        [
          "i morgen kl. 14",
          "2027-01-11T08:00Z",
          "2027-01-12T13:00Z",
          "om 1 dag",
          "12. januar 2027",
        ],
        [
          "i morgen kl. 21",
          "2027-01-11T08:00Z",
          "2027-01-12T20:00Z",
          "om 1 dag",
          "12. januar 2027",
        ],
        [
          "et minut i midnat",
          "2027-01-11T08:00Z",
          "2027-01-12T22:59Z",
          "om 1 dag",
          "12. januar 2027",
        ],
        [
          "midnat",
          "2027-01-11T08:00Z",
          "2027-01-12T23:00Z",
          "om 2 dage",
          "13. januar 2027",
        ],
        [
          "om en uge kl. 14",
          "2027-01-11T08:00Z",
          "2027-01-18T13:00Z",
          "om 7 dage",
          "18. januar 2027",
        ],
        [
          "lige efter midnat før sommertid",
          "2027-03-27T08:00Z",
          "2027-03-27T23:30Z",
          "om 1 dag",
          "28. marts 2027",
        ],
        [
          "hen over sommertid kl. 21",
          "2027-03-21T08:00Z",
          "2027-03-28T19:00Z",
          "om 7 dage",
          "28. marts 2027",
        ],
        [
          "et minut i midnat i sommertid",
          "2027-03-28T07:00Z",
          "2027-03-29T21:59Z",
          "om 1 dag",
          "29. marts 2027",
        ],
        [
          "hen over vintertid kl. 23.30",
          "2027-10-30T07:00Z",
          "2027-10-31T22:30Z",
          "om 1 dag",
          "31. oktober 2027",
        ],
      ])("%s", async (_name, now, end, when, date) => {
        vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
        h.user = { brand, locale: "da" };
        const to = "account+kunde@company.dk";
        const common = {
          to,
          userName: "Test",
          userId: "u1",
          endsAt: new Date(end),
        };
        await sendTrialEndingEmail({ ...common, upgradeUrl: APP });
        await sendDripUpgradeReminderEmail(common);
        expect(h.sent).toHaveLength(2);
        expect(h.sent[0].subject).toBe(`Din prøveperiode udløber ${when}`);
        expect(String(h.sent[1].html)).toContain(
          when === "i dag"
            ? "Din prøveperiode slutter inden for et døgn"
            : `Din prøveperiode slutter ${when}`,
        );
        for (const { html } of h.sent) expect(String(html)).toContain(date);
      });
    },
  );

  it("afviser kortvarslet, så webhooken prøver igen uden mailtransport", async () => {
    vi.mocked(isMailAvailable).mockReturnValueOnce(false);
    await expect(trialCharge()).rejects.toThrow();
    expect(h.sent).toHaveLength(0);
  });

  it("prøve med kort: beløb i EUR, dato og abonnementslink i HTML og tekst", async () => {
    h.user = { brand: "timewren", locale: null };
    await trialCharge();
    const p = h.sent[0];
    for (const part of [String(p.html), String(p.text)]) {
      expect(part).toContain("€13.75");
      expect(part).toContain("13 January 2027");
      expect(part).toContain(
        "https://timewren.com/dashboard/settings/subscription",
      );
      expect(part).toContain("Manage subscription");
      expect(part).not.toContain("Choose a plan");
      expect(part).not.toContain("continues on Free");
    }
    expect(String(p.text)).not.toContain("<");
    const { resend } = await import("@/lib/resend");
    expect(vi.mocked(resend.emails.send).mock.calls.at(-1)?.[1]).toEqual({
      idempotencyKey: "timewren-trial-will-end/sub_1/1799841600",
    });
    expect(h.persistSentEmail).toHaveBeenCalledWith(
      expect.objectContaining({ emailType: "trial_ending", userId: "u1" }),
    );
  });

  it("prøve med kort på dansk: beløb og dato i modtagerens sprog", async () => {
    h.user = { brand: "timewren", locale: "da" };
    await trialCharge();
    const html = String(h.sent[0].html);
    expect(html).toContain("13,75 €");
    expect(html).toContain("13. januar 2027");
    expect(html).toContain("Administrér abonnement");
  });
});

describe("afsendere for en TimeTrack-konto er uændrede", () => {
  for (const [name, send] of Object.entries(SENDERS)) {
    it(`${name}: samme mail med og uden MULTIBRAND_ENABLED`, async () => {
      h.user = { brand: "timetrack", locale: null };
      await send();
      vi.stubEnv("MULTIBRAND_ENABLED", "");
      await send();
      expect(h.sent).toHaveLength(2);
      expect(h.sent[0]).toEqual(h.sent[1]);
      expect(h.sent[0].from).not.toContain("TimeWren");
      expect(body(h.sent[0])).not.toContain("TimeWren");
    });
  }
});

describe("resolveMailBrand og brandUrl", () => {
  it("uden flaget slås intet op", async () => {
    vi.stubEnv("MULTIBRAND_ENABLED", "");
    h.user = { brand: "timewren", locale: null };
    expect(await resolveMailBrand({ userId: "u1" })).toBeUndefined();
  });

  it("kendt brand bruges uden opslag; timetrack giver ingen mailBrand", async () => {
    expect(await resolveMailBrand({ brand: "timetrack" })).toBeUndefined();
    expect(await resolveMailBrand({ brand: null })).toBeUndefined();
    expect((await resolveMailBrand({ brand: "timewren" }))?.key).toBe(
      "timewren",
    );
  });

  it("TimeWrens app-URL er den primære host (ingen app.-host)", () => {
    vi.stubEnv(
      "BRANDS_CONFIG",
      JSON.stringify({
        timewren: { hosts: ["timewren.com", "www.timewren.com"] },
      }),
    );
    const mb = mailBrandFor("timewren");
    expect(mb.appUrl).toBe("https://timewren.com");
    expect(mb.loginUrl).toBe("https://timewren.com/login");
  });

  it("brandUrl flytter kun appens egne links", () => {
    const mb = mailBrandFor("timewren");
    expect(brandUrl(`${APP}/dashboard?x=1#y`, mb)).toBe(
      "https://timewren.com/dashboard?x=1#y",
    );
    expect(brandUrl("https://billing.stripe.com/p/x", mb)).toBe(
      "https://billing.stripe.com/p/x",
    );
    expect(brandUrl(`${APP}/dashboard`, undefined)).toBe(`${APP}/dashboard`);
    expect(brandUrl(null, mb)).toBeNull();
  });
});

describe("lifecycle mail recipient checks", () => {
  const recipient = "account+customer@firma.dk";
  const name = "Example Customer";
  const senders = [
    {
      name: "welcome",
      send: (to: string) =>
        sendWelcomeEmail({ to, name, brand: "timewren", userId: "u1" }),
    },
    {
      name: "drip welcome",
      send: (to: string) =>
        sendDripWelcomeEmail({ to, userName: name, userId: "u1" }),
    },
    {
      name: "trial ending with an explicit subscription organization",
      send: (to: string) =>
        sendTrialEndingEmail({
          to,
          userName: name,
          endsAt: new Date("2027-01-13T12:00:00Z"),
          upgradeUrl: APP,
          userId: "u1",
          organizationId: "subscription-org",
        }),
    },
  ];

  it.each(senders)(
    "$name sends without logging personal data when lookups fail",
    async ({ send }) => {
      const info = vi.spyOn(console, "log").mockImplementation(() => {});
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const queryError = new Error(
        `Failed query\nparams: ${recipient},${name}`,
      );
      h.classifyOrganization.mockRejectedValueOnce(queryError);
      h.findUser.mockRejectedValue(queryError);
      h.findSentEmail.mockRejectedValue(queryError);
      h.persistSentEmail.mockRejectedValue(queryError);

      await send(recipient);

      expect(h.sent).toHaveLength(1);
      expect(h.sent[0].to).toBe(recipient);
      expect(h.persistSentEmail).toHaveBeenCalledWith(
        expect.objectContaining({ recipientEmail: recipient }),
      );
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("Test recipient lookup failed"),
        expect.objectContaining({ userId: "u1" }),
      );
      expect(info).toHaveBeenCalledWith(expect.stringContaining("email.sent"));
      const logs = [info, warn, error]
        .flatMap((spy) => spy.mock.calls)
        .map((args) => args.map(String).join(" "))
        .join("\n");
      expect(logs).not.toContain(recipient);
      expect(logs).not.toContain(name);
    },
  );

  it("uses the test subscription organization over the real primary workspace", async () => {
    const dialect = new PgDialect();
    h.classifyOrganization.mockImplementation(async (query: SQL) => [
      { isTest: dialect.sqlToQuery(query).params.includes("subscription-org") },
    ]);

    await senders[2].send(recipient);

    expect(h.classifyOrganization).toHaveBeenCalledOnce();
    expect(h.sent).toHaveLength(0);
  });

  it.each(senders)(
    "$name skips an identified test organization",
    async ({ send }) => {
      h.classifyOrganization.mockResolvedValueOnce([{ isTest: true }]);
      await send(recipient);
      expect(h.sent).toHaveLength(0);
    },
  );

  it.each(senders)(
    "$name skips a test address before querying the database",
    async ({ send }) => {
      await send("test@example.com");
      expect(h.findMembership).not.toHaveBeenCalled();
      expect(h.classifyOrganization).not.toHaveBeenCalled();
      expect(h.sent).toHaveLength(0);
    },
  );
});
