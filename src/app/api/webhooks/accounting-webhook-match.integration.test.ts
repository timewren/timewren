/**
 * INTEGRATION: Billy/Dinero "betalt"-webhooks finder fakturaen, når flere
 * brugere har forbundet samme regnskab, eller den forbundne bruger er med i
 * flere organisationer (#1312). Kører ruterne mod det fulde schema.
 *
 * Kører kun med TEST_DATABASE_URL (se src/test/test-db.ts).
 */
import crypto, { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  connectTestDb,
  isolatedTestDatabase,
  testPostgres,
} from "@/test/test-db";

const h = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("@/lib/db", () => ({
  db: new Proxy(
    {},
    {
      get(_t, prop) {
        const real = h.db as Record<string | symbol, unknown>;
        const value = real[prop];
        return typeof value === "function" ? value.bind(real) : value;
      },
    },
  ),
}));
vi.mock("@/lib/webhooks/events", () => ({ emitWebhookEvent: vi.fn() }));
const captured = vi.hoisted(() => vi.fn());
vi.mock("@/lib/utils/sentry", () => ({ captureRouteError: captured }));

import * as schema from "@/lib/db/schema";
import { POST as billyPost } from "./billy/route";
import { POST as dineroPost } from "./dinero/route";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

function signed(
  body: unknown,
  secret: string,
  header: string,
  encoding: "hex" | "base64",
) {
  const payload = JSON.stringify(body);
  return new Request("http://localhost/api/webhooks", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [header]: crypto
        .createHmac("sha256", secret)
        .update(payload)
        .digest(encoding),
    },
    body: payload,
  });
}

const PROVIDERS = [
  {
    name: "Billy",
    accountColumn: "billyOrganizationId",
    invoiceColumn: "billyInvoiceId",
    send: (account: string, invoiceId: string) =>
      billyPost(
        signed(
          {
            event: "invoice.paid",
            organizationId: account,
            timestamp: "2026-11-01T10:00:00Z",
            data: {
              invoice: {
                id: invoiceId,
                invoiceNo: 1,
                paymentDate: "2026-11-01",
              },
            },
          },
          "billy-secret",
          "x-billy-signature",
          "hex",
        ),
      ),
  },
  {
    name: "Dinero",
    accountColumn: "dineroOrganizationId",
    invoiceColumn: "dineroInvoiceGuid",
    send: (account: string, invoiceId: string) =>
      dineroPost(
        signed(
          {
            EventType: "InvoicePaid",
            Timestamp: "2026-11-01T10:00:00Z",
            Data: {
              OrganizationId: Number(account),
              InvoiceId: invoiceId,
              PaymentDate: "2026-11-01",
            },
          },
          "dinero-secret",
          "x-dinero-signature",
          "base64",
        ),
      ),
  },
] as const;

