/** Portalen viser kun de felter, kunden skal se. */
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.ENCRYPTION_KEY ??= "0".repeat(64);
});

import { db } from "@/lib/db";
import { timeApprovalRequests } from "@/lib/db/schema";
import {
  deviceCaller,
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { seedClient, seedEntry, seedProject } from "./db-seed";

const enabled = process.env.TT_DB_TESTS === "1";

let visitor = 0;
async function openPortal(permissions?: {
  canViewTimeEntries: boolean;
  canApproveTime: boolean;
}) {
  const account = await seedAccount();
  const client = await seedClient(account);
  const project = await seedProject(account, client.id, {
    name: "Projekt",
    status: "active",
    hourlyRate: "777.00",
    budgetHours: "40.00",
    urlPatterns: ["*intern.test*"],
  } as never);
  const entry = await seedEntry(account, {
    clientId: client.id,
    projectId: project.id,
  });
  await db.insert(timeApprovalRequests).values({
    userId: account.userId,
    organizationId: account.orgId,
    clientId: client.id,
    entryIds: [entry.id],
    type: "entries",
    status: "pending",
  } as never);
  const web = webCaller(account);
  const { access } = await web.clientPortalAccess.createTokenAccess({
    clientId: client.id,
    permissions,
  });
  const url = await web.clientPortalAccess.getPortalUrl({
    accessId: access.id,
  });
  const token = /([\w-]{40,})/.exec(JSON.stringify(url))?.[1] ?? "";
  visitor += 1;
  const portal = deviceCaller("web/1.0.0", `203.0.113.${visitor}`).publicPortal;
  const { sessionToken } = await portal.validateToken({ token });
  return { portal, sessionToken, project };
}

const PUBLIC_FIELDS = [
  "description",
  "endDate",
  "id",
  "name",
  "startDate",
  "status",
];

describe.runIf(enabled)("felter i kundeportalen", () => {
  it("sender ikke satser, budgetter og matchregler med projekter", async () => {
    const { portal, sessionToken, project } = await openPortal();
    const [listed] = await portal.getProjects({ sessionToken });
    const single = await portal.getProject({
      sessionToken,
      projectId: project.id,
    });
    expect(Object.keys(listed).sort()).toEqual(PUBLIC_FIELDS);
    expect(Object.keys(single).sort()).toEqual(PUBLIC_FIELDS);
    expect(listed).toMatchObject({ name: "Projekt", status: "active" });
  });

  it("viser kun tid til godkendelse med adgang til tid", async () => {
    const closed = await openPortal({
      canViewTimeEntries: false,
      canApproveTime: false,
    });
    await expect(
      closed.portal.getMyApprovalRequests({
        sessionToken: closed.sessionToken,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    for (const [canViewTimeEntries, canApproveTime] of [
      [true, false],
      [false, true],
    ]) {
      const open = await openPortal({ canViewTimeEntries, canApproveTime });
      const [request] = await open.portal.getMyApprovalRequests({
        sessionToken: open.sessionToken,
      });
      expect(request.entries).toHaveLength(1);
      expect(request).not.toHaveProperty("userId");
    }
  });
});
