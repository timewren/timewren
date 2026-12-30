/**
 * An invoice gives at most one draft in Billy, Dinero and e-conomic, whatever
 * fails on the way: the database, the provider's answer, or both. When it
 * cannot be known whether the draft is there, the user is told to look, and no
 * other one is made until they have (createDraftOnce).
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DINERO_CLIENT_ID ??= "client";
  process.env.DINERO_CLIENT_SECRET ??= "secret";
});

import { db } from "@/lib/db";
import { integrationSyncLogs, invoices, users } from "@/lib/db/schema";
import { encrypt } from "@/lib/utils/encryption";
import { webCaller } from "../ext/__tests__/fixture";
import { AccountingFakes, type FakeRequest } from "./accounting-fakes";
import { type Seeded, seedInvoice } from "./accounting-seed";

const enabled = process.env.TT_DB_TESTS === "1";
const PROVIDERS = ["billy", "dinero", "economic"] as const;
type Provider = (typeof PROVIDERS)[number];
const NAMES = { billy: "Billy", dinero: "Dinero", economic: "e-conomic" };
let fakes: AccountingFakes;

const send = (
  { acc, invoice }: Seeded,
  provider: Provider,
  checkedAttemptId?: string,
): Promise<unknown> => {
  const api = webCaller(acc).integrations;
  const input = { invoiceId: invoice.id, checkedAttemptId };
  if (provider === "billy") return api.exportInvoiceToBilly(input);
  if (provider === "dinero") return api.exportInvoiceToDinero(input);
  return api.exportInvoiceToEconomic(input);
};

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error("the export should have been refused");
    },
    (error) => error as { code?: string; message: string },
  );

const isCreate = (r: FakeRequest) =>
  r.method === "POST" && /\/(invoices|invoices\/drafts)$/.test(r.path);
const created = (provider: Provider) => fakes.writes(provider).filter(isCreate);
/** The drafts that are in the accounting system. */
const drafts = (provider: Provider) =>
  provider === "economic" ? fakes.economic.drafts : fakes[provider].invoices;
const idOf = (provider: Provider) => {
  const [draft] = drafts(provider);
  return {
    billy: draft.id,
    dinero: draft.Guid,
    economic: draft.draftInvoiceNumber,
  }[provider];
};

const linkOf = async ({ invoice }: Seeded, provider: Provider) => {
  const row = await db.query.invoices.findFirst({
    where: eq(invoices.id, invoice.id),
  });
  return {
    billy: row?.billyInvoiceId,
    dinero: row?.dineroInvoiceGuid,
    economic: row?.economicDraftInvoiceNumber,
  }[provider];
};

const attemptsOf = ({ invoice }: Seeded) =>
  and(
    eq(integrationSyncLogs.operation, "create_invoice_draft"),
    sql`${integrationSyncLogs.metadata}->>'invoiceId' = ${invoice.id}`,
  );
const attempts = (seeded: Seeded) =>
  db
    .select()
    .from(integrationSyncLogs)
    .where(attemptsOf(seeded))
    .orderBy(desc(integrationSyncLogs.createdAt));

/** As if the attempts were made earlier. */
const age = (seeded: Seeded, minutes: number) =>
  db
    .update(integrationSyncLogs)
    .set({
      createdAt: sql`${integrationSyncLogs.createdAt} - ${minutes}::int * interval '1 minute'`,
    })
    .where(attemptsOf(seeded));

/** What the export window asks about the earlier attempt. */
const askedAttempt = async ({ acc, invoice }: Seeded, provider: Provider) => {
  const [question] = await webCaller(acc).accountingVat.questions({
    provider,
    invoiceIds: [invoice.id],
  });
  return question?.earlierAttemptId ?? undefined;
};

/** The call reaches the system or not; the answer never comes back. */
const loseAnswer = (options: { reaches: boolean }) => {
  fakes.intercept = (request, answer) => {
    if (!isCreate(request)) return undefined;
    if (options.reaches) answer();
    throw new TypeError("fetch failed");
  };
};

/** What something in between may answer after the draft was made. */
const REPLACED: [string, () => Response][] = [
  ["an empty 404", () => new Response(null, { status: 404 })],
  [
    "a web page with 403",
    () =>
      new Response("<html><title>403 Forbidden</title></html>", {
        status: 403,
        headers: { "content-type": "text/html" },
      }),
  ],
  [
    "a 401 in a gateway's words",
    () => Response.json({ message: "Unauthorized" }, { status: 401 }),
  ],
  [
    "half an answer with 422",
    () => new Response('{"errorCode":', { status: 422 }),
  ],
  [
    "a 429 without an explanation",
    () => Response.json({}, { status: 429, headers: { "Retry-After": "0" } }),
  ],
  ["a 200 without an id", () => Response.json({})],
];

