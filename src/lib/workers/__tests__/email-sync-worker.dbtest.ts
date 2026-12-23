/**
 * Mail-synken mod en rigtig database og en falsk postkasse: UID-vejen henter
 * kun nye mails, én mail der fejler spærrer ikke for de andre, og to
 * samtidige kørsler tager ikke samme job.
 */

import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mailbox } from "@/lib/services/__tests__/fake-imapflow";

const failing = vi.hoisted(() => new Set<string>());
vi.hoisted(() => {
  process.env.ENCRYPTION_KEY ??= "a".repeat(64);
});
vi.mock("imapflow", async () => ({
  ImapFlow: (await import("@/lib/services/__tests__/fake-imapflow"))
    .FakeImapFlow,
}));
vi.mock("@/lib/services/thread-resolver", async (importActual) => {
  const actual =
    await importActual<typeof import("@/lib/services/thread-resolver")>();
  return {
    ...actual,
    resolveConversationId: vi.fn(
      async (...args: Parameters<typeof actual.resolveConversationId>) => {
        if (failing.has(args[0].subject)) throw new Error("kan ikke læses");
        return actual.resolveConversationId(...args);
      },
    ),
  };
});

import { db } from "@/lib/db";
import {
  clients,
  emailIntegrations,
  emailSyncQueue,
  emailThreads,
  tasks,
  users,
} from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { encrypt } from "@/lib/utils/encryption";
import {
  enqueueEmailSyncJob,
  processEmailSyncQueue,
} from "../email-sync-worker";

const enabled = process.env.TT_DB_TESTS === "1";

