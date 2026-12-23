import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import {
  feedbackSubmissions,
  supportInboxes,
  supportMessages,
  supportTickets,
  users,
} from "@/lib/db/schema";
import { DELETED_USER_LABEL } from "@/lib/org-audit";
import {
  seedAccount,
  seedMember,
} from "@/lib/trpc/routers/ext/__tests__/fixture";

vi.mock("@/lib/storage/user-uploads", () => ({
  purgeUserUploads: vi.fn(async () => 0),
  collectUserStorageKeys: vi.fn(async () => []),
  purgeStorageKeys: vi.fn(async () => 0),
}));

const { deleteUserAccountCompletely } = await import("@/lib/account-deletion");

async function seedPerson() {
  // A member of a team: rows that belong to the team outlive the account
  const { userId, orgId } = await seedMember(await seedAccount("free"));
  const email = `${userId}@device.test`;
  const [inbox] = await db
    .insert(supportInboxes)
    .values({ email: `${randomUUID()}@inbox.test`, name: "Support" })
    .returning();
  // One ticket from the account, one from the same address without an account
  const tickets = await db
    .insert(supportTickets)
    .values(
      [userId, null].map((owner) => ({
        subject: "Hjælp",
        senderEmail: email,
        senderName: "Karen Kunde",
        userId: owner,
        organizationId: owner && orgId,
        inboxId: inbox.id,
      })),
    )
    .returning();
  await db.insert(supportMessages).values(
    tickets.flatMap(({ id }) => [
      {
        ticketId: id,
        direction: "inbound",
        fromEmail: email,
        fromName: "Karen Kunde",
        body: "Hej",
      },
      {
        ticketId: id,
        direction: "outbound",
        fromEmail: inbox.email,
        fromName: "Support",
        body: "Svar",
      },
    ]),
  );
  const [feedback] = await db
    .insert(feedbackSubmissions)
    .values({
      userId,
      organizationId: orgId,
      contactEmail: email,
      type: "bug",
      message: "Timeren stopper",
    })
    .returning();
  const ticketIds = tickets.map(({ id }) => id);
  const read = async () => ({
    tickets: await db.query.supportTickets.findMany({
      where: inArray(supportTickets.id, ticketIds),
    }),
    messages: await db.query.supportMessages.findMany({
      where: inArray(supportMessages.ticketId, ticketIds),
    }),
    feedback: await db.query.feedbackSubmissions.findFirst({
      where: eq(feedbackSubmissions.id, feedback.id),
    }),
  });
  return { userId, email, inbox, read };
}

const exists = async (id: string) =>
  !!(await db.query.users.findFirst({ where: eq(users.id, id) }));

describe.skipIf(process.env.TT_DB_TESTS !== "1")(
  "support and feedback after account deletion",
  () => {
    it("keeps the rows without name and address, and leaves others alone", async () => {
      const person = await seedPerson();
      const other = await seedPerson();
      const otherBefore = await other.read();

      await expect(
        deleteUserAccountCompletely(db, person.userId),
      ).resolves.toMatchObject({ outcome: "deleted" });

      expect(await exists(person.userId)).toBe(false);
      const after = await person.read();
      expect(after.tickets).toHaveLength(2);
      for (const ticket of after.tickets) {
        expect(ticket).toMatchObject({
          subject: "Hjælp",
          senderName: DELETED_USER_LABEL,
          userId: null,
        });
      }
      expect(after.messages).toHaveLength(4);
      expect(after.messages.map((m) => m.fromName).sort()).toEqual([
        DELETED_USER_LABEL,
        DELETED_USER_LABEL,
        "Support",
        "Support",
      ]);
      expect(after.feedback).toMatchObject({
        message: "Timeren stopper",
        contactEmail: null,
        userId: null,
      });
      expect(JSON.stringify(after)).not.toMatch(/Karen/);
      expect(JSON.stringify(after)).not.toContain(person.email);

      expect(await other.read()).toEqual(otherBefore);
    });

    it("changes nothing when the deletion fails", async () => {
      const person = await seedPerson();
      const before = await person.read();
      await db.execute(sql`
        CREATE FUNCTION test_block_delete() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'blocked by test'; END $$ LANGUAGE plpgsql`);
      await db.execute(
        sql.raw(
          `CREATE TRIGGER test_block_delete BEFORE DELETE ON "user" FOR EACH ROW WHEN (OLD.id = '${person.userId}') EXECUTE FUNCTION test_block_delete()`,
        ),
      );
      try {
        await expect(
          deleteUserAccountCompletely(db, person.userId),
        ).rejects.toThrow();
      } finally {
        await db.execute(sql`DROP TRIGGER test_block_delete ON "user"`);
        await db.execute(sql`DROP FUNCTION test_block_delete()`);
      }
      expect(await exists(person.userId)).toBe(true);
      expect(await person.read()).toEqual(before);
    });
  },
);
