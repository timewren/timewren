/**
 * Fornyelse af Dineros token mod en rigtig database: Visma skifter
 * refresh-tokenet ved hver brug, så samtidige kald må kun give ét kald til
 * Visma, og en midlertidig fejl må ikke ligne en udløbet forbindelse.
 */

import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { clients, invoices, users } from "@/lib/db/schema";
import {
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { decrypt, encrypt } from "@/lib/utils/encryption";

vi.hoisted(() => {
  process.env.ENCRYPTION_KEY ??= "a".repeat(64);
  process.env.DINERO_CLIENT_ID = "client";
  process.env.DINERO_CLIENT_SECRET = "secret";
  process.env.CRON_SECRET = "cron-test";
});

import {
  DineroUnavailableError,
  forceRefreshDineroToken,
  getValidDineroToken,
} from "../dinero-oauth";

const enabled = process.env.TT_DB_TESTS === "1";

/** Visma: hvert refresh-token virker én gang. */
const visma = {
  valid: "",
  calls: 0,
  fail: undefined as undefined | (() => Response | Promise<Response>),
  before: undefined as undefined | (() => Promise<void>),
};

/** Venter, til så mange kald står i kø ved en advisory-lås. */
async function untilQueued(count: number) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const [row] = await db.execute<{ waiting: number }>(
      sql`SELECT count(*)::int AS waiting FROM pg_locks
          WHERE locktype = 'advisory' AND NOT granted
            AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
    );
    if (row.waiting >= count) return;
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function fakeFetch(input: string | URL, init?: RequestInit) {
  const url = new URL(String(input));
  if (url.hostname === "connect.visma.com") {
    visma.calls++;
    await new Promise((r) => setTimeout(r, 50));
    await visma.before?.();
    if (visma.fail) return visma.fail();
    const sent = new URLSearchParams(String(init?.body)).get("refresh_token");
    if (sent !== visma.valid) {
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    visma.valid = `refresh-${visma.calls}`;
    return Response.json({
      access_token: `access-${visma.calls}`,
      refresh_token: visma.valid,
      expires_in: 3600,
    });
  }
  // e-conomic: bogført og betalt faktura.
  return Response.json({
    bookedInvoiceNumber: 45,
    remainder: 0,
    netAmount: 1000,
    grossAmount: 1250,
    customer: { customerNumber: 7 },
  });
}

async function seedConnected(expiresIn = -60_000, over = {}) {
  const acc = await seedAccount();
  visma.valid = `start-${acc.userId}`;
  await db
    .update(users)
    .set({
      dineroApiKey: encrypt("old-access"),
      dineroRefreshToken: encrypt(visma.valid),
      dineroTokenExpiry: new Date(Date.now() + expiresIn),
      dineroOrganizationId: "org-1",
      ...over,
    } as never)
    .where(eq(users.id, acc.userId));
  return acc;
}

describe.skipIf(!enabled)("Dinero-token", () => {
  beforeEach(() => {
    visma.calls = 0;
    visma.fail = undefined;
    visma.before = undefined;
    vi.stubGlobal("fetch", vi.fn(fakeFetch));
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation(() => {});
    }
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("ti samtidige kald giver én fornyelse, og alle får det nye token", async () => {
    const acc = await seedConnected();
    // Et tvunget kald, der først læser rækken efter fornyelsen, fornyer med
    // rette igen. Visma svarer derfor først, når de ni andre har læst den.
    visma.before = () => untilQueued(9);
    const tokens = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        (i % 2 ? getValidDineroToken : forceRefreshDineroToken)(
          db as never,
          acc.userId,
        ),
      ),
    );
    expect(visma.calls).toBe(1);
    expect(tokens.map((t) => t?.accessToken)).toEqual(
      Array(10).fill("access-1"),
    );
    const row = await db.query.users.findFirst({
      where: eq(users.id, acc.userId),
    });
    expect(decrypt(row?.dineroRefreshToken as string)).toBe("refresh-1");
  });

  it("et gyldigt token fornyes ikke", async () => {
    const acc = await seedConnected(3_600_000);
    const token = await getValidDineroToken(db as never, acc.userId);
    expect(token?.accessToken).toBe("old-access");
    expect(visma.calls).toBe(0);
  });

  it.each([
    ["503", () => new Response("down", { status: 503 })],
    ["429", () => Response.json({}, { status: 429 })],
    [
      "forkert klientopsætning",
      () => Response.json({ error: "invalid_client" }, { status: 401 }),
    ],
    ["intet svar", () => Promise.reject(new TypeError("fetch failed"))],
  ])("%s er midlertidigt, og forbindelsen beholdes", async (_name, fail) => {
    const acc = await seedConnected();
    visma.fail = fail;
    await expect(
      getValidDineroToken(db as never, acc.userId),
    ).rejects.toBeInstanceOf(DineroUnavailableError);
    // Brugeren ser "prøv igen", ikke "forbind igen".
    await expect(
      webCaller(acc).integrations.importDineroContacts(),
    ).rejects.toThrow(/svarer ikke lige nu/);
    visma.fail = undefined;
    expect(
      (await getValidDineroToken(db as never, acc.userId))?.accessToken,
    ).toMatch(/^access-/);
  });

  it("afviser Visma tokenet, skal brugeren forbinde igen", async () => {
    const acc = await seedConnected();
    visma.valid = "et andet";
    expect(await getValidDineroToken(db as never, acc.userId)).toBeNull();
  });

  it("fejler Dinero, synkes e-conomic stadig for samme bruger", async () => {
    const acc = await seedConnected(-60_000, {
      autoSyncInvoices: true,
      economicAppSecretToken: encrypt("secret"),
      economicAgreementGrantToken: encrypt("grant"),
    });
    visma.valid = "et andet";
    const [client] = await db
      .insert(clients)
      .values({
        userId: acc.userId,
        organizationId: acc.orgId,
        name: "Kunde ApS",
        economicCustomerNumber: 7,
      } as never)
      .returning();
    const values = {
      clientId: client.id,
      userId: acc.userId,
      organizationId: acc.orgId,
      amount: "1000",
      status: "sent",
      issueDate: new Date("2026-11-01"),
    };
    await db
      .insert(invoices)
      .values([
        { ...values, invoiceNumber: "D-1", dineroInvoiceGuid: "guid-1" },
      ] as never);
    await db
      .insert(invoices)
      .values([
        { ...values, invoiceNumber: "E-1", economicInvoiceNumber: 45 },
      ] as never);

    const { GET } = await import("@/app/api/cron/invoice-sync/route");
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockClear();
    await GET(
      new NextRequest("http://localhost/api/cron/invoice-sync", {
        headers: { authorization: "Bearer cron-test" },
      }),
    );
    const called = fetchMock.mock.calls.map(([url]) => String(url));
    expect(called.some((url) => url.includes("e-conomic.com"))).toBe(true);
    // Lad ikke andre kørsler af cronen møde brugeren igen.
    await db
      .update(users)
      .set({ autoSyncInvoices: false })
      .where(eq(users.id, acc.userId));
  });
});
