/**
 * Who can create, see and change a client's portal access, and what is left
 * after it is switched off or deleted. Real database, no mail.
 *
 * Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md).
 */
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import {
  clientPortalAccess,
  clientPortalSessions,
  clients,
  portalActivityLogs,
} from "@/lib/db/schema";
import { hashToken } from "@/lib/security/token-hash";
import {
  type Account,
  seedAccount,
  seedCompanyProfile,
  seedMember,
  webCaller,
} from "../ext/__tests__/fixture";

const mail = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("@/lib/email/portal", async (orig) => ({
  ...(await orig<typeof import("@/lib/email/portal")>()),
  sendPortalInvitationEmail: mail.send,
}));

const enabled = process.env.TT_DB_TESTS === "1";
process.env.ENCRYPTION_KEY ??= "a".repeat(64);
const MISSING = "00000000-0000-4000-8000-000000000000";
const DAY = 86_400_000;

async function seedClient(acc: Account, email: string | null = "k@kunde.test") {
  const [row] = await db
    .insert(clients)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name: "Kunde",
      email,
    } as never)
    .returning();
  return row.id;
}

const rowOf = (id: string) =>
  db.query.clientPortalAccess.findFirst({
    where: eq(clientPortalAccess.id, id),
  });

const refused = (promise: Promise<unknown>, code: string) =>
  expect(promise).rejects.toMatchObject({ code });

