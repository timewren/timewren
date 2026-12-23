/**
 * Et nyt portallink eller en ny adgangskode afslutter kundens gamle
 * portal-sessioner.
 */

import { randomInt } from "node:crypto";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.ENCRYPTION_KEY ??= "d".repeat(64);
});
vi.mock("@/lib/email/portal", () => ({
  sendPortalInvitationEmail: vi.fn(async () => {}),
}));

import { GET as invoicePdf } from "@/app/api/portal/invoices/[id]/pdf/route";
import { db } from "@/lib/db";
import { clientPortalSessions, clients } from "@/lib/db/schema";
import { deviceCaller, seedAccount, webCaller } from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";
const DAY = 86_400_000;

/** En kunde i portalen; egen IP pr. kald, så rate limits ikke deles. */
const visitor = () =>
  deviceCaller("web/1.0.0", `198.51.100.${randomInt(1, 250)}`).publicPortal;

async function seedPortal() {
  const account = await seedAccount();
  const [client] = await db
    .insert(clients)
    .values({
      userId: account.userId,
      organizationId: account.orgId,
      name: "Portalkunde",
    } as never)
    .returning();
  const portal = webCaller(account).clientPortalAccess;
  /** Token fra det link, freelanceren sender til kunden. */
  const linkToken = async (accessId: string) => {
    const link = JSON.stringify(await portal.getPortalUrl({ accessId }));
    return /\/portal\/t\/([\w-]+)/.exec(link)?.[1] ?? "";
  };
  return { clientId: client.id, portal, linkToken };
}

const openLink = async (token: string) =>
  (await visitor().validateToken({ token })).sessionToken;

const canRead = (sessionToken: string) =>
  visitor()
    .getInvoices({ sessionToken })
    .then(
      () => true,
      (error) => {
        if (error.code === "FORBIDDEN") return false;
        throw error;
      },
    );

describe.runIf(enabled)("kundeportal: nyt link eller ny adgangskode", () => {
  it("regenerateToken afslutter sessioner fra det gamle link", async () => {
    const { clientId, portal, linkToken } = await seedPortal();
    const { access } = await portal.createTokenAccess({ clientId });
    const session = await openLink(await linkToken(access.id));
    expect(await canRead(session)).toBe(true);

    await portal.regenerateToken({ accessId: access.id });

    expect(await canRead(session)).toBe(false);
    const pdf = await invoicePdf(
      new NextRequest(`https://app.test/pdf?session=${session}`),
      { params: Promise.resolve({ id: crypto.randomUUID() }) },
    );
    expect(pdf.status).toBe(401);
    const renewed = await openLink(await linkToken(access.id));
    expect(await canRead(renewed)).toBe(true);
  });

  it("et nyt link eller login på en eksisterende adgang gør det samme", async () => {
    const { clientId, portal, linkToken } = await seedPortal();
    const { access } = await portal.createTokenAccess({ clientId });
    const first = await openLink(await linkToken(access.id));

    await portal.createTokenAccess({ clientId });
    expect(await canRead(first)).toBe(false);

    const second = await openLink(await linkToken(access.id));
    const email = `${clientId}@kunde.test`;
    await portal.createAccountAccess({
      clientId,
      email,
      password: "foerste-kode",
    });
    expect(await canRead(second)).toBe(false);

    const { sessionToken: third } = await visitor().login({
      email,
      password: "foerste-kode",
    });
    expect(await canRead(third)).toBe(true);
    await portal.createAccountAccess({
      clientId,
      email,
      password: "anden-kode",
    });
    expect(await canRead(third)).toBe(false);
  });

  it("andre kunders sessioner er uberørte", async () => {
    const one = await seedPortal();
    const two = await seedPortal();
    const { access } = await one.portal.createTokenAccess({
      clientId: one.clientId,
    });
    const other = await two.portal.createTokenAccess({
      clientId: two.clientId,
    });
    const session = await openLink(await two.linkToken(other.access.id));

    await one.portal.regenerateToken({ accessId: access.id });

    expect(await canRead(session)).toBe(true);
  });

  it("en session lever ikke længere end linket", async () => {
    const { clientId, portal, linkToken } = await seedPortal();
    const { access } = await portal.createTokenAccess({
      clientId,
      expiresInDays: 2,
    });
    const { expiresAt } = await visitor().validateToken({
      token: await linkToken(access.id),
    });
    const stored = await db.query.clientPortalSessions.findFirst({
      where: eq(clientPortalSessions.portalAccessId, access.id),
    });
    for (const value of [expiresAt, stored?.expiresAt]) {
      expect(value?.getTime()).toBeLessThanOrEqual(Date.now() + 2 * DAY);
    }

    // Uden udløb på linket gælder de 30 dage som før.
    await portal.regenerateToken({ accessId: access.id });
    const open = await visitor().validateToken({
      token: await linkToken(access.id),
    });
    expect(open.expiresAt.getTime()).toBeGreaterThan(Date.now() + 29 * DAY);
  });
});
