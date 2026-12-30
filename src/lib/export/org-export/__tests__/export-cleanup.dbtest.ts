/**
 * Eksportfiler må ikke overleve den organisation eller konto, de er lavet for,
 * og de slettes i alle versioner. Kører det rigtige job og de rigtige
 * sletninger mod Postgres. Lageret er en Map med versioner som i S3, hvor en
 * almindelig sletning kun lægger en markør ovenpå.
 *
 * Kører KUN med TT_DB_TESTS=1 (se docs/testing/timer-model-tests.md).
 */
import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import { eq, like, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => {
  process.env.S3_ENDPOINT = "https://s3.example.test";
  process.env.ENCRYPTION_KEY ??= "d".repeat(64);
  return {
    versions: new Map<string, string[]>(),
    listed: [] as string[],
    down: false,
    /** Filer, lageret bliver ved med at fejle på. */
    failing: new Set<string>(),
    /** Et lager som R2: ingen versioner og intet opslag af dem. */
    noVersions: false,
    next: 0,
    beforeStored: null as null | (() => Promise<unknown>),
    put(key: string) {
      const list = this.versions.get(key) ?? [];
      list.push(`v${++this.next}`);
      this.versions.set(key, list);
    },
  };
});

vi.mock("@/lib/s3", () => ({
  S3_BUCKET: "bucket",
  prefixKey: (k: string) => `timetrack/${k}`,
  getPublicUrl: (k: string) => `https://s3.example.test/bucket/timetrack/${k}`,
  s3: {
    async send(command: {
      constructor: { name: string };
      input: {
        Key?: string;
        Prefix?: string;
        Delete?: { Objects: { Key: string; VersionId?: string }[] };
      };
    }) {
      const { input } = command;
      const prefix = input.Prefix ?? "";
      switch (command.constructor.name) {
        case "ListObjectVersionsCommand":
          if (prefix.includes("data-exports")) store.listed.push(prefix);
          if (store.down || store.failing.has(prefix)) {
            throw new Error("lageret er nede");
          }
          if (store.noVersions) {
            throw Object.assign(new Error("not implemented"), {
              name: "NotImplemented",
            });
          }
          return {
            Versions: [...store.versions].flatMap(([Key, ids]) =>
              Key.startsWith(prefix)
                ? ids.map((VersionId) => ({ Key, VersionId }))
                : [],
            ),
            IsTruncated: false,
          };
        case "DeleteObjectsCommand":
          for (const { Key, VersionId } of input.Delete?.Objects ?? []) {
            const left = (store.versions.get(Key) ?? []).filter(
              (id) => id !== VersionId,
            );
            if (left.length) store.versions.set(Key, left);
            else store.versions.delete(Key);
          }
          return {};
        case "DeleteObjectCommand":
          if (store.noVersions) store.versions.delete(input.Key as string);
          else store.put(input.Key as string);
          return {};
        default:
          throw new Error(`uventet kald: ${command.constructor.name}`);
      }
    },
  },
}));
vi.mock("@aws-sdk/lib-storage", () => ({
  Upload: class {
    constructor(
      private readonly opts: { params: { Key: string; Body: Readable } },
    ) {}
    async done() {
      for await (const _chunk of this.opts.params.Body) {
        // indholdet er ligegyldigt her
      }
      await store.beforeStored?.();
      store.put(this.opts.params.Key);
    }
    async abort() {}
  },
}));

const mocks = vi.hoisted(() => ({
  mail: vi.fn(async () => {}),
  captureException: vi.fn(),
}));
vi.mock("@/lib/email/data-export", () => ({ sendDataExportReady: mocks.mail }));
vi.mock("@sentry/nextjs", async (orig) => ({
  ...(await orig<typeof import("@sentry/nextjs")>()),
  captureException: mocks.captureException,
}));
vi.mock("@/lib/billing/timewren-cancel", async (orig) => ({
  ...(await orig<typeof import("@/lib/billing/timewren-cancel")>()),
  closeTimewrenBillingForDeletedOrgs: async () => ({
    canceled: [],
    failed: [],
  }),
}));

