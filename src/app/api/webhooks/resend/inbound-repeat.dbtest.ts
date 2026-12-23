/**
 * Resend-webhooken mod en rigtig database og med rigtige Svix-signaturer:
 * en mail, der fejler første gang, bliver til præcis én opgave ved næste
 * levering, overlappende leveringer giver én opgave, og leveringshændelser
 * gemmes én gang og i rigtig rækkefølge.
 */

import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { Webhook } from "svix";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const secret = vi.hoisted(() => {
  const value = `whsec_${Buffer.from("resend-test-secret-1234").toString("base64")}`;
  process.env.RESEND_WEBHOOK_SECRET = value;
  return value;
});
const getBody = vi.hoisted(() => vi.fn());
vi.mock("@/lib/resend", () => ({
  DEFAULT_FROM_EMAIL: "noreply@timetrack.test",
  getResend: () => ({ emails: { receiving: { get: getBody } } }),
}));
vi.mock("@/lib/notifications/admin", () => ({ notifyAdmin: vi.fn() }));
vi.mock("@/lib/utils/sentry", () => ({ captureRouteError: vi.fn() }));

import { db } from "@/lib/db";
import {
  emailEvents,
  sentEmails,
  supportInboxes,
  supportMessages,
  supportTickets,
  tasks,
  users,
} from "@/lib/db/schema";
import { seedAccount } from "@/lib/trpc/routers/ext/__tests__/fixture";
import { POST } from "./route";

const enabled = process.env.TT_DB_TESTS === "1";

/** Samme besked kan leveres flere gange, som Svix gør. */
function message(type: string, data: object, createdAt = new Date()) {
  const id = `msg_${randomUUID()}`;
  const body = JSON.stringify({
    type,
    created_at: createdAt.toISOString(),
    data,
  });
  return (key = secret) => {
    const now = new Date();
    return POST(
      new Request("http://localhost/api/webhooks/resend", {
        method: "POST",
        body,
        headers: {
          "svix-id": id,
          "svix-timestamp": String(Math.floor(now.getTime() / 1000)),
          "svix-signature": new Webhook(key).sign(id, now, body),
        },
      }),
    );
  };
}

async function seedInbox() {
  const acc = await seedAccount();
  const inboundEmailId = randomUUID().replace(/-/g, "").slice(0, 12);
  await db
    .update(users)
    .set({ inboundEmailId, aiAutonomyLevel: "manual" } as never)
    .where(eq(users.id, acc.userId));
  const mail = (over: object = {}) => ({
    email_id: randomUUID(),
    message_id: `<${randomUUID()}@kunde.test>`,
    from: "Kunde <kunde@kunde.test>",
    to: [`task+${inboundEmailId}@timetrack.dk`],
    subject: "Ret forsiden",
    created_at: new Date().toISOString(),
    ...over,
  });
  const created = () =>
    db.select().from(tasks).where(eq(tasks.userId, acc.userId));
  return { acc, mail, created };
}

const full = { data: { text: "Teksten i mailen", html: null }, error: null };

