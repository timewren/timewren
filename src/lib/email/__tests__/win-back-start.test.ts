import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mailStart } from "@/lib/billing/mail-start";

const NAME = "WIN_BACK_EMAILS_FROM";
const now = Date.parse("2027-02-10T12:00:00Z");

const ROOT = join(process.cwd(), "src");
const sources = readdirSync(ROOT, { recursive: true, encoding: "utf8" })
  .filter((file) => /\.tsx?$/.test(file) && !/test\.tsx?$/.test(file))
  .map((file) => ({
    path: file.split(sep).join("/"),
    text: readFileSync(join(ROOT, file), "utf8"),
  }));
const filesWith = (pattern: RegExp) =>
  sources
    .filter(({ text }) => pattern.test(text))
    .map(({ path }) => path)
    .sort();

describe("startdato for win-back-mails", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["mangler", undefined],
    ["tom", ""],
    ["kun mellemrum", "  "],
    ["til/fra-værdi", "1"],
    ["true", "true"],
    ["ord", "i morgen"],
    ["dato uden tid", "2027-02-01"],
    ["dansk dato", "10.02.2027"],
    ["dato, der ikke findes", "2027-02-30T00:00:00Z"],
    ["måned, der ikke findes", "2027-13-01T00:00:00Z"],
    ["klokkeslæt uden tidszone", "2027-02-01T10:00:00"],
    ["klokkeslæt, der ikke findes", "2027-02-01T25:00:00Z"],
    ["et sekund ude i fremtiden", "2027-02-10T12:00:01Z"],
  ])("er slukket: %s", (_name, value) => {
    vi.stubEnv(NAME, value);
    expect(mailStart(NAME, now)).toBeNull();
  });

  it("varslet før første betaling har sin egen dato med samme regler", () => {
    vi.stubEnv(NAME, "2027-02-01T00:00:00Z");
    for (const value of [
      undefined,
      "",
      "1",
      "2027-02-01",
      "2027-03-01T00:00:00Z",
    ]) {
      vi.stubEnv("FIRST_PAYMENT_NOTICE_FROM", value);
      expect(mailStart("FIRST_PAYMENT_NOTICE_FROM", now)).toBeNull();
    }
    vi.stubEnv("FIRST_PAYMENT_NOTICE_FROM", "2027-02-10T12:00:00Z");
    expect(mailStart("FIRST_PAYMENT_NOTICE_FROM", now)?.getTime()).toBe(now);
  });

  it("varslet før første betaling sendes kun af ét modul", () => {
    expect(filesWith(/FIRST_PAYMENT_NOTICE_FROM/)).toEqual([
      "app/api/cron/trial-reminder/route.ts",
      "lib/billing/first-payment-notice.ts",
      "lib/billing/mail-start.ts",
    ]);
    expect(filesWith(/sendFirstPaymentEmail/)).toEqual([
      "lib/billing/first-payment-notice.ts",
      "lib/email/billing.ts",
    ]);
    expect(filesWith(/sendFirstPaymentNotices/)).toEqual([
      "app/api/cron/trial-reminder/route.ts",
      "lib/billing/first-payment-notice.ts",
    ]);
  });

  it("læser et tidspunkt med tidszone", () => {
    vi.stubEnv(NAME, "2027-02-10T13:00:00+01:00");
    expect(mailStart(NAME, now)?.getTime()).toBe(now);
  });

  // Login, kvitteringer og driftsmails må aldrig afhænge af datoen, og de to
  // mails må ikke have en vej uden om den.
  it("læses kun af de to mailjob og udvælgelsen, og kun jobbene sender", () => {
    expect(filesWith(/WIN_BACK_EMAILS_FROM/)).toEqual([
      "app/api/cron/drip-emails/route.ts",
      "app/api/cron/inactivity-check/route.ts",
      "lib/billing/mail-start.ts",
      "lib/cron/candidates.ts",
    ]);
    expect(filesWith(/sendDripWinBack\d+Email/)).toEqual([
      "app/api/cron/drip-emails/route.ts",
      "lib/email/drip.ts",
    ]);
    expect(filesWith(/sendInactivityEmail/)).toEqual([
      "app/api/cron/inactivity-check/route.ts",
      "lib/email/engagement.ts",
    ]);
    expect(filesWith(/<DripWinBack|\bDripWinBack\d+Email,/)).toEqual([
      "lib/email/drip.ts",
    ]);
  });
});
