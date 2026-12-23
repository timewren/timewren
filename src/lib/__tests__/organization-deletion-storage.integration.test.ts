import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";
import { prefixKey } from "@/lib/s3";
import {
  connectTestDb,
  isolatedTestDatabase,
  testPostgres,
} from "@/test/test-db";

// Sletning af en organisation mod det fulde skema: filerne i S3, som kun
// databasen kender, skal samles ind for HELE organisationen (også andre
// medlemmers e-mailvedhæftninger og feedbackbilleder), før rækkerne
// forsvinder. En anden organisations filer er kontrol og må ikke røres.

const mocks = vi.hoisted(() => ({
  purged: [] as string[],
  closeStripe: vi.fn(async () => ({ canceled: [], failed: [] })),
}));

vi.mock("@/lib/storage/user-uploads", async (orig) => ({
  ...(await orig<typeof import("@/lib/storage/user-uploads")>()),
  purgeStorageKeys: vi.fn(async (keys: string[]) => {
    mocks.purged.push(...keys);
    return keys.length;
  }),
}));
vi.mock("@/lib/billing/timewren-cancel", async (orig) => ({
  ...(await orig<typeof import("@/lib/billing/timewren-cancel")>()),
  closeTimewrenBillingForDeletedOrgs: mocks.closeStripe,
}));
vi.mock("@/lib/alunta", () => ({ alunta: { subscriptions: {} } }));

const { deleteOrganizationCompletely } = await import(
  "@/lib/organization-deletion"
);

const MAIL_DOOMED = "email-attachments/aaaaaaaa/aaaaaaaaaaaa";
const MAIL_KEEP = "email-attachments/bbbbbbbb/bbbbbbbbbbbb";
const FB_DOOMED = "11111111-1111-4111-8111-111111111111";
const FB_KEEP = "22222222-2222-4222-8222-222222222222";
const PHOTO_DOOMED = "2026/12/33333333-3333-4333-8333-333333333333.jpg";
const PHOTO_KEEP = "2026/12/44444444-4444-4444-8444-444444444444.jpg";

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "deleteOrganizationCompletely: filer i S3 (integration)",
  () => {
    const database = isolatedTestDatabase();
    const sql = testPostgres({ max: 2, database: database.name });
    const db = drizzle(sql, { schema });

    beforeAll(async () => {
      await database.create();
      await connectTestDb(sql);
      await db.insert(schema.users).values(
        ["owner", "colleague", "other"].map((id) => ({
          id,
          name: id,
          email: `${id}@example.test`,
        })),
      );
      await db.insert(schema.organizations).values([
        { id: "doomed", name: "Doomed ApS", slug: "doomed" },
        { id: "keep", name: "Keep ApS", slug: "keep" },
      ]);
      await db.insert(schema.members).values([
        { id: "m1", organizationId: "doomed", userId: "owner", role: "owner" },
        {
          id: "m2",
          organizationId: "doomed",
          userId: "colleague",
          role: "member",
        },
        { id: "m3", organizationId: "keep", userId: "other", role: "owner" },
      ]);
      const [doomedTask] = await db
        .insert(schema.tasks)
        .values({ userId: "colleague", organizationId: "doomed", title: "A" })
        .returning({ id: schema.tasks.id });
      const [keepTask] = await db
        .insert(schema.tasks)
        .values({ userId: "other", organizationId: "keep", title: "B" })
        .returning({ id: schema.tasks.id });
      const thread = (userId: string, taskId: string, storagePath: string) => ({
        userId,
        taskId,
        messageId: `<${storagePath}@example.test>`,
        subject: "Faktura",
        fromEmail: "sender@example.test",
        toEmails: ["inbox@example.test"],
        receivedDate: new Date(),
        attachments: [{ filename: "a.pdf", storagePath }],
      });
      await db
        .insert(schema.emailThreads)
        .values([
          thread("colleague", doomedTask.id, MAIL_DOOMED),
          thread("other", keepTask.id, MAIL_KEEP),
        ] as never);
      await db.insert(schema.feedbackSubmissions).values([
        {
          userId: "colleague",
          organizationId: "doomed",
          type: "bug",
          message: "x",
          screenshotKey: prefixKey(`feedback/${FB_DOOMED}.png`),
        },
        {
          userId: "other",
          organizationId: "keep",
          type: "bug",
          message: "y",
          screenshotKey: prefixKey(`feedback/${FB_KEEP}.png`),
        },
      ]);
      // Sagsbilleder (håndværk): project_files har ingen cascade på org
      for (const [userId, organizationId, photo] of [
        ["colleague", "doomed", PHOTO_DOOMED],
        ["other", "keep", PHOTO_KEEP],
      ]) {
        const [client] = await db
          .insert(schema.clients)
          .values({ userId, organizationId, name: "Kunde" })
          .returning({ id: schema.clients.id });
        const [project] = await db
          .insert(schema.projects)
          .values({ userId, organizationId, clientId: client.id, name: "Sag" })
          .returning({ id: schema.projects.id });
        await db.insert(schema.projectFiles).values({
          userId,
          organizationId,
          projectId: project.id,
          kind: "photo",
          filename: "foto.jpg",
          contentType: "image/jpeg",
          sizeBytes: 10,
          storageUrl: `/api/files/task-image/${photo}`,
        });
      }
    });

    afterAll(async () => {
      await sql.end();
      await database.drop();
    });

    it("samler andre medlemmers vedhæftninger, feedback- og sagsbilleder ind, men ikke den anden organisations", async () => {
      vi.spyOn(console, "info").mockImplementation(() => {});
      await expect(
        deleteOrganizationCompletely(db as never, {
          organizationId: "doomed",
          userId: "owner",
          confirmName: "Doomed ApS",
        }),
      ).resolves.toEqual({ outcome: "deleted" });

      expect([...mocks.purged].sort()).toEqual(
        [
          prefixKey(MAIL_DOOMED),
          prefixKey(`feedback/${FB_DOOMED}.png`),
          prefixKey(`uploads/images/${PHOTO_DOOMED}`),
        ].sort(),
      );
      // Organisationens rækker er væk; kontrollen står.
      expect(
        await db.query.organizations.findMany({ columns: { id: true } }),
      ).toEqual([{ id: "keep" }]);
      expect(
        await db.query.emailThreads.findMany({ columns: { userId: true } }),
      ).toEqual([{ userId: "other" }]);
      expect(
        await db.query.feedbackSubmissions.findMany({
          columns: { organizationId: true },
        }),
      ).toEqual([{ organizationId: "keep" }]);
      expect(
        await db.query.projectFiles.findMany({
          columns: { organizationId: true },
        }),
      ).toEqual([{ organizationId: "keep" }]);
      // Medlemmerne består som brugere.
      expect(
        await db.query.users.findFirst({
          where: eq(schema.users.id, "colleague"),
          columns: { id: true },
        }),
      ).toEqual({ id: "colleague" });
      expect(mocks.closeStripe).toHaveBeenCalledOnce();
    });
  },
);
