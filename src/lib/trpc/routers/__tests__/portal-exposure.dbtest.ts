/**
 * Kundeportalen: slettede fakturaer vises ikke, og login skelner ikke mellem store og små bogstaver.
 */
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { clientPortalAccess, invoices, timeEntries } from "@/lib/db/schema";

vi.mock("@/lib/resend", async (original) => ({
  ...(await original<typeof import("@/lib/resend")>()),
  resend: { emails: { send: vi.fn(async () => ({ data: { id: "x" } })) } },
}));

// Syntetisk nøgle: portal-links gemmes krypteret
vi.stubEnv("ENCRYPTION_KEY", "ab".repeat(32));

import { GET as appPdf } from "@/app/api/ext/invoices/[id]/pdf/route";
import { GET as portalPdf } from "@/app/api/portal/invoices/[id]/pdf/route";
import { GET as apiInvoice } from "@/app/api/v1/invoices/[id]/route";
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
  return { owner, client, access, portal, session, token };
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

describe.skipIf(!enabled)("kundeportalen: en kladde uden pris", () => {
  async function unpricedDraft() {
    const world = await openPortal();
    const { owner, client, portal, token } = world;
    const [entry] = await db
      .insert(timeEntries)
      .values({
        userId: owner.userId,
        organizationId: owner.orgId,
        clientId: client.id,
        description: "Forgotten",
        hours: "2.00",
        billableRate: null,
        date: new Date("2026-12-01T00:00:00Z"),
      } as never)
      .returning({ id: timeEntries.id });
    const api = webCaller(owner);
    const { invoice } = await api.invoices.generateFromTimeEntries({
      clientId: client.id,
      timeEntryIds: [entry.id],
    });
    const settle = (answer: { unitPrice: string } | { confirmZero: true }) =>
      api.invoices.setMissingPrices({
        id: invoice.id,
        lines: [{ timeEntryId: entry.id, ...answer }],
      });
    const pdf = (sessionToken: string, id = invoice.id) =>
      portalPdf(
        new NextRequest(`http://localhost/api/portal/invoices/${id}/pdf`, {
          headers: { authorization: `Bearer ${sessionToken}` },
        }),
        { params: Promise.resolve({ id }) },
      );
    // Det delte link åbnet igen: en ny session på samme adgang
    const reopen = async () =>
      (await portal.validateToken({ token })).sessionToken;
    return { ...world, invoice, settle, pdf, reopen };
  }

  it.each([
    ["prisen er sat", { unitPrice: "500" }, "1000.00"],
    ["0 er bekræftet", { confirmZero: true as const }, "0.00"],
  ])("vises og hentes først, når %s", async (_name, answer, amount) => {
    const { portal, session, invoice, settle, pdf, reopen } =
      await unpricedDraft();
    const old = session.sessionToken;

    for (const sessionToken of [old, await reopen()]) {
      expect(await portal.getInvoices({ sessionToken })).toEqual([]);
      expect(
        (await portal.getDashboard({ sessionToken })).invoices,
      ).toMatchObject({ total: 0, unpaid: 0 });
      await expect(
        portal.getInvoice({ sessionToken, invoiceId: invoice.id }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect((await pdf(sessionToken)).status).toBe(404);
    }

    await settle(answer);
    for (const sessionToken of [old, await reopen()]) {
      expect(
        (await portal.getInvoices({ sessionToken })).map((i) => i.amount),
      ).toEqual([amount]);
      expect(
        (await portal.getInvoice({ sessionToken, invoiceId: invoice.id })).id,
      ).toBe(invoice.id);
      const file = await pdf(sessionToken);
      expect(file.status).toBe(200);
      // Ingen mellemlagret PDF kan vise et ældre beløb
      expect(file.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("kan ikke hentes med portalens session ad sælgerens veje", async () => {
    const { session, invoice } = await unpricedDraft();
    const params = { params: Promise.resolve({ id: invoice.id }) };
    const request = () =>
      new NextRequest("http://localhost/api/x", {
        headers: { authorization: `Bearer ${session.sessionToken}` },
      });
    expect((await appPdf(request(), params)).status).toBe(401);
    expect((await apiInvoice(request(), params)).status).toBe(401);
  });

  it("skjuler hverken andre kladder eller udstedte fakturaer", async () => {
    const { owner, client, portal, session, invoice, pdf } =
      await unpricedDraft();
    const { sessionToken } = session;
    const draft = await seedInvoice(owner, client.id, { status: "draft" });
    expect(
      (await portal.getInvoices({ sessionToken })).map((i) => i.id),
    ).toEqual([draft.id]);
    expect((await pdf(sessionToken, draft.id)).status).toBe(200);

    // En faktura udstedt før spærringen, med samme linje uden pris
    await db
      .update(invoices)
      .set({ status: "sent" })
      .where(eq(invoices.id, invoice.id));
    expect(
      (await portal.getInvoices({ sessionToken })).map((i) => i.id).sort(),
    ).toEqual([draft.id, invoice.id].sort());
    expect((await pdf(sessionToken)).status).toBe(200);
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
