/**
 * Kontosletning og sagsbilleder (håndværk) mod en rigtig Postgres: kun
 * billeder i de organisationer, der slettes med kontoen, udpeges til
 * sletning i lageret. En anden organisations billeder må aldrig komme med,
 * heller ikke når samme bruger har lagt dem op dér som medlem.
 */

import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { clients, projectFiles, projects } from "@/lib/db/schema";
import { prefixKey } from "@/lib/s3";
import {
  type Account,
  seedAccount,
  seedMember,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { taskImageKeyFromUrl } from "@/lib/upload/s3";
import { collectUserStorageKeys } from "../user-uploads";

const enabled = process.env.TT_DB_TESTS === "1";

async function seedPhoto(org: Account, uploader: Account) {
  const [client] = await db
    .insert(clients)
    .values({
      userId: org.userId,
      organizationId: org.orgId,
      name: "Kunde",
    } as never)
    .returning();
  const [project] = await db
    .insert(projects)
    .values({
      userId: org.userId,
      organizationId: org.orgId,
      clientId: client.id,
      name: "Sag",
    } as never)
    .returning();
  const url = `/api/files/task-image/2026/12/${randomUUID()}.jpg`;
  await db.insert(projectFiles).values({
    organizationId: org.orgId,
    projectId: project.id,
    userId: uploader.userId,
    kind: "photo",
    filename: "foto.jpg",
    contentType: "image/jpeg",
    sizeBytes: 10,
    storageUrl: url,
  } as never);
  // Samme nøgle som lageret bruger (miljøets præfiks inkluderet)
  return prefixKey(taskImageKeyFromUrl(url) ?? "");
}

describe.skipIf(!enabled)("collectUserStorageKeys: sagsbilleder", () => {
  it("udpeger kun billeder i de organisationer, der slettes", async () => {
    const solo = await seedAccount();
    const other = await seedAccount();
    // Brugeren er også medlem i en anden org og har lagt et billede op dér
    const asMember = await seedMember(other);
    const ownKey = await seedPhoto(solo, solo);
    const otherKey = await seedPhoto(other, other);
    const memberKey = await seedPhoto(other, asMember);

    const keys = await collectUserStorageKeys(db, solo.userId, [solo.orgId]);
    const jobKeys = keys.filter((k) =>
      [ownKey, otherKey, memberKey].includes(k),
    );
    expect(jobKeys).toEqual([ownKey]);

    // Medlemmet sletter sin konto: den anden orgs billeder bliver liggende
    const memberKeys = await collectUserStorageKeys(db, asMember.userId, []);
    expect(memberKeys).not.toContain(memberKey);
    expect(memberKeys).not.toContain(otherKey);
  });
});