describe.skipIf(!TEST_DATABASE_URL)(
  "regnskabs-webhook finder fakturaen (integration)",
  () => {
    const testDb = isolatedTestDatabase();
    const pg = testPostgres({ max: 2, database: testDb.name });
    const db = drizzle(pg, { schema });
    h.db = db;

    let account: string;
    let externalId: string;
    let warn: ReturnType<typeof vi.spyOn>;
    let seq = 1000;

    beforeAll(async () => {
      await testDb.create();
      await connectTestDb(pg);
    });

    afterAll(async () => {
      await pg.end();
      await testDb.drop();
    });

    beforeEach(() => {
      account = String(++seq);
      externalId = randomUUID();
      captured.mockClear();
      vi.stubEnv("BILLY_WEBHOOK_SECRET", "billy-secret");
      vi.stubEnv("DINERO_WEBHOOK_SECRET", "dinero-secret");
      warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    });

    afterEach(() => {
      expect(captured).not.toHaveBeenCalled();
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    describe.each(PROVIDERS)("$name", (provider) => {
      /** createdDay styrer rækkefølgen: den ældste bruger var før den tilfældige. */
      async function user(createdDay: number, connectedTo: string | null) {
        const id = randomUUID();
        await db.insert(schema.users).values({
          id,
          email: `${id}@example.test`,
          name: "Test",
          createdAt: new Date(Date.UTC(2026, 0, createdDay)),
          [provider.accountColumn]: connectedTo,
        });
        return id;
      }

      async function org(
        ...memberships: { userId: string; role: string }[]
      ): Promise<string> {
        const id = randomUUID();
        await db
          .insert(schema.organizations)
          .values({ id, name: "Org", slug: id });
        for (const m of memberships) {
          await db
            .insert(schema.members)
            .values({ id: randomUUID(), organizationId: id, ...m });
        }
        return id;
      }

      async function invoice(
        userId: string,
        organizationId: string | null,
        invoiceStatus: string | null = "sent",
      ) {
        const [client] = await db
          .insert(schema.clients)
          .values({ userId, organizationId, name: "Kunde" })
          .returning({ id: schema.clients.id });
        const [row] = await db
          .insert(schema.invoices)
          .values({
            userId,
            organizationId,
            clientId: client.id,
            invoiceNumber: `INV-${++seq}`,
            amount: "100.00",
            status: invoiceStatus,
            issueDate: new Date("2026-10-01"),
            [provider.invoiceColumn]: externalId,
          })
          .returning({ id: schema.invoices.id });
        return row.id;
      }

      const status = async (id: string) =>
        (
          await db.query.invoices.findFirst({
            where: eq(schema.invoices.id, id),
          })
        )?.status;

      const logs = (...userIds: string[]) =>
        db.query.integrationSyncLogs.findMany({
          where: (log, { inArray }) => inArray(log.userId, userIds),
        });

      const send = () => provider.send(account, externalId);

      it("rammer fakturaen, uanset hvilken af to forbundne brugere der har den", async () => {
        const first = await user(1, account);
        const second = await user(2, account);
        const firstOrg = await org({ userId: first, role: "owner" });
        const secondOrg = await org({ userId: second, role: "owner" });
        const id = await invoice(second, secondOrg);
        expect(firstOrg).not.toBe(secondOrg);

        await send();

        expect(await status(id)).toBe("paid");
        const written = await logs(first, second);
        // Loggen ligger hos den, der har adgang til fakturaen
        expect(written).toEqual([
          expect.objectContaining({
            userId: second,
            status: "success",
            itemsProcessed: 1,
            metadata: expect.objectContaining({
              invoiceId: id,
              multipleConnectedUsers: true,
            }),
          }),
        ]);
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining("2 users are connected"),
        );
      });

      it("rammer fakturaen i en anden organisation end brugerens primære", async () => {
        const connected = await user(1, account);
        const colleague = await user(2, null);
        await org({ userId: connected, role: "owner" });
        const team = await org(
          { userId: colleague, role: "owner" },
          { userId: connected, role: "member" },
        );
        const id = await invoice(colleague, team);

        await send();

        expect(await status(id)).toBe("paid");
        expect(warn).not.toHaveBeenCalledWith(
          expect.stringContaining("users are connected"),
        );
      });

      it("markerer alle fakturaer med samme eksterne id hos forbundne brugere", async () => {
        const first = await user(1, account);
        const second = await user(2, account);
        const a = await invoice(
          first,
          await org({ userId: first, role: "owner" }),
        );
        const b = await invoice(
          second,
          await org({ userId: second, role: "owner" }),
        );

        await send();

        expect([await status(a), await status(b)]).toEqual(["paid", "paid"]);
        const written = await logs(first, second);
        expect(written).toHaveLength(1);
        expect(written[0].itemsProcessed).toBe(2);
        // Én brugers log nævner ikke den andens faktura
        const [own, other] = written[0].userId === first ? [a, b] : [b, a];
        expect(JSON.stringify(written[0].metadata)).toContain(own);
        expect(JSON.stringify(written[0].metadata)).not.toContain(other);
      });

      it("rammer fakturaer uden organisation hos ejeren", async () => {
        const solo = await user(1, account);
        const withOrg = await user(2, account);
        await org({ userId: withOrg, role: "owner" });
        const a = await invoice(solo, null);
        const b = await invoice(withOrg, null);

        await send();

        expect([await status(a), await status(b)]).toEqual(["paid", "paid"]);
      });

      it("rammer en faktura med organisation, når den forbundne ejer ikke er medlem nogen steder", async () => {
        const connected = await user(1, account);
        const outsider = await user(2, null);
        const id = await invoice(
          connected,
          await org({ userId: outsider, role: "owner" }),
        );

        await send();

        expect(await status(id)).toBe("paid");
        expect(await logs(connected)).toEqual([
          expect.objectContaining({ itemsProcessed: 1 }),
        ]);
      });

      it("rører ikke en slettet faktura med samme eksterne id", async () => {
        const connected = await user(1, account);
        const orgId = await org({ userId: connected, role: "owner" });
        const deleted = await invoice(connected, orgId, "deleted");
        const current = await invoice(connected, orgId);

        await send();

        expect([await status(deleted), await status(current)]).toEqual([
          "deleted",
          "paid",
        ]);
        expect(await logs(connected)).toEqual([
          expect.objectContaining({
            itemsProcessed: 1,
            metadata: expect.objectContaining({ invoiceId: current }),
          }),
        ]);
      });

      it("markerer en faktura uden status betalt", async () => {
        const connected = await user(1, account);
        const id = await invoice(
          connected,
          await org({ userId: connected, role: "owner" }),
          null,
        );

        await send();

        expect(await status(id)).toBe("paid");
      });

      // Kladder, der kan læses: invoice-export-status.dbtest.ts
      it("lader en kladde stå og siger det, når beløbet ikke kan læses", async () => {
        const connected = await user(1, account);
        const orgId = await org({ userId: connected, role: "owner" });
        const id = await invoice(connected, orgId, "draft");
        vi.spyOn(console, "error").mockImplementation(() => {});

        await send();

        expect(await status(id)).toBe("draft");
        expect(await logs(connected)).toContainEqual(
          expect.objectContaining({
            organizationId: orgId,
            operation: "register_payment",
            status: "error",
            itemsFailed: 1,
            metadata: { invoiceId: id },
          }),
        );
      });

      it("rører ikke fakturaer uden for de forbundne brugeres organisationer", async () => {
        const connected = await user(1, account);
        const outsider = await user(2, String(++seq));
        await org({ userId: connected, role: "owner" });
        const inOrg = await invoice(
          outsider,
          await org({ userId: outsider, role: "owner" }),
        );
        const withoutOrg = await invoice(outsider, null);

        await send();

        expect([await status(inOrg), await status(withoutOrg)]).toEqual([
          "sent",
          "sent",
        ]);
        expect(await logs(connected)).toEqual([
          expect.objectContaining({ itemsProcessed: 0 }),
        ]);
      });
    });
  },
);
