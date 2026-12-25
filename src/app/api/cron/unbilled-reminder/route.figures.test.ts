/**
 * Tallene i påmindelsen, som modtageren ser dem: rækkerne i mailen, Discord og
 * Slack summer til den viste total. Databasen og afsendelsen er stubbet;
 * skabelon, tekster og beregning er de rigtige.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { notificationChannels, users } from "@/lib/db/schema";
import { htmlToMailText } from "@/lib/email/render-email";
import type { UnbilledClientTotal } from "@/lib/invoicing/unbilled";

const h = vi.hoisted(() => ({
  clients: [] as unknown[],
  locale: "da",
  mails: [] as { subject: string; html: string }[],
  discord: [] as { embeds: { title: string; description: string }[] }[],
  slack: [] as { blocks: { text: { text: string } }[] }[],
}));

vi.mock("@/lib/cron/candidates", () => ({
  usersWithUnbilledTime: async () => ({ has: () => true }),
}));
vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging: (_name: string, handler: unknown) => handler,
}));
vi.mock("@/lib/cron/get-user-org", () => ({ getUserOrgId: async () => null }));
vi.mock("@/lib/db", () => ({
  db: {
    select: () => ({
      from: (table: unknown) => {
        const rows =
          table === users
            ? [
                {
                  user: {
                    id: "u1",
                    email: "test@example.com",
                    name: "Test",
                    locale: h.locale,
                    timezone: "Europe/Copenhagen",
                  },
                  prefs: null,
                },
              ]
            : table === notificationChannels
              ? [
                  { channelType: "discord", discordWebhookUrl: "https://d" },
                  { channelType: "slack", slackWebhookUrl: "https://s" },
                ]
              : [];
        const chain = { leftJoin: () => chain, where: async () => rows };
        return chain;
      },
    }),
  },
}));
vi.mock("@/lib/invoicing/unbilled", async (original) => ({
  ...(await original<object>()),
  loadUnbilledByClient: async () => h.clients,
}));
vi.mock("@/lib/email/logger", () => ({
  wasEmailSentRecently: async () => false,
  withEmailLogging: (_context: unknown, send: () => unknown) => send(),
}));
vi.mock("@/lib/email/mail-brand", () => ({
  resolveMailBrand: async () => undefined,
}));
vi.mock("@/lib/email/recipient-locale", () => ({
  getRecipientLocale: async () => h.locale,
}));
vi.mock("@/lib/email/transport", () => ({ isMailAvailable: () => true }));
vi.mock("@/lib/email/unsubscribe", () => ({
  buildUnsubscribeHeaders: () => ({}),
  buildUnsubscribeUrl: () => "https://example.com/unsubscribe",
}));
vi.mock("@/lib/resend", () => ({
  DEFAULT_FROM_EMAIL: "test@example.com",
  resend: {
    emails: {
      send: async (mail: (typeof h.mails)[number]) => {
        h.mails.push(mail);
        return { data: { id: "1" }, error: null };
      },
    },
  },
}));
vi.mock("@/lib/integrations/notifications", () => ({
  sendDiscordMessage: async (_url: string, m: (typeof h.discord)[number]) =>
    h.discord.push(m),
  sendSlackMessage: async (_url: string, m: (typeof h.slack)[number]) =>
    h.slack.push(m),
}));
vi.mock("@/lib/notifications", () => ({ isChannelActiveToday: () => true }));
vi.mock("@/lib/notifications/webhook-secrets", () => ({
  decryptChannelWebhooks: (channels: unknown) => channels,
}));

import { GET } from "./route";

const client = (
  clientName: string,
  hours: number,
  value: number,
  hoursWithoutValue = 0,
): UnbilledClientTotal & { hoursWithoutValue: number } => ({
  clientId: clientName,
  clientName,
  hours,
  value,
  hoursWithoutValue,
  entryCount: 1,
});

const run = () =>
  (GET as unknown as (r: Request) => Promise<{ itemsFailed: number }>)(
    new Request("http://localhost/api/cron/unbilled-reminder"),
  );

/** "1.234,50 kr." → 1234.5 og "1,234.50" → 1234.5 */
const number = (text: string, locale = h.locale) =>
  Number(
    locale === "en"
      ? text.replace(/[^\d.]/g, "")
      : text.replace(/[^\d,]/g, "").replace(",", "."),
  );

