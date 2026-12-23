/**
 * Kundeportalen: slettede fakturaer vises ikke, og login skelner ikke mellem store og små bogstaver.
 */
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { clientPortalAccess } from "@/lib/db/schema";

vi.mock("@/lib/resend", async (original) => ({
  ...(await original<typeof import("@/lib/resend")>()),
  resend: { emails: { send: vi.fn(async () => ({ data: { id: "x" } })) } },
}));

// Syntetisk nøgle: portal-links gemmes krypteret
vi.stubEnv("ENCRYPTION_KEY", "ab".repeat(32));

import { hashToken } from "@/lib/security/token-hash";
import {
  deviceCaller,
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { seedClient, seedInvoice } from "./db-seed";

const enabled = process.env.TT_DB_TESTS === "1";

async function openPortal(tokenExpiresAt: Date | null = null) {
  const owner = await seedAccount();
  const client = await seedClient(owner);
  const token = `portal-${crypto.randomUUID()}`;
  const [access] = await db
    .insert(clientPortalAccess)
    .values({
      clientId: client.id,
      freelancerId: owner.userId,
      organizationId: owner.orgId,
      accessType: "token",
      accessTokenHash: hashToken(token),
      tokenExpiresAt,
    })
    .returning();
  // Hver test sin IP, så rate-limit på portal-login ikke deles
  const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.7`;
  const portal = deviceCaller("web", ip).publicPortal;
  const session = await portal.validateToken({ token });
  return { owner, client, access, portal, session };
}

describe.skipIf(!enabled)("kundeportalen: indhold", () => {
  it("viser ikke slettede fakturaer", async () => {
    const { owner, client, portal, session } = await openPortal();
    const sent = await seedInvoice(owner, client.id, { status: "sent" });
    const gone = await seedInvoice(owner, client.id, { status: "deleted" });
    const auth = { sessionToken: session.sessionToken };
    const list = await portal.getInvoices(auth);
    expect(list.map((i) => i.id)).toEqual([sent.id]);
    await expect(
      portal.getInvoice({ ...auth, invoiceId: gone.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe.skipIf(!enabled)("kundeportalen: login", () => {
  const password = "synthetic-password-1";

  it("virker med store bogstaver i den mail, adgangen oprettes med", async () => {
    const { owner, client, access, portal } = await openPortal();
    const email = `Kunde-${crypto.randomUUID()}@Device.test`;
    await webCaller(owner).clientPortalAccess.createAccountAccess({
      clientId: client.id,
      email,
      password,
    });
    const login = await portal.login({ email, password });
    expect(login.access.id).toBe(access.id);
    const [row] = await db
      .select({ email: clientPortalAccess.email })
      .from(clientPortalAccess)
      .where(eq(clientPortalAccess.id, access.id));
    expect(row.email).toBe(email.toLowerCase());
  });

  it("virker for en adgang, der allerede er gemt med store bogstaver", async () => {
    const { owner, client, access, portal } = await openPortal();
    const email = `Kunde-${crypto.randomUUID()}@Device.test`;
    await webCaller(owner).clientPortalAccess.createAccountAccess({
      clientId: client.id,
      email,
      password,
    });
    await db
      .update(clientPortalAccess)
      .set({ email })
      .where(eq(clientPortalAccess.id, access.id));
    const login = await portal.login({ email: email.toLowerCase(), password });
    expect(login.access.id).toBe(access.id);
  });

  it("vælger adgangen med små bogstaver, når begge skrivemåder findes", async () => {
    const upper = await openPortal();
    const lower = await openPortal();
    const email = `Kunde-${crypto.randomUUID()}@Device.test`;
    for (const { owner, client } of [upper, lower]) {
      await webCaller(owner).clientPortalAccess.createAccountAccess({
        clientId: client.id,
        email,
        password,
      });
    }
    await db
      .update(clientPortalAccess)
      .set({ email })
      .where(eq(clientPortalAccess.id, upper.access.id));
    for (const typed of [email, email.toLowerCase()]) {
      const login = await upper.portal.login({ email: typed, password });
      expect(login.access.id).toBe(lower.access.id);
    }
  });
});