const cleanUp: Array<() => Promise<unknown>> = [];

/** Makes the database refuse a write for the seeded organization. */
async function refuseWrite({ acc }: Seeded, on: string, condition = "true") {
  const name = `refuse_${randomUUID().replaceAll("-", "")}`;
  await db.execute(
    sql.raw(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.organization_id = '${acc.orgId}' AND (${condition}) THEN
          RAISE EXCEPTION 'database unavailable';
        END IF;
        RETURN NEW;
      END $$`),
  );
  const drop = () =>
    db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${name}() CASCADE`));
  cleanUp.push(drop);
  await db.execute(
    sql.raw(
      `CREATE TRIGGER ${name} BEFORE ${on} FOR EACH ROW EXECUTE FUNCTION ${name}()`,
    ),
  );
  return drop;
}

describe.skipIf(!enabled)("one draft per invoice", () => {
  beforeEach(() => {
    fakes = new AccountingFakes();
    vi.stubGlobal("fetch", vi.fn(fakes.fetch));
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation(() => {});
    }
  });
  afterEach(async () => {
    for (const drop of cleanUp.splice(0)) await drop();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe.each(PROVIDERS)("%s", (provider) => {
    const lookFirst = {
      code: "CONFLICT",
      message: expect.stringContaining(
        `Se efter i ${NAMES[provider]}, både blandt kladder og bogførte fakturaer. Er den bogført, så eksportér den ikke igen.`,
      ),
    };

    it("uses the draft whose number the database did not save", async () => {
      const seeded = await seedInvoice(fakes);
      const drop = await refuseWrite(seeded, "UPDATE ON invoices");
      const error = await failure(send(seeded, provider));
      expect(drafts(provider)).toHaveLength(1);
      expect(await linkOf(seeded, provider)).toBeNull();
      await drop();

      // e-conomic's own key must not be what saves it.
      fakes.economic.answers.clear();
      await send(seeded, provider);
      expect(created(provider)).toHaveLength(1);
      expect(await linkOf(seeded, provider)).toBe(idOf(provider));
      expect(await attempts(seeded)).toMatchObject([{ status: "success" }]);
      expect(error).toMatchObject(lookFirst);
    });

    it("remembers the attempt when nothing could be saved after it", async () => {
      const seeded = await seedInvoice(fakes);
      const drops = [
        await refuseWrite(seeded, "UPDATE ON invoices"),
        await refuseWrite(
          seeded,
          "INSERT OR UPDATE ON integration_sync_logs",
          "TG_OP = 'UPDATE' OR NEW.operation = 'export_invoice'",
        ),
      ];
      expect(await failure(send(seeded, provider))).toMatchObject(lookFirst);
      for (const drop of drops) await drop();

      // It can still be on its way, so not even a lookup is certain.
      const error = await failure(send(seeded, provider));
      expect(error.message).toContain("Vent fem minutter");
      expect(await askedAttempt(seeded, provider)).toBeUndefined();

      await age(seeded, 6);
      fakes.economic.answers.clear();
      await send(seeded, provider);
      expect(created(provider)).toHaveLength(1);
      expect(await linkOf(seeded, provider)).toBe(idOf(provider));
    });

    it("calls nobody when the attempt cannot be saved", async () => {
      const seeded = await seedInvoice(fakes);
      await refuseWrite(
        seeded,
        "INSERT ON integration_sync_logs",
        "NEW.operation = 'create_invoice_draft'",
      );
      await failure(send(seeded, provider));
      expect(created(provider)).toEqual([]);
    });

    it("asks the user when the draft cannot be found", async () => {
      const seeded = await seedInvoice(fakes);
      loseAnswer({ reaches: false });
      expect(await failure(send(seeded, provider))).toMatchObject(lookFirst);
      fakes.intercept = undefined;

      expect(await failure(send(seeded, provider))).toMatchObject(lookFirst);
      expect(created(provider)).toHaveLength(1);
      // The status page shows the same text as the export.
      const logs = await db
        .select({ message: integrationSyncLogs.errorMessage })
        .from(integrationSyncLogs)
        .where(
          and(
            eq(integrationSyncLogs.operation, "export_invoice"),
            sql`${integrationSyncLogs.metadata}->>'invoiceId' = ${seeded.invoice.id}`,
          ),
        );
      const { message } = lookFirst;
      expect(logs).toEqual([{ message }, { message }]);

      const attemptId = await askedAttempt(seeded, provider);
      expect(attemptId).toBeDefined();
      await send(seeded, provider, attemptId);
      expect(drafts(provider)).toHaveLength(1);
      expect(await linkOf(seeded, provider)).toBe(idOf(provider));
      expect(await askedAttempt(seeded, provider)).toBeUndefined();
    });

    it("counts the user's answer for one attempt only", async () => {
      const seeded = await seedInvoice(fakes);
      loseAnswer({ reaches: false });
      await failure(send(seeded, provider));
      const first = await askedAttempt(seeded, provider);
      await failure(send(seeded, provider, first));
      expect(created(provider)).toHaveLength(2);

      fakes.intercept = undefined;
      expect(await failure(send(seeded, provider, first))).toMatchObject(
        lookFirst,
      );
      expect(created(provider)).toHaveLength(2);
      expect(await askedAttempt(seeded, provider)).not.toBe(first);
    });

    it("looks again before it trusts the user's answer", async () => {
      const seeded = await seedInvoice(fakes);
      loseAnswer({ reaches: true });
      await failure(send(seeded, provider));
      fakes.intercept = undefined;
      fakes.economic.answers.clear();
      await send(seeded, provider, await askedAttempt(seeded, provider));
      expect(created(provider)).toHaveLength(1);
      expect(await linkOf(seeded, provider)).toBe(idOf(provider));
    });

    it("asks when the user has booked the draft there", async () => {
      const seeded = await seedInvoice(fakes);
      loseAnswer({ reaches: true });
      await failure(send(seeded, provider));
      fakes.intercept = undefined;
      const { billy, dinero, economic } = fakes;
      for (const invoice of billy.invoices) invoice.state = "approved";
      for (const invoice of dinero.invoices) invoice.Status = "Booked";
      economic.booked.push(...economic.drafts.splice(0));

      expect(await failure(send(seeded, provider))).toMatchObject(lookFirst);
      expect(created(provider)).toHaveLength(1);
    });

    it("asks when the user has deleted the draft there", async () => {
      const seeded = await seedInvoice(fakes);
      loseAnswer({ reaches: true });
      await failure(send(seeded, provider));
      fakes.intercept = undefined;
      fakes.billy.invoices = [];
      fakes.deleteDineroInvoices();
      fakes.economic.drafts = [];

      // e-conomic would answer the same call with the deleted draft.
      expect(await failure(send(seeded, provider))).toMatchObject(lookFirst);
      expect(await linkOf(seeded, provider)).toBeNull();
      expect(created(provider)).toHaveLength(1);

      await send(seeded, provider, await askedAttempt(seeded, provider));
      expect(drafts(provider)).toHaveLength(1);
      expect(await linkOf(seeded, provider)).toBe(idOf(provider));
    });

    it("sees a draft that was linked after it read the invoice", async () => {
      // Without a contact there, the export makes one after it has read the
      // invoice and before it creates the draft.
      const seeded = await seedInvoice(fakes, { linked: false });
      const { acc, invoice } = seeded;
      let linked = false;
      fakes.intercept = async (request) => {
        if (request.method !== "POST" || linked) return undefined;
        if (!/\/(contacts|customers)$/.test(request.path)) return undefined;
        linked = true;
        // Another export lost its lock, but not its connection for long.
        await db
          .update(invoices)
          .set(
            {
              billy: { billyInvoiceId: "theirs" },
              dinero: { dineroInvoiceGuid: "theirs" },
              economic: { economicDraftInvoiceNumber: 4711 },
            }[provider],
          )
          .where(eq(invoices.id, invoice.id));
        await db.insert(integrationSyncLogs).values({
          userId: acc.userId,
          organizationId: acc.orgId,
          integrationType: provider,
          operation: "create_invoice_draft",
          status: "success",
          metadata: { invoiceId: invoice.id },
        });
        return undefined;
      };

      const error = await failure(send(seeded, provider));
      expect(linked).toBe(true);
      expect(created(provider)).toEqual([]);
      expect(await linkOf(seeded, provider)).toBe(
        provider === "economic" ? 4711 : "theirs",
      );
      expect(error.message).toContain("allerede eksporteret");
    });

    it.each(REPLACED)(
      "uses the draft when the answer was replaced: %s",
      async (_, replaced) => {
        const seeded = await seedInvoice(fakes);
        fakes.intercept = (request, answer) => {
          if (!isCreate(request)) return undefined;
          answer();
          return replaced();
        };
        const error = await failure(send(seeded, provider));
        expect(drafts(provider)).toHaveLength(1);

        fakes.intercept = undefined;
        fakes.economic.answers.clear();
        await send(seeded, provider);
        expect(created(provider)).toHaveLength(1);
        expect(await linkOf(seeded, provider)).toBe(idOf(provider));
        expect(error).toMatchObject(lookFirst);
      },
    );

    it("does not ask when the answer to an earlier step was replaced", async () => {
      const seeded = await seedInvoice(fakes, { linked: false });
      let steps = 0;
      fakes.intercept = (request, answer) => {
        if (request.method !== "POST" || isCreate(request)) return undefined;
        steps += 1;
        answer();
        return new Response(null, { status: 404 });
      };
      await failure(send(seeded, provider));
      expect(steps).toBe(1);
      expect(await attempts(seeded)).toEqual([]);

      fakes.intercept = undefined;
      await send(seeded, provider);
      expect(drafts(provider)).toHaveLength(1);
    });

    it("says that the login has run out, and leaves no attempt", async () => {
      const seeded = await seedInvoice(fakes);
      fakes.intercept = () => new Response(null, { status: 401 });
      const error = await failure(send(seeded, provider));
      expect(error.message).toContain(
        `${NAMES[provider]}-forbindelsen er udløbet eller ugyldig`,
      );
      expect(created(provider)).toEqual([]);
      expect(await attempts(seeded)).toEqual([]);

      fakes.intercept = undefined;
      await send(seeded, provider);
      expect(drafts(provider)).toHaveLength(1);
    });

    it("does not ask after a refusal", async () => {
      const seeded = await seedInvoice(fakes);
      fakes.intercept = (request) =>
        isCreate(request)
          ? Response.json(
              { errorCode: "E1", message: "Afvist" },
              { status: 422 },
            )
          : undefined;
      await failure(send(seeded, provider));
      fakes.intercept = undefined;
      expect(await attempts(seeded)).toEqual([]);
      await send(seeded, provider);
      expect(drafts(provider)).toHaveLength(1);
    });

    it("makes one draft for two clicks at the same time", async () => {
      const seeded = await seedInvoice(fakes);
      const results = await Promise.allSettled([
        send(seeded, provider),
        send(seeded, provider),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([
        "fulfilled",
        "rejected",
      ]);
      expect(created(provider)).toHaveLength(1);
      expect(await attempts(seeded)).toMatchObject([{ status: "success" }]);
    });
  });

  it.each([
    ["an empty answer", null],
    ["other words than its own", '{"message":"Unauthorized"}'],
  ])(
    "dinero: a login refused with %s is renewed before the draft is made",
    async (_, body) => {
      const seeded = await seedInvoice(fakes);
      await db
        .update(users)
        .set({
          dineroRefreshToken: encrypt("refresh"),
          dineroTokenExpiry: new Date(Date.now() + 3_600_000),
        })
        .where(eq(users.id, seeded.acc.userId));
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string | URL, init?: RequestInit) =>
          String(url).includes("connect.visma.com")
            ? Response.json({
                access_token: "new",
                refresh_token: "new-refresh",
                expires_in: 3600,
              })
            : fakes.fetch(url, init),
        ),
      );
      fakes.intercept = ({ headers }) =>
        headers.get("Authorization") === "Bearer new"
          ? undefined
          : new Response(body, { status: 401 });

      await send(seeded, "dinero");
      expect(created("dinero")).toHaveLength(1);
      expect(await linkOf(seeded, "dinero")).toBe(idOf("dinero"));
      expect(await attempts(seeded)).toMatchObject([{ status: "success" }]);
    },
  );

  it.each([
    ["billy", "/organization", ""],
    ["dinero", "/123/contacts", "pageSize=1&"],
  ] as const)(
    "%s: the login is only tried when nothing else was asked first",
    async (provider, path, query) => {
      const triedBeforeDraft = () =>
        fakes.requests
          .slice(0, fakes.requests.findIndex(isCreate))
          .filter((r) => r.path === path && r.query.includes(query)).length;
      await send(await seedInvoice(fakes), provider);
      expect(triedBeforeDraft()).toBe(1);

      fakes.requests = [];
      await send(await seedInvoice(fakes, { linked: false }), provider);
      expect(triedBeforeDraft()).toBe(0);
    },
  );
});