describe.skipIf(!enabled)("mail-synk", () => {
  let acc: Account;

  beforeEach(async () => {
    failing.clear();
    mailbox.fetched = [];
    mailbox.mails = [];
    mailbox.uidValidity = 1_700_000_000;
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation(() => {});
    }
    acc = await seedAccount();
    const domain = `${acc.userId}.test`;
    await db
      .update(users)
      .set({ aiAutonomyLevel: "manual" } as never)
      .where(eq(users.id, acc.userId));
    // En kendt kunde: hendes mails bliver altid til opgaver.
    await db.insert(clients).values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name: "Kunde ApS",
      email: `kunde@${domain}`,
    } as never);
    await db.insert(emailIntegrations).values({
      userId: acc.userId,
      imapHost: "imap.test",
      imapPort: 993,
      imapUsername: "u",
      imapPassword: encrypt("p"),
      imapUseSSL: true,
      targetMailbox: "INBOX",
      syncEnabled: true,
      clientDomainsOnly: false,
    } as never);
  });
  afterEach(async () => {
    await db
      .update(emailIntegrations)
      .set({ syncEnabled: false })
      .where(eq(emailIntegrations.userId, acc.userId));
    vi.restoreAllMocks();
  });

  const mail = (uid: number, subject: string) => ({
    uid,
    subject,
    messageId: `<${uid}.${acc.userId}@kunde.test>`,
    from: `kunde@${acc.userId}.test`,
  });
  const sync = async () => {
    await db
      .delete(emailSyncQueue)
      .where(eq(emailSyncQueue.userId, acc.userId));
    await enqueueEmailSyncJob(acc.userId, "incremental_sync");
    await processEmailSyncQueue();
  };
  const subjects = async () =>
    (
      await db
        .select({ subject: emailThreads.subject })
        .from(emailThreads)
        .where(eq(emailThreads.userId, acc.userId))
    )
      .map((t) => t.subject)
      .sort();
  const integration = async () =>
    db.query.emailIntegrations.findFirst({
      where: eq(emailIntegrations.userId, acc.userId),
    });

  it("anden kørsel henter kun de nye mails", async () => {
    mailbox.mails = [mail(501, "Forsiden"), mail(507, "Kontakt")];
    await sync();
    expect(await subjects()).toEqual(["Forsiden", "Kontakt"]);
    expect(await integration()).toMatchObject({
      uidValidity: 1_700_000_000,
      highestProcessedUid: 507,
    });

    mailbox.fetched = [];
    mailbox.mails.push(mail(510, "Prisliste"));
    await sync();
    expect(mailbox.fetched).toEqual([510]);
    expect(await subjects()).toEqual(["Forsiden", "Kontakt", "Prisliste"]);
  });

  it("får postkassen nyt uidValidity, begyndes der forfra uden dubletter", async () => {
    mailbox.mails = [mail(501, "Forsiden")];
    await sync();
    mailbox.uidValidity = 1_800_000_000;
    mailbox.mails = [{ ...mail(501, "Forsiden"), uid: 3 }, mail(4, "Ny mail")];
    await sync();
    expect(await subjects()).toEqual(["Forsiden", "Ny mail"]);
    expect(await integration()).toMatchObject({
      uidValidity: 1_800_000_000,
      highestProcessedUid: 4,
    });
  });

  it("et uidValidity uden for kolonnens område stopper ikke synken", async () => {
    mailbox.uidValidity = 4_000_000_000;
    mailbox.mails = [mail(501, "Forsiden")];
    await sync();
    expect(await subjects()).toEqual(["Forsiden"]);
    expect(await integration()).toMatchObject({
      lastSyncStatus: "success",
      uidValidity: null,
    });
  });

  it("en mail, der fejler, spærrer ikke for de andre og prøves igen", async () => {
    mailbox.mails = [
      mail(1, "Forsiden"),
      mail(2, "Dårlig mail"),
      mail(3, "Kontakt"),
    ];
    failing.add("Dårlig mail");
    await sync();
    expect(await subjects()).toEqual(["Forsiden", "Kontakt"]);
    expect((await integration())?.lastSyncStatus).toBe("success");

    failing.clear();
    await sync();
    expect(await subjects()).toEqual(["Dårlig mail", "Forsiden", "Kontakt"]);
  });

  it("en mail, der bliver ved med at fejle, opgives efter tre forsøg", async () => {
    mailbox.mails = [mail(1, "Forsiden"), mail(2, "Dårlig mail")];
    failing.add("Dårlig mail");
    await sync();
    await sync();
    await sync();
    expect((await integration())?.highestProcessedUid).toBe(2);
    mailbox.fetched = [];
    await sync();
    expect(mailbox.fetched).toEqual([]);
  });

  it("kan tråden ikke gemmes, gemmes opgaven heller ikke", async () => {
    mailbox.mails = [mail(1, "Forsiden")];
    vi.spyOn(db, "transaction").mockImplementationOnce(async (fn) => {
      await db.transaction(async (tx) => {
        await (fn as (t: unknown) => Promise<unknown>)(tx);
        throw new Error("forbindelsen røg");
      });
      return undefined as never;
    });
    await sync();
    const created = () =>
      db.select().from(tasks).where(eq(tasks.userId, acc.userId));
    expect(await created()).toHaveLength(0);
    await sync();
    expect(await created()).toHaveLength(1);
  });

  it("to samtidige kørsler tager jobbet én gang", async () => {
    mailbox.mails = [mail(1, "Forsiden")];
    await db
      .delete(emailSyncQueue)
      .where(eq(emailSyncQueue.userId, acc.userId));
    await enqueueEmailSyncJob(acc.userId, "incremental_sync");
    mailbox.clients = 0;
    await Promise.all([processEmailSyncQueue(), processEmailSyncQueue()]);
    expect(mailbox.clients).toBe(1);
    expect(
      await db.select().from(tasks).where(eq(tasks.userId, acc.userId)),
    ).toHaveLength(1);
  });

  it("en afsender med et meget langt navn bliver til én opgave", async () => {
    const long = mail(1, "Forsiden");
    mailbox.mails = [
      { ...long, from: `"${"Navn ".repeat(80)}" <${long.from}>` },
      mail(2, "Kontakt"),
    ];
    await sync();
    await sync();
    expect(await subjects()).toEqual(["Forsiden", "Kontakt"]);
    expect(
      await db.select().from(tasks).where(eq(tasks.userId, acc.userId)),
    ).toHaveLength(2);
  });
});
