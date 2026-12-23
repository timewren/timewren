/**
 * Work that keeps a database connection while another service answers may only
 * use a few connections at a time, so a slow service does not slow down
 * everyone else.
 *
 * Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md).
 */
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withTimewrenCheckoutLock } from "@/lib/billing/timewren-checkout";
import { db } from "@/lib/db";
import { clients, invoiceLines, invoices, users } from "@/lib/db/schema";
import {
  executeGoogleCalendarRevokes,
  lockGoogleCalendarAccount,
} from "@/lib/integrations/google-calendar-revoke";
import {
  registerForVat,
  withReadBack,
} from "@/lib/trpc/routers/__tests__/provider-read-back";
import {
  seedAccount,
  webCaller,
} from "@/lib/trpc/routers/ext/__tests__/fixture";
import { encrypt } from "@/lib/utils/encryption";

process.env.ENCRYPTION_KEY ??= "a".repeat(64);
const enabled = process.env.TT_DB_TESTS === "1";
const CALLS = 30;
/** Slow enough to hold every connection, short enough for 30 calls in turn. */
const SERVICE_MS = 1_200;
/** The plain query starts this long after the first call to the service. */
const HEAD_START_MS = 200;
/** With every connection taken, the query waits about 1,000 ms. */
const MAX_WAIT_MS = 750;

let serviceCalled = () => {};
const slowService = () => {
  serviceCalled();
  return new Promise((r) => setTimeout(r, SERVICE_MS));
};

/** Starts the calls, then times a plain query while the service is slow. */
async function queryDuring(calls: (() => Promise<unknown>)[]) {
  const called = new Promise<void>((resolve) => {
    serviceCalled = resolve;
  });
  const all = Promise.allSettled(calls.map((call) => call()));
  // Work before the service may take a while; without it nothing is held yet.
  await Promise.race([called, all]);
  await new Promise((r) => setTimeout(r, HEAD_START_MS));
  const start = performance.now();
  await db.execute(sql`select 1`);
  const waitedMs = performance.now() - start;
  const errors = (await all).flatMap((r) =>
    r.status === "rejected" ? [String(r.reason)] : [],
  );
  return { waitedMs, errors };
}

describe.skipIf(!enabled)(
  "a slow external service",
  { timeout: 60_000 },
  () => {
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it("leaves connections free during checkouts", async () => {
      const run = randomUUID();
      const { waitedMs, errors } = await queryDuring(
        Array.from(
          { length: CALLS },
          (_, i) => () =>
            withTimewrenCheckoutLock(db, `${run}-${i}`, async () => {
              await slowService();
            }),
        ),
      );
      expect(errors).toEqual([]);
      expect(waitedMs).toBeLessThan(MAX_WAIT_MS);
    });

    it("leaves connections free while calendar access is revoked", async () => {
      const run = randomUUID();
      const fetchMock = vi.fn(async () => {
        await slowService();
        return new Response("{}");
      });
      vi.stubGlobal("fetch", fetchMock);
      const { waitedMs } = await queryDuring(
        Array.from(
          { length: CALLS },
          (_, i) => () =>
            executeGoogleCalendarRevokes(db, [
              {
                userId: "user",
                brand: "timetrack",
                accountSub: `${run}-${i}`,
                token: "token",
              },
            ]),
        ),
      );
      expect(fetchMock).toHaveBeenCalledTimes(CALLS);
      expect(waitedMs).toBeLessThan(MAX_WAIT_MS);
    });

    it("gives up on an account another transaction keeps locked", async () => {
      const accountSub = randomUUID();
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      await db.transaction(async (tx) => {
        await lockGoogleCalendarAccount(tx, accountSub);
        await executeGoogleCalendarRevokes(db, [
          { userId: "user", brand: "timetrack", accountSub, token: "token" },
        ]);
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(String(logged.mock.calls[0])).toContain("calendar_revoke_failed");
    });

    it("leaves connections free during invoice exports", async () => {
      const account = await seedAccount();
      await registerForVat(account);
      await db
        .update(users)
        .set({ billyApiKey: encrypt("billy-test-key") } as never)
        .where(eq(users.id, account.userId));
      const owner = { userId: account.userId, organizationId: account.orgId };
      const [client] = await db
        .insert(clients)
        .values({
          ...owner,
          name: "Pool Client",
          billyId: "contact-1",
        } as never)
        .returning({ id: clients.id });
      const rows = await db
        .insert(invoices)
        .values(
          Array.from({ length: CALLS }, (_, i) => ({
            ...owner,
            clientId: client.id,
            invoiceNumber: `P-${i}`,
            amount: "100",
            status: "draft",
            issueDate: new Date("2026-12-01"),
            dueDate: new Date("2026-12-15"),
          })) as never,
        )
        .returning({ id: invoices.id });
      await db.insert(invoiceLines).values(
        rows.map((row) => ({
          invoiceId: row.id,
          description: "Work",
          quantity: "1",
          unitPrice: "100",
          amount: "100",
          sortOrder: 0,
        })) as never,
      );
      vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.stubGlobal(
        "fetch",
        vi.fn(
          withReadBack(async (url, init) => {
            const create =
              new URL(url).pathname.endsWith("/v2/invoices") &&
              init?.method === "POST";
            if (create) await slowService();
            return Response.json(
              create
                ? { invoices: [{ id: randomUUID(), state: "draft" }] }
                : { organization: { id: "org", name: "Org" } },
            );
          }),
        ),
      );
      const { waitedMs, errors } = await queryDuring(
        rows.map(
          (row) => () =>
            webCaller(account).integrations.exportInvoiceToBilly({
              invoiceId: row.id,
              action: "draft",
              productId: "product-1",
            } as never),
        ),
      );
      expect(errors).toEqual([]);
      expect(waitedMs).toBeLessThan(MAX_WAIT_MS);
    });
  },
);