describe.skipIf(!enabled)("clientPortalAccess", () => {
  let acc: Account;
  let clientId: string;
  let api: ReturnType<typeof webCaller>["clientPortalAccess"];

  beforeEach(async () => {
    mail.send.mockReset().mockResolvedValue(undefined);
    acc = await seedAccount();
    await seedCompanyProfile(acc);
    clientId = await seedClient(acc);
    api = webCaller(acc).clientPortalAccess;
  });

  const tokenOf = async (accessId: string) =>
    (await api.getPortalUrl({ accessId })).url.split("/portal/t/")[1];

  async function seedUse(accessId: string) {
    await db.insert(clientPortalSessions).values({
      portalAccessId: accessId,
      sessionTokenHash: hashToken(accessId),
      expiresAt: new Date(Date.now() + DAY),
    });
    await db.insert(portalActivityLogs).values({
      portalAccessId: accessId,
      freelancerId: acc.userId,
      action: "login",
    });
  }
  const sessionsOf = (accessId: string) =>
    db
      .select()
      .from(clientPortalSessions)
      .where(eq(clientPortalSessions.portalAccessId, accessId));

  it("creates a link access, stores only the hash and mails the link", async () => {
    const { access, isNew, emailSent } = await api.createTokenAccess({
      clientId,
      expiresInDays: 30,
      permissions: { canViewInvoices: false },
    });
    expect({ isNew, emailSent }).toEqual({ isNew: true, emailSent: true });

    const token = await tokenOf(access.id);
    const row = await rowOf(access.id);
    expect(row).toMatchObject({
      organizationId: acc.orgId,
      accessType: "token",
      accessTokenHash: hashToken(token),
      isActive: true,
      canViewInvoices: false,
      canViewProjects: true,
      canApproveTime: false,
    });
    expect(JSON.stringify(row)).not.toContain(token);
    expect(
      Math.round(((row?.tokenExpiresAt?.getTime() ?? 0) - Date.now()) / DAY),
    ).toBe(30);
    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(mail.send.mock.calls[0][0]).toMatchObject({
      to: "k@kunde.test",
      senderName: "Enhed ApS",
      accessType: "token",
      portalUrl: expect.stringContaining(`/portal/t/${token}`),
    });
  });

  it("creates the access when there is no address or the mail fails", async () => {
    const silent = await seedClient(acc, null);
    expect(await api.createTokenAccess({ clientId: silent })).toMatchObject({
      isNew: true,
      emailSent: false,
    });
    expect(mail.send).not.toHaveBeenCalled();

    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mail.send.mockRejectedValue(new Error("mail down"));
    expect(await api.createTokenAccess({ clientId })).toMatchObject({
      isNew: true,
      emailSent: false,
    });
    log.mockRestore();
  });

  it("replaces the link when access is created again", async () => {
    const first = await api.createTokenAccess({ clientId });
    const oldToken = await tokenOf(first.access.id);
    const second = await api.createTokenAccess({ clientId });
    expect(second.isNew).toBe(false);
    expect(second.access.id).toBe(first.access.id);
    expect(await tokenOf(first.access.id)).not.toBe(oldToken);

    await api.regenerateToken({ accessId: first.access.id });
    const row = await rowOf(first.access.id);
    expect(row?.accessTokenHash).toBe(
      hashToken(await tokenOf(first.access.id)),
    );
  });

  it("switches from link to password login and removes the link", async () => {
    const { access } = await api.createTokenAccess({ clientId });
    await api.createAccountAccess({
      clientId,
      email: "login@kunde.test",
      password: "hemmeligt-1",
    });
    const row = await rowOf(access.id);
    expect(row).toMatchObject({
      accessType: "account",
      email: "login@kunde.test",
      accessTokenHash: null,
      accessTokenEncrypted: null,
    });
    expect(await bcrypt.compare("hemmeligt-1", row?.passwordHash ?? "")).toBe(
      true,
    );
    expect(await api.getPortalUrl({ accessId: access.id })).toMatchObject({
      type: "account",
      url: expect.stringMatching(/\/portal\/login$/),
    });
  });

  it("creates a password login for a client without access", async () => {
    expect(
      await api.createAccountAccess({
        clientId,
        email: "login@kunde.test",
        password: "hemmeligt-1",
        permissions: { canApproveTime: true },
      }),
    ).toMatchObject({ isNew: true, access: { canApproveTime: true } });
  });

  it("never lists the token columns", async () => {
    await api.createTokenAccess({ clientId });
    const listed = [
      ...(await api.list({})),
      await api.getByClientId({ clientId }),
    ];
    expect(listed).toHaveLength(2);
    for (const row of listed) {
      expect(row).not.toHaveProperty("accessTokenHash");
      expect(row).not.toHaveProperty("accessTokenEncrypted");
      expect(row).not.toHaveProperty("emailVerificationTokenHash");
    }
  });

  it("changes only the permissions it is given", async () => {
    const { access } = await api.createTokenAccess({ clientId });
    await api.updatePermissions({
      accessId: access.id,
      canApproveTime: true,
      canViewPrepaid: false,
    });
    expect(await rowOf(access.id)).toMatchObject({
      canApproveTime: true,
      canViewPrepaid: false,
      canViewInvoices: true,
      canDownloadInvoices: true,
    });
  });

  it("signs the client out when access is switched off", async () => {
    const { access } = await api.createTokenAccess({ clientId });
    await seedUse(access.id);
    await api.deactivate({ accessId: access.id });
    expect(await sessionsOf(access.id)).toEqual([]);
    expect(await api.list({})).toEqual([]);
    expect(await api.list({ includeInactive: true })).toHaveLength(1);

    await api.reactivate({ accessId: access.id });
    expect(await api.list({})).toHaveLength(1);
  });

  it("removes sessions and activity with the access", async () => {
    const { access } = await api.createTokenAccess({ clientId });
    await seedUse(access.id);
    const accessId = access.id;
    expect(await api.getActivityLog({ accessId })).toHaveLength(1);
    expect(await api.getAllActivity({})).toHaveLength(1);

    await api.delete({ accessId });
    expect(await rowOf(accessId)).toBeUndefined();
    expect(await sessionsOf(accessId)).toEqual([]);
    expect(await api.getAllActivity({})).toEqual([]);
  });

  /** Every procedure that takes a client or an access id. */
  const calls = (
    caller: typeof api,
    ids: { clientId: string; accessId: string },
  ) => {
    const { accessId } = ids;
    return {
      getByClientId: () => caller.getByClientId({ clientId: ids.clientId }),
      createTokenAccess: () =>
        caller.createTokenAccess({ clientId: ids.clientId }),
      createAccountAccess: () =>
        caller.createAccountAccess({
          clientId: ids.clientId,
          email: "x@kunde.test",
          password: "hemmeligt-1",
        }),
      regenerateToken: () => caller.regenerateToken({ accessId }),
      updatePermissions: () =>
        caller.updatePermissions({ accessId, canApproveTime: true }),
      deactivate: () => caller.deactivate({ accessId }),
      reactivate: () => caller.reactivate({ accessId }),
      delete: () => caller.delete({ accessId }),
      getActivityLog: () => caller.getActivityLog({ accessId }),
      getPortalUrl: () => caller.getPortalUrl({ accessId }),
    };
  };

  it("refuses unknown ids and other organisations", async () => {
    const { access } = await api.createTokenAccess({ clientId });
    await seedUse(access.id);
    const before = await rowOf(access.id);
    const other = webCaller(await seedAccount()).clientPortalAccess;
    const attempts = [
      ...Object.values(calls(api, { clientId: MISSING, accessId: MISSING })),
      ...Object.values(calls(other, { clientId, accessId: access.id })),
    ];
    for (const attempt of attempts) await refused(attempt(), "NOT_FOUND");
    expect(await other.list({})).toEqual([]);
    expect(await other.getAllActivity({})).toEqual([]);
    expect(await rowOf(access.id)).toEqual(before);
  });

  it("limits a restricted member to their own clients", async () => {
    const visible = await seedClient(acc);
    const { access: hidden } = await api.createTokenAccess({ clientId });
    const { access: shown } = await api.createTokenAccess({
      clientId: visible,
    });
    await seedUse(hidden.id);
    await seedUse(shown.id);
    const before = await rowOf(hidden.id);
    const member = webCaller(
      await seedMember(acc, { clientIds: [visible] }),
    ).clientPortalAccess;

    for (const attempt of Object.values(
      calls(member, { clientId, accessId: hidden.id }),
    )) {
      await refused(attempt(), "FORBIDDEN");
    }
    expect(await rowOf(hidden.id)).toEqual(before);
    expect((await member.list({})).map((a) => a.id)).toEqual([shown.id]);
    expect(
      (await member.getAllActivity({})).map((l) => l.portalAccessId),
    ).toEqual([shown.id]);
  });
});