const cents = (n: number) => Math.round(n * 100);
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** Datarækkerne i mailens tabel som [navn, timer, værdi]. */
function mailRows(html: string) {
  return [
    ...html
      .slice(html.indexOf("<thead"))
      .matchAll(/<tr[^>]*>((?:(?!<tr)[\s\S])*?)<\/tr>/g),
  ]
    .map(([, row]) =>
      [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(([, cell]) =>
        cell.replace(/<[^>]+>|<!-- -->/g, "").trim(),
      ),
    )
    .filter((cells) => cells.length === 3);
}

/** Linjerne i Discord/Slack som [navn, timer, værdi]. */
function chatRows(text: string) {
  return text
    .split("\n")
    .filter((line) => line.startsWith("• "))
    .map((line) => {
      const [, name, hours, value] = /^• (.*): (\S+) - (.*)$/.exec(line) ?? [];
      return [name, hours, value];
    });
}

const SEVEN = [
  client("Fjordlys ApS", 20.25, 16200.4),
  client("Havnegade Kaffe", 11.5, 9200.4),
  client("Nordvind Studio", 8, 6400.4),
  client("Birkelund Byg", 6.75, 5400.4),
  client("Solbakken Teater", 4, 3200.4),
  client("Skovtrold IVS", 2.5, 2000.4),
  client("Mosegaard Smedje", 1.33, 1064.4),
  client("Lyngby Fotoklub", 13.28, 0, 13.28),
];

beforeEach(() => {
  h.clients = SEVEN;
  h.locale = "da";
  h.mails = [];
  h.discord = [];
  h.slack = [];
  // En hverdag, der også er fredag (standardkadencen).
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-08T10:00:00Z") });
});
afterEach(() => vi.useRealTimers());

describe("unbilled-reminder: rækkerne summer til totalen", () => {
  it.each(["da", "en"])("i mailen (%s)", async (locale) => {
    h.locale = locale;
    expect(await run()).toMatchObject({ itemsFailed: 0 });
    const rows = mailRows(h.mails[0].html);
    expect(sum(rows.map((r) => cents(number(r[1]))))).toBe(6761);
    // 43.466,80 kr.: hver række for sig ville give 43.464
    expect(sum(rows.map((r) => number(r[2])))).toBe(43467);
    expect(number(h.mails[0].subject)).toBe(43467);
    expect(rows).toHaveLength(7);
    expect(rows[5][0]).toBe(
      locale === "da" ? "2 øvrige kunder" : "2 other clients",
    );
    expect(rows[6][0]).toBe(locale === "da" ? "Uden værdi" : "Without value");
  });

  it("i Discord og Slack, med de samme tal som mailen", async () => {
    await run();
    const mail = mailRows(h.mails[0].html).map(([name, hours, value]) => [
      name,
      number(hours),
      number(value),
    ]);
    const { title, description } = h.discord[0].embeds[0];
    const [header, section] = h.slack[0].blocks.map((b) => b.text.text);
    for (const [heading, body] of [
      [title, description],
      [header, section],
    ]) {
      expect(heading).toContain("67,61t");
      expect(heading).toContain("43.467 kr");
      expect(body).toContain("43.467 kr");
      expect(body).toContain("Der kan mangle en timepris");
      expect(
        chatRows(body).map(([n, hrs, v]) => [n, number(hrs), number(v)]),
      ).toEqual(mail);
    }
  });

  it("i tekstversionen af mailen", async () => {
    await run();
    const text = htmlToMailText(h.mails[0].html).replace(/\u00a0/g, " ");
    expect(text).toMatch(/2 øvrige kunder\s+3,83\s+3\.065 kr\./);
    expect(text).toMatch(/Uden værdi\s+13,28\s+0 kr\./);
    expect(text).toContain("13,28 t uden værdi er talt med");
  });

  it("holder Discords og Slacks længdegrænser med lange kundenavne", async () => {
    h.clients = SEVEN.map((c, i) => ({
      ...c,
      clientName: `${i} ${"Langt navn ".repeat(120)}`,
    }));
    await run();
    const { title, description } = h.discord[0].embeds[0];
    const [header, section] = h.slack[0].blocks.map((b) => b.text.text);
    expect(title.length).toBeLessThanOrEqual(256);
    expect(description.length).toBeLessThanOrEqual(4096);
    expect(header.length).toBeLessThanOrEqual(150);
    expect(section.length).toBeLessThanOrEqual(3000);
    expect(chatRows(section)).toHaveLength(7);
  });
});

describe("unbilled-reminder: grænsen på 100 kr.", () => {
  it.each([
    [99.99, 0],
    [100, 1],
  ])("%d kr. giver %d mail", async (value, mails) => {
    h.clients = [client("Fjordlys ApS", 1, value), client("Uden", 5, 0, 5)];
    await run();
    expect(h.mails).toHaveLength(mails);
    expect(h.discord).toHaveLength(mails);
  });
});
