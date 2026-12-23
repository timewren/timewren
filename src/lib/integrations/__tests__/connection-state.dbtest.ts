/**
 * Sundhedssiden siger kun "forbind igen", når brugeren skal gøre noget: et
 * afvist login skrives én gang, en midlertidig fejl slet ikke, og et login
 * der virker igen, rydder beskeden.
 */

import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.ENCRYPTION_KEY ??= "a".repeat(64);
});
vi.mock("@/lib/cron/log-cron-run", () => ({
  withCronLogging:
    (_name: string, handler: (request: Request) => Promise<unknown>) =>
    (request: Request) =>
      handler(request),
}));

import { GET as invoiceSync } from "@/app/api/cron/invoice-sync/route";
import { db } from "@/lib/db";
import {
  calendarConnections,
  clients,
  integrationSyncLogs,
  invoices,
  users,
} from "@/lib/db/schema";
import {
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { encrypt } from "@/lib/utils/encryption";
import { BaseIntegration } from "../base";

const enabled = process.env.TT_DB_TESTS === "1";

describe.skipIf(!enabled)("integrationernes tilstand", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("Billy: afvist login vises én gang, en 503 ikke, og et svar rydder det", async () => {
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation(() => {});
    }
    const acc = await seedAccount();
    await db
      .update(users)
      .set({ autoSyncInvoices: true, billyApiKey: encrypt("key") } as never)
      .where(eq(users.id, acc.userId));
    const [client] = await db
      .insert(clients)
      .values({
        userId: acc.userId,
        organizationId: acc.orgId,
        name: "Kunde ApS",
      } as never)
      .returning();
    await db.insert(invoices).values({
      invoiceNumber: "B-1",
      clientId: client.id,
      userId: acc.userId,
      organizationId: acc.orgId,
      amount: "1000",
      status: "sent",
      issueDate: new Date("2026-11-01"),
      billyInvoiceId: `billy-${acc.userId}`,
    } as never);

    // Uden ventetid mellem genforsøgene.
    vi.spyOn(
      BaseIntegration.prototype as unknown as { delay(): Promise<void> },
      "delay",
    ).mockResolvedValue();
    const run = async (respond: () => Response) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => respond()),
      );
      await invoiceSync(new Request("http://localhost/api/cron") as never);
      const health = await webCaller(acc).integrations.getHealthOverview();
      const billy = health.accounting.find((a) => a.provider === "billy");
      // Kortet er også rødt, når seneste synk er en fejl. Loginnets tilstand
      // er ikke en synk og må ikke blive stående der, når det virker igen.
      expect(billy?.lastSync).toBeNull();
      return billy?.tokenExpired;
    };
    const unpaid = () =>
      Response.json({
        invoice: { id: "b", state: "approved", isPaid: false },
        invoices: [],
      });
    expect(await run(unpaid)).toBe(false);
    expect(await run(() => new Response("", { status: 401 }))).toBe(true);
    expect(await run(() => new Response("", { status: 401 }))).toBe(true);
    expect(await run(() => new Response("", { status: 503 }))).toBe(true);
    expect(await run(unpaid)).toBe(false);

    const rows = await db
      .select({ status: integrationSyncLogs.status })
      .from(integrationSyncLogs)
      .where(
        and(
          eq(integrationSyncLogs.userId, acc.userId),
          eq(integrationSyncLogs.operation, "connection"),
        ),
      );
    expect(rows.map((r) => r.status).sort()).toEqual(["error", "success"]);
    await db
      .update(users)
      .set({ autoSyncInvoices: false })
      .where(eq(users.id, acc.userId));
  });

  it("Dinero: et statussvar rydder et afvist login", async () => {
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation(() => {});
    }
    const acc = await seedAccount();
    await db
      .update(users)
      .set({
        autoSyncInvoices: true,
        dineroApiKey: encrypt("key"),
        dineroOrganizationId: "1",
      } as never)
      .where(eq(users.id, acc.userId));
    const [client] = await db
      .insert(clients)
      .values({
        userId: acc.userId,
        organizationId: acc.orgId,
        name: "Kunde ApS",
      } as never)
      .returning();
    await db.insert(invoices).values({
      invoiceNumber: "D-1",
      clientId: client.id,
      userId: acc.userId,
      organizationId: acc.orgId,
      amount: "1000",
      status: "sent",
      issueDate: new Date("2026-11-01"),
      dineroInvoiceGuid: `dinero-${acc.userId}`,
    } as never);
    vi.spyOn(
      BaseIntegration.prototype as unknown as { delay(): Promise<void> },
      "delay",
    ).mockResolvedValue();
    const run = async (respond: () => Response) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => respond()),
      );
      await invoiceSync(new Request("http://localhost/api/cron") as never);
      const health = await webCaller(acc).integrations.getHealthOverview();
      return health.accounting.find((a) => a.provider === "dinero")
        ?.tokenExpired;
    };
    expect(await run(() => new Response("", { status: 403 }))).toBe(true);
    expect(
      await run(() =>
        Response.json({ Guid: "d", Status: "Booked", RemainingAmount: 100 }),
      ),
    ).toBe(false);
    await db
      .update(users)
      .set({ autoSyncInvoices: false })
      .where(eq(users.id, acc.userId));
  });

  it("Dinero: et udløbet adgangstoken er ikke en udløbet forbindelse", async () => {
    const acc = await seedAccount();
    await db
      .update(users)
      .set({
        dineroRefreshToken: encrypt("r"),
        dineroOrganizationId: "1",
        dineroTokenExpiry: new Date(Date.now() - 3_600_000),
      } as never)
      .where(eq(users.id, acc.userId));
    const health = await webCaller(acc).integrations.getHealthOverview();
    expect(
      health.accounting.find((a) => a.provider === "dinero"),
    ).toMatchObject({ connected: true, tokenExpired: false });
  });

  it("alle kalendere vises, og kun et afvist login kræver handling", async () => {
    const acc = await seedAccount();
    const values = { userId: acc.userId, accessToken: "x" };
    const [google] = await db
      .insert(calendarConnections)
      .values([
        {
          ...values,
          provider: "google",
          syncEnabled: true,
          syncError: "HTTP 503",
        },
        {
          ...values,
          provider: "outlook",
          syncEnabled: false,
          syncError: "reconnect",
        },
        { ...values, provider: "apple", syncEnabled: true },
      ] as never)
      .returning();
    await db.insert(calendarConnections).values({
      ...values,
      provider: "google",
      parentConnectionId: google.id,
    } as never);
    const { calendars } = await webCaller(acc).integrations.getHealthOverview();
    expect(
      Object.fromEntries(calendars.map((c) => [c.provider, c.needsAction])),
    ).toEqual({ google: false, outlook: true, apple: false });
    expect(calendars).toHaveLength(3);
  });
});