import { deleteUserAccountCompletely } from "@/lib/account-deletion";
import { db } from "@/lib/db";
import {
  dataExportRequests,
  organizations,
  users,
  verifications,
} from "@/lib/db/schema";
import {
  buildOrganizationDeletionSql,
  deleteOrganizationCompletely,
} from "@/lib/organization-deletion";
import {
  type Account,
  seedAccount,
  seedMember,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { encryptSecret } from "@/lib/utils/encryption";
import { processOrgExports } from "../job";

const HOUR = 60 * 60 * 1000;
const keyOf = (id: string) => `timetrack/data-exports/${id}.zip`;
const entries = () =>
  db
    .select()
    .from(verifications)
    .where(like(verifications.identifier, "export-file%"));

type Request = typeof dataExportRequests.$inferInsert;

/** En eksport med to versioner af filen, som efter en ny upload af samme. */
async function seedExport(
  acc: Pick<Account, "userId"> & { orgId: string | null },
  values: Partial<Request> = {},
  { file = true } = {},
) {
  const [row] = await db
    .insert(dataExportRequests)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      requestType: "org_full",
      format: "zip",
      status: "ready",
      downloadTokenHash: randomUUID(),
      // Uden token sendes ingen mail
      downloadTokenEncrypted: encryptSecret(randomUUID()),
      expiresAt: new Date(Date.now() + 7 * 24 * HOUR),
      ...values,
    })
    .returning({ id: dataExportRequests.id });
  if (file) {
    store.put(keyOf(row.id));
    store.put(keyOf(row.id));
  }
  return row.id;
}

const statusOf = async (id: string) =>
  (
    await db.query.dataExportRequests.findFirst({
      where: eq(dataExportRequests.id, id),
      columns: { status: true },
    })
  )?.status;

/** Lad tiden gå for alt på listen. */
const passHours = (hours: number) =>
  db
    .update(verifications)
    .set({
      createdAt: sql`${verifications.createdAt} - ${`${hours} hours`}::interval`,
      updatedAt: sql`${verifications.updatedAt} - ${`${hours} hours`}::interval`,
    })
    .where(like(verifications.identifier, "export-file%"));

const deleteOrg = (acc: Account) =>
  deleteOrganizationCompletely(db, {
    organizationId: acc.orgId,
    userId: acc.userId,
    confirmName: "Enhed Org",
  });

