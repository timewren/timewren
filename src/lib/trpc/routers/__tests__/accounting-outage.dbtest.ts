/**
 * What the user reads when a provider is down: "Test connection" must not look
 * like a lost connection, and the errors of "Sync now" hold only messages.
 */
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.ENCRYPTION_KEY ??= "a".repeat(64);
  process.env.DINERO_CLIENT_ID ??= "client";
  process.env.DINERO_CLIENT_SECRET ??= "secret";
});

import { db } from "@/lib/db";
import { integrationSyncLogs, users } from "@/lib/db/schema";
import { BaseIntegration } from "@/lib/integrations/base";
import {
  type AccountingProvider,
  connectionsNeedingAction,
  recordConnectionState,
} from "@/lib/integrations/connection-state";
import {
  type Account,
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { encrypt } from "@/lib/utils/encryption";
import { seedClient, seedInvoice } from "./db-seed";

const enabled = process.env.TT_DB_TESTS === "1";
const PROVIDERS = [
  ["Billy", "testBillyConnection"],
  ["Dinero", "testDineroConnection"],
  ["e-conomic", "testEconomicConnection"],
] as const;

const page = (status: number) => async () =>
  new Response("<html><head><title>403 Forbidden</title></head></html>", {
    status,
    headers: { "content-type": "text/html" },
  });
const json = (status: number, body: unknown) => async () =>
  Response.json(body, { status });
const respond = (answer: (url: string) => Promise<Response>) =>
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string | URL) => answer(String(url))),
  );

async function connected(values: Record<string, unknown> = {}) {
  const acc = await seedAccount();
  await db
    .update(users)
    .set({
      billyApiKey: encrypt("key"),
      dineroApiKey: encrypt("key"),
      dineroOrganizationId: "1",
      economicAppSecretToken: encrypt("secret"),
      economicAgreementGrantToken: encrypt("grant"),
      ...values,
    } as never)
    .where(eq(users.id, acc.userId));
  return acc;
}

const kept = (name: string) => ({
  connected: false,
  unavailable: true,
  message: `${name} svarer ikke lige nu. Forbindelsen er bevaret, så du skal ikke forbinde igen. Prøv igen om lidt.`,
});