describe.skipIf(!enabled)("Resend: gentagne leveringer", () => {
  beforeEach(() => {
    getBody.mockReset().mockResolvedValue(full);
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation(() => {});
    }
  });
  afterEach(() => vi.restoreAllMocks());

  it("afviser en forkert signatur", async () => {
    const { mail, created } = await seedInbox();
    const other = `whsec_${Buffer.from("en-anden-hemmelighed-12").toString("base64")}`;
    const res = await message("email.received", mail())(other);
    expect(res.status).toBe(401);
    expect(await created()).toHaveLength(0);
  });

  it.each([
    ["et fejlsvar", () => ({ data: null, error: { message: "internal" } })],
    [
      "intet svar",
      () => {
        throw new Error("fetch failed");
      },
    ],
  ])(
    "kan teksten ikke hentes (%s), laver næste levering opgaven med tekst",
    async (_n, fail) => {
      const { mail, created } = await seedInbox();
      const deliver = message("email.received", mail());
      getBody.mockImplementationOnce(async () => fail());
      expect((await deliver()).status).toBe(500);
      expect(await created()).toHaveLength(0);

      expect((await deliver()).status).toBe(200);
      expect((await deliver()).status).toBe(200);
      const rows = await created();
      expect(rows).toHaveLength(1);
      expect(rows[0].description).toContain("Teksten i mailen");
    },
  );

  it("efter en time laves opgaven uden tekst frem for slet ikke", async () => {
    const { mail, created } = await seedInbox();
    getBody.mockResolvedValue({ data: null, error: { message: "gone" } });
    const old = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const res = await message("email.received", mail({ created_at: old }))();
    expect(res.status).toBe(200);
    expect(await created()).toHaveLength(1);
  });

  it("to overlappende leveringer giver én opgave", async () => {
    const { mail, created } = await seedInbox();
    getBody.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 100));
      return full;
    });
    const data = mail();
    // To endpoints: forskellige Svix-beskeder om samme mail.
    const statuses = (
      await Promise.all([
        message("email.received", data)(),
        message("email.received", data)(),
      ])
    ).map((r) => r.status);
    expect(statuses.sort()).toEqual([200, 409]);
    expect(await created()).toHaveLength(1);
  });

  it("en ukendt adresse prøves ikke igen", async () => {
    const res = await message("email.received", {
      email_id: randomUUID(),
      from: "a@b.test",
      to: ["task+findesikke1@timetrack.dk"],
      subject: "x",
      text: "y",
    })();
    expect(res.status).toBe(200);
  });

  it("supportmail: fejler første levering, giver den næste én sag med besked", async () => {
    const address = `support-${randomUUID()}@timetrack.test`;
    await db
      .insert(supportInboxes)
      .values({ email: address, name: "Support" } as never);
    const sender = `${randomUUID()}@kunde.test`;
    const deliver = message("email.received", {
      email_id: randomUUID(),
      message_id: `<${randomUUID()}@kunde.test>`,
      from: sender,
      to: [address],
      subject: "Hjælp",
      text: "Det virker ikke",
    });
    vi.spyOn(db, "transaction").mockRejectedValueOnce(new Error("db nede"));
    expect((await deliver()).status).toBe(500);
    expect((await deliver()).status).toBe(200);
    const tickets = await db
      .select({ id: supportTickets.id, text: supportMessages.bodyText })
      .from(supportTickets)
      .innerJoin(
        supportMessages,
        eq(supportMessages.ticketId, supportTickets.id),
      )
      .where(eq(supportTickets.senderEmail, sender));
    expect(tickets).toEqual([
      { id: expect.any(String), text: "Det virker ikke" },
    ]);
  });

  it("en leveringshændelse gemmes én gang, og en forsinket overskriver ikke en nyere", async () => {
    const acc = await seedAccount();
    const resendEmailId = randomUUID();
    await db.insert(sentEmails).values({
      resendEmailId,
      userId: acc.userId,
      emailType: "invoice",
      recipientEmail: "kunde@kunde.test",
      subject: "Faktura",
      latestStatus: "sent",
    } as never);
    const at = (minutes: number) =>
      new Date(Date.UTC(2026, 11, 1, 10, minutes));
    const data = { email_id: resendEmailId };
    const bounced = message("email.bounced", data, at(5));
    await bounced();
    await bounced();
    await message("email.delivered", data, at(1))();

    const events = await db
      .select({ type: emailEvents.eventType })
      .from(emailEvents)
      .where(eq(emailEvents.resendEmailId, resendEmailId));
    expect(events.map((e) => e.type).sort()).toEqual(["bounced", "delivered"]);
    const mail = await db.query.sentEmails.findFirst({
      where: eq(sentEmails.resendEmailId, resendEmailId),
    });
    expect(mail).toMatchObject({
      latestStatus: "bounced",
      deliveredAt: at(1),
      bouncedAt: at(5),
    });

    await message("email.opened", data, at(9))();
    const opened = await db.query.sentEmails.findFirst({
      where: eq(sentEmails.resendEmailId, resendEmailId),
    });
    expect(opened?.latestStatus).toBe("opened");
  });
});