describe.skipIf(process.env.TT_DB_TESTS !== "1")(
  "sletning af eksportfiler",
  () => {
    beforeEach(async () => {
      vi.unstubAllEnvs();
      vi.spyOn(console, "info").mockImplementation(() => {});
      vi.spyOn(console, "error").mockImplementation(() => {});
      store.versions.clear();
      store.listed = [];
      store.down = false;
      store.failing.clear();
      store.noVersions = false;
      store.beforeStored = null;
      mocks.mail.mockClear();
      mocks.captureException.mockClear();
      await db.delete(dataExportRequests);
      await db
        .delete(verifications)
        .where(like(verifications.identifier, "export-file%"));
    });

    it("slettes organisationen, slettes dens eksport i alle versioner, og kun dens", async () => {
      const acc = await seedAccount("free");
      const other = await seedAccount("free");
      const id = await seedExport(acc);
      const kept = await seedExport(other);
      // Samme begyndelse, men ikke eksporten
      store.put(`${keyOf(id)}.bak`);

      await deleteOrg(acc);
      expect((await processOrgExports(db)).errors).toEqual([]);

      expect(store.versions.has(keyOf(id))).toBe(false);
      expect(store.versions.get(keyOf(kept))).toHaveLength(2);
      expect(store.versions.has(`${keyOf(id)}.bak`)).toBe(true);
      expect(await statusOf(kept)).toBe("ready");
    });

    it("listen rummer kun eksportens id, og posten forsvinder, når filen er bekræftet væk", async () => {
      const acc = await seedAccount("free");
      const id = await seedExport(acc);
      await deleteOrg(acc);

      const [entry, ...rest] = await entries();
      expect(rest).toEqual([]);
      expect(entry).toMatchObject({
        id: `export-file:${id}`,
        identifier: "export-file",
        value: "{}",
      });
      expect(entry.expiresAt.getUTCFullYear()).toBe(9999);
      expect(Math.abs(entry.updatedAt.getTime() - Date.now())).toBeLessThan(
        60_000,
      );

      await processOrgExports(db);
      expect(store.versions.size).toBe(0);
      // Endnu ikke bekræftet: en eksport under sletningen kan gemme sin fil
      expect(await entries()).toHaveLength(1);
      await passHours(5);
      await processOrgExports(db);
      expect(await entries()).toEqual([]);
    });

    it("dukker filen op efter sletningen, slettes den, og posten bliver til næste kontrol", async () => {
      const acc = await seedAccount("free");
      const id = await seedExport(acc);
      await deleteOrg(acc);
      await processOrgExports(db);

      store.put(keyOf(id));
      await passHours(5);
      await processOrgExports(db);
      expect(store.versions.size).toBe(0);
      expect(await entries()).toHaveLength(1);
      await passHours(1);
      await processOrgExports(db);
      expect(await entries()).toEqual([]);
    });

    it("slettes kontoen, slettes brugerens egne eksporter også i et team, der består", async () => {
      const boss = await seedAccount("free");
      const member = await seedMember(boss);
      const own = await seedExport(member, { requestType: "user_full" });
      const bossOwn = await seedExport(boss);

      await expect(
        deleteUserAccountCompletely(db, member.userId, {
          skipRevenueCat: true,
        }),
      ).resolves.toBeDefined();
      await processOrgExports(db);

      expect(store.versions.has(keyOf(own))).toBe(false);
      expect(store.versions.get(keyOf(bossOwn))).toHaveLength(2);
      expect(await statusOf(bossOwn)).toBe("ready");
    });

    it("slettes kontoen, slettes eksporten af brugerens egen organisation", async () => {
      const acc = await seedAccount("free");
      const id = await seedExport(acc);
      await deleteUserAccountCompletely(db, acc.userId, {
        skipRevenueCat: true,
      });
      await processOrgExports(db);
      expect(store.versions.has(keyOf(id))).toBe(false);
    });

    it("en eksport, der er i gang under sletningen, efterlader ingen fil og sender ingen mail", async () => {
      const acc = await seedAccount("free");
      const id = await seedExport(acc, { status: "pending" }, { file: false });
      store.beforeStored = () => deleteOrg(acc);

      await processOrgExports(db);
      store.beforeStored = null;
      await processOrgExports(db);

      expect(store.versions.has(keyOf(id))).toBe(false);
      expect(mocks.mail).not.toHaveBeenCalled();
      expect(await statusOf(id)).toBeUndefined();
    });

    it("udløber linket, slettes alle versioner", async () => {
      const id = await seedExport(await seedAccount("free"), {
        expiresAt: new Date(Date.now() - HOUR),
      });
      await processOrgExports(db);
      expect(store.versions.size).toBe(0);
      expect(await statusOf(id)).toBe("expired");
    });

    it("filer, der bliver ved med at fejle, spærrer ikke for de andre udløbne", async () => {
      const acc = await seedAccount("free");
      const seedExpired = (hoursAgo: number) =>
        seedExport(acc, { expiresAt: new Date(Date.now() - hoursAgo * HOUR) });
      const bad = [await seedExpired(2), await seedExpired(2)];
      bad.push(await seedExpired(2));
      const good = [await seedExpired(1), await seedExpired(1)];
      good.push(await seedExpired(1));
      for (const id of bad) store.failing.add(keyOf(id));

      await processOrgExports(db);
      await processOrgExports(db);
      expect([...store.versions.keys()].sort()).toEqual(bad.map(keyOf).sort());
      for (const id of [...bad, ...good]) {
        expect(await statusOf(id)).toBe("expired");
      }
      const waiting = (await entries()).map(({ id }) => id);
      for (const id of bad) expect(waiting).toContain(`export-file:${id}`);

      store.failing.clear();
      await passHours(1);
      await processOrgExports(db);
      expect(store.versions.size).toBe(0);
    });

    it("i et lager uden versioner slettes filen både ved udløb og med kontoen", async () => {
      store.noVersions = true;
      const acc = await seedAccount("free");
      await seedExport(acc);
      const expired = await seedExport(await seedAccount("free"), {
        expiresAt: new Date(Date.now() - HOUR),
      });
      const kept = await seedExport(await seedAccount("free"));
      await deleteOrg(acc);

      expect((await processOrgExports(db)).errors).toEqual([]);
      expect([...store.versions.keys()]).toEqual([keyOf(kept)]);
      expect(await statusOf(expired)).toBe("expired");
      await passHours(5);
      await processOrgExports(db);
      expect(await entries()).toEqual([]);
    });

    it("svarer lageret ikke i dagevis, slettes kontoen alligevel, og filen slettes, når det svarer", async () => {
      const acc = await seedAccount("free");
      const id = await seedExport(acc);
      store.down = true;
      await expect(
        deleteUserAccountCompletely(db, acc.userId, { skipRevenueCat: true }),
      ).resolves.toEqual({ outcome: "deleted" });

      for (let day = 0; day < 5; day++) {
        const { errors } = await processOrgExports(db);
        expect(errors).toHaveLength(1);
        expect(await entries()).toHaveLength(1);
        await passHours(24);
      }
      // Meldt uden id, organisation eller mail
      const reported = mocks.captureException.mock.calls.map(([e]) =>
        String(e),
      );
      expect(reported).toHaveLength(5);
      for (const text of reported) {
        expect(text).toContain("Sletning af eksport: lageret er nede");
        for (const secret of [id, acc.orgId, acc.userId, "device.test"]) {
          expect(text).not.toContain(secret);
        }
      }

      store.down = false;
      await processOrgExports(db);
      expect(store.versions.size).toBe(0);
    });

    it("en fil, der ikke kan slettes, holder ikke nye eksporter tilbage", async () => {
      const gone = await seedAccount("free");
      for (let i = 0; i < 5; i++) await seedExport(gone);
      await deleteOrg(gone);
      const fresh = await seedExport(
        await seedAccount("free"),
        { status: "pending" },
        { file: false },
      );
      store.down = true;

      const res = await processOrgExports(db);
      expect(res.succeeded).toBe(1);
      expect(await statusOf(fresh)).toBe("ready");
      // Holder op efter tre fejl; de andre tages næste gang
      expect(store.listed).toHaveLength(3);
      expect(await entries()).toHaveLength(5);
    });

    it("ruller sletningen tilbage, står filen, og den kan stadig hentes", async () => {
      const acc = await seedAccount("free");
      const id = await seedExport(acc);
      await expect(
        db.transaction(async (tx) => {
          await tx.execute(
            sql.raw(buildOrganizationDeletionSql(acc.orgId, acc.userId)),
          );
          throw new Error("noget gik galt");
        }),
      ).rejects.toThrow("noget gik galt");

      await processOrgExports(db);
      expect(await entries()).toEqual([]);
      expect(store.versions.get(keyOf(id))).toHaveLength(2);
      expect(await statusOf(id)).toBe("ready");
      expect(
        await db.query.organizations.findFirst({
          where: eq(organizations.id, acc.orgId),
          columns: { id: true },
        }),
      ).toBeDefined();
    });

    it("to samtidige kørsler tager hver post én gang", async () => {
      const acc = await seedAccount("free");
      const ids: string[] = [];
      for (let i = 0; i < 8; i++) ids.push(await seedExport(acc));
      await deleteOrg(acc);

      const results = await Promise.all([
        processOrgExports(db),
        processOrgExports(db),
      ]);
      expect(results.flatMap((r) => r.errors)).toEqual([]);
      expect(store.versions.size).toBe(0);
      expect([...store.listed].sort()).toEqual(ids.map(keyOf).sort());
    });

    it("en post, som en anden kørsel er i gang med, springes over uden at vente", async () => {
      const acc = await seedAccount("free");
      const held = await seedExport(acc);
      const free = await seedExport(acc);
      await deleteOrg(acc);

      const done = await db.transaction(async (tx) => {
        await tx
          .select({ id: verifications.id })
          .from(verifications)
          .where(eq(verifications.id, `export-file:${held}`))
          .for("update");
        return Promise.race([
          // Den anden kørsel skal have sin egen forbindelse
          processOrgExports(db).then(() => true),
          new Promise<false>((resolve) =>
            setTimeout(() => resolve(false), 5_000),
          ),
        ]);
      });
      expect(done).toBe(true);
      expect(store.listed).toEqual([keyOf(free)]);
      expect(store.versions.has(keyOf(held))).toBe(true);
    });

    it("et tomt eller forkert id når aldrig lageret", async () => {
      const good = await seedExport(await seedAccount("free"));
      const past = new Date(Date.now() - HOUR);
      const bad = ["", ".zip", "../profile/user1", `${good}/../x`, " ", "%"];
      await db.insert(verifications).values(
        bad.map((id) => ({
          id: `export-file:${id}`,
          identifier: "export-file",
          value: "{}",
          expiresAt: new Date("9999-12-31T00:00:00Z"),
          createdAt: past,
          updatedAt: past,
        })),
      );
      const { errors } = await processOrgExports(db);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors[0].error).toContain("Ugyldigt eksport-id");
      await processOrgExports(db);
      expect(store.listed).toEqual([]);
      expect(store.versions.get(keyOf(good))).toHaveLength(2);
      expect(await entries()).toHaveLength(bad.length);
    });

    it.each(["ready", "downloaded", "pending", "processing"])(
      "en eksport med status %s røres ikke, selv om den fejlagtigt står på listen",
      async (status) => {
        // pending bygges i samme kørsel; organisationen er derfor en, der findes
        const id = await seedExport(await seedAccount("free"), {
          status,
          processedAt: new Date(),
        });
        const past = new Date(Date.now() - 5 * HOUR);
        await db.insert(verifications).values({
          id: `export-file:${id}`,
          identifier: "export-file",
          value: "{}",
          expiresAt: new Date("9999-12-31T00:00:00Z"),
          createdAt: past,
          updatedAt: past,
        });
        await processOrgExports(db);
        expect(store.versions.get(keyOf(id))?.length).toBeGreaterThanOrEqual(2);
        expect(await entries()).toEqual([]);
      },
    );

    it("en eksport, der gik i stå efter upload, får sin fil slettet", async () => {
      const id = await seedExport(await seedAccount("free"), {
        status: "processing",
        createdAt: new Date(Date.now() - 5 * HOUR),
        processedAt: new Date(Date.now() - 4 * HOUR),
      });
      await processOrgExports(db);
      await processOrgExports(db);
      expect(await statusOf(id)).toBe("failed");
      expect(store.versions.has(keyOf(id))).toBe(false);
    });

    it("ventetid i køen tæller ikke som gået i stå", async () => {
      const id = await seedExport(
        await seedAccount("free"),
        { status: "pending", createdAt: new Date(Date.now() - 5 * HOUR) },
        { file: false },
      );
      // En anden server kører jobbet, mens filen bliver gemt
      store.beforeStored = async () => {
        store.beforeStored = null;
        await processOrgExports(db);
      };
      await processOrgExports(db);
      expect(await statusOf(id)).toBe("ready");
      await processOrgExports(db);
      expect(store.versions.has(keyOf(id))).toBe(true);
      expect(mocks.mail).toHaveBeenCalledOnce();
    });

    it("fejler noget efter, at eksporten er klar, kan den stadig hentes", async () => {
      const id = await seedExport(
        await seedAccount("free"),
        { status: "pending" },
        { file: false },
      );
      // Først efter, at filen er gemt: opslaget af modtageren fejler
      store.beforeStored = async () => {
        vi.spyOn(db.query.users, "findFirst").mockImplementationOnce(() => {
          throw new Error("databasen svarede ikke");
        });
      };
      expect((await processOrgExports(db)).failed).toBe(1);
      store.beforeStored = null;
      await processOrgExports(db);
      expect(await statusOf(id)).toBe("ready");
      expect(store.versions.has(keyOf(id))).toBe(true);
    });

    it("med delt database lader den anden instans listen stå", async () => {
      const acc = await seedAccount("free");
      const id = await seedExport(acc);
      await deleteOrg(acc);
      vi.stubEnv("SHARED_PROD_DB", "1");
      await processOrgExports(db);
      expect(store.versions.has(keyOf(id))).toBe(true);
      expect(await entries()).toHaveLength(1);
    });

    it("gamle eksporter (JSON og CSV) har ingen fil og kommer ikke på listen", async () => {
      const acc = await seedAccount("free");
      await seedExport(acc, { requestType: "gdpr_full" }, { file: false });
      await deleteUserAccountCompletely(db, acc.userId, {
        skipRevenueCat: true,
      });
      expect(await entries()).toEqual([]);
      expect(
        await db.query.users.findFirst({
          where: eq(users.id, acc.userId),
          columns: { id: true },
        }),
      ).toBeUndefined();
    });
  },
);