describe.runIf(enabled)("a provider outage", () => {
  beforeEach(() => {
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation(() => {});
    }
    vi.spyOn(
      BaseIntegration.prototype as unknown as { delay(): Promise<void> },
      "delay",
    ).mockResolvedValue();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe.each(PROVIDERS)("test of %s", (name, procedure) => {
    const test = (acc: Account) => webCaller(acc).integrations[procedure]();

    it("says that the connection is kept when the provider is down", async () => {
      const acc = await connected();
      respond(page(403));
      expect(await test(acc)).toEqual(kept(name));
      respond(json(503, {}));
      expect(await test(acc)).toEqual(kept(name));
      respond(() => Promise.reject(new TypeError("fetch failed")));
      expect(await test(acc)).toEqual(kept(name));
      respond(page(200));
      expect(await test(acc)).toEqual(kept(name));
    });

    it("a web page does not remove the warning about a refused login", async () => {
      const acc = await connected();
      const provider = procedure
        .replace(/^test|Connection$/g, "")
        .toLowerCase() as AccountingProvider;
      await recordConnectionState(db, acc.userId, provider, false, "refused");
      const warned = async () =>
        (await connectionsNeedingAction(db, acc.userId)).has(provider);
      respond(page(200));
      await test(acc);
      expect(await warned()).toBe(true);
      respond(json(200, {}));
      await test(acc);
      expect(await warned()).toBe(false);
    });

    it("still asks for a new connection when the login is refused", async () => {
      const acc = await connected();
      for (const answer of [
        page(401),
        json(401, { message: "Unauthorized" }),
        json(403, { message: "Forbidden" }),
      ]) {
        respond(answer);
        expect(await test(acc)).toEqual({
          connected: false,
          unavailable: false,
          message: `${name}-forbindelsen er udløbet eller ugyldig. Forbind venligst igen under Indstillinger → Integrationer.`,
        });
      }
    });

    it("answers that the connection works", async () => {
      respond(json(200, {}));
      expect(await test(await connected())).toEqual({
        connected: true,
        unavailable: false,
        message: `Forbindelse til ${name} er aktiv`,
      });
    });
  });

  describe("Dinero with OAuth", () => {
    const oauth = (expiresIn: number) =>
      connected({
        dineroRefreshToken: encrypt("refresh"),
        dineroTokenExpiry: new Date(Date.now() + expiresIn),
      });
    const test = (acc: Account) =>
      webCaller(acc).integrations.testDineroConnection();

    it("keeps the connection when Visma cannot renew the token", async () => {
      respond(page(503));
      expect(await test(await oauth(-3_600_000))).toEqual(kept("Dinero"));
    });

    it("keeps the connection when the deadline cuts off Visma's answer", async () => {
      respond(
        async () =>
          new Response(
            new ReadableStream({
              start: (controller) =>
                controller.error(new DOMException("aborted", "AbortError")),
            }),
          ),
      );
      expect(await test(await oauth(-3_600_000))).toEqual(kept("Dinero"));
    });

    it("renews a refused token before it asks for a new connection", async () => {
      const acc = await oauth(3_600_000);
      let calls = 0;
      respond((url) => {
        if (url.includes("connect.visma.com")) {
          return json(200, {
            access_token: "new",
            refresh_token: "new-refresh",
            expires_in: 3600,
          })();
        }
        calls++;
        return json(calls === 1 ? 401 : 200, {})();
      });
      expect(await test(acc)).toMatchObject({ connected: true });
      expect(calls).toBe(2);
    });
  });

  it("the test of a TimeOps key does not blame the connection", async () => {
    const acc = await seedAccount();
    const test = () =>
      webCaller(acc)
        .imports.testConnection({ apiKey: "key" })
        .catch((error: { message: string }) => error.message);
    respond(page(403));
    expect(await test()).toBe(
      "TimeOps svarer ikke lige nu. Prøv igen om lidt.",
    );
    respond(json(401, {}));
    expect(await test()).toBe("API-nøglen er ugyldig eller udløbet");
  });

  it("the errors of 'Sync now' hold no class names", async () => {
    const acc = await connected();
    const client = await seedClient(acc);
    for (const [invoiceNumber, link] of [
      ["O-1", { billyInvoiceId: "b" }],
      ["O-2", { dineroInvoiceGuid: "d" }],
      ["O-3", { economicInvoiceNumber: 7 }],
    ] as const) {
      await seedInvoice(acc, client.id, {
        invoiceNumber,
        status: "sent",
        ...link,
      } as never);
    }
    const sync = () => webCaller(acc).integrations.batchSyncInvoiceStatus();

    const down = [
      "Billy, Faktura O-1: Billy svarer ikke lige nu. Prøv igen om lidt.",
      "Dinero, Faktura O-2: Dinero svarer ikke lige nu. Prøv igen om lidt.",
      "e-conomic, Faktura O-3: e-conomic svarer ikke lige nu. Prøv igen om lidt.",
    ];
    for (const answer of [
      page(200),
      page(404),
      () => Promise.reject(new DOMException("aborted", "AbortError")),
    ]) {
      respond(answer);
      expect((await sync()).errors).toEqual(down);
    }
    respond(page(403));
    const { errors } = await sync();
    expect(errors).toEqual(down);
    // The same text is what the sync history shows.
    const [log] = await db
      .select({ message: integrationSyncLogs.errorMessage })
      .from(integrationSyncLogs)
      .where(
        and(
          eq(integrationSyncLogs.userId, acc.userId),
          eq(integrationSyncLogs.operation, "sync_invoice_status"),
        ),
      );
    expect(log.message).toBe(errors.join("; "));

    // A fault before the first invoice.
    await db
      .update(users)
      .set({
        dineroRefreshToken: encrypt("refresh"),
        dineroTokenExpiry: new Date(Date.now() - 3_600_000),
      } as never)
      .where(eq(users.id, acc.userId));
    expect((await sync()).errors).toContain(
      "Dinero: Dinero svarer ikke lige nu. Prøv igen om lidt.",
    );
  });
});
