/** Baggrundsjob for en bruger med flere organisationer bruger den primære. */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

const inbox = vi.hoisted(() => ({ emails: [] as unknown[] }));
vi.mock("@/lib/services/imap-client", () => ({
  ImapClientService: class {
    fetchNewEmails = async () => ({
      messages: inbox.emails,
      highestUid: 1,
      uidValidity: 1,
    });
  },
}));

import { learnMatchingRule } from "@/lib/calendar/matching";
import { db } from "@/lib/db";
import {
  calendarMatchingRules,
  emailIntegrations,
  members,
  tasks,
} from "@/lib/db/schema";
import { seedClient } from "@/lib/trpc/routers/__tests__/db-seed";
import { seedAccount } from "@/lib/trpc/routers/ext/__tests__/fixture";
import {
  enqueueEmailSyncJob,
  processEmailSyncQueue,
} from "../email-sync-worker";

const enabled = process.env.TT_DB_TESTS === "1";

/** Ejer af én organisation og menigt medlem af en anden, som ligger forrest. */
async function memberOfTwo() {
  const account = await seedAccount();
  const other = await seedAccount();
  await db.insert(members).values({
    id: randomUUID(),
    organizationId: other.orgId,
    userId: account.userId,
    role: "member",
    createdAt: new Date(),
  });
  // Genindsat til sidst, så rækkefølgen i tabellen peger på den forkerte
  const own = and(
    eq(members.userId, account.userId),
    eq(members.organizationId, account.orgId),
  );
  const [row] = await db.delete(members).where(own).returning();
  await db.insert(members).values(row);
  return { account, other };
}

describe.runIf(enabled)("organisation i baggrundsjob", () => {
  it("lægger opgaver fra mail i den primære organisation", async () => {
    const { account } = await memberOfTwo();
    await seedClient(account, {
      name: "Mailkunde",
      email: "kunde@mailkunde.test",
    });
    await db.insert(emailIntegrations).values({
      userId: account.userId,
      imapHost: "imap.eksempel.test",
      imapPort: 993,
      imapUsername: "u",
      imapPassword: "p",
    } as never);
    inbox.emails = [
      {
        messageId: `<${randomUUID()}@mailkunde.test>`,
        uid: 1,
        references: [],
        subject: "Kan du rette forsiden?",
        from: { email: "kunde@mailkunde.test", name: "Kunde" },
        to: [],
        cc: [],
        receivedDate: new Date(),
        bodyText: "Kan du rette teksten på forsiden inden fredag?",
        bodyHtml: "",
        attachments: [],
        headers: {
          autoSubmitted: null,
          xAutoResponseSuppress: null,
          precedence: null,
        },
      },
    ];

    await enqueueEmailSyncJob(account.userId, "incremental_sync");
    await processEmailSyncQueue();

    const created = await db
      .select({ organizationId: tasks.organizationId })
      .from(tasks)
      .where(eq(tasks.userId, account.userId));
    expect(created).toEqual([{ organizationId: account.orgId }]);
  });

  it("gemmer lærte kalenderregler i den primære organisation", async () => {
    const { account } = await memberOfTwo();
    const client = await seedClient(account);
    await learnMatchingRule(account.userId, "Møde", client.id);
    const [rule] = await db
      .select()
      .from(calendarMatchingRules)
      .where(eq(calendarMatchingRules.userId, account.userId));
    expect(rule.organizationId).toBe(account.orgId);
  });
});
