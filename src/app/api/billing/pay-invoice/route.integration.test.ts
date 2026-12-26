import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { NextRequest } from "next/server";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as schema from "@/lib/db/schema";
import {
  members,
  organizations,
  subscriptions,
  users,
  verifications,
} from "@/lib/db/schema";
import {
  connectTestDb,
  isolatedTestDatabase,
  testPostgres,
} from "@/test/test-db";

const state = vi.hoisted(() => ({ db: null as unknown }));
const alunta = vi.hoisted(() => ({
  invoices: { get: vi.fn(), list: vi.fn() },
  portalLinks: { create: vi.fn() },
}));
const stripe = vi.hoisted(() => ({
  invoices: { retrieve: vi.fn(), list: vi.fn() },
  billingPortal: { sessions: { create: vi.fn() } },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    return state.db;
  },
}));
vi.mock("@/lib/alunta", () => ({ alunta }));
vi.mock("@/lib/stripe", () => ({ getStripe: () => stripe }));
vi.mock("@/lib/utils/sentry", () => ({ captureRouteError: vi.fn() }));
vi.mock("next-intl/server", () => ({ getLocale: async () => "da" }));
vi.mock("@/lib/email/recipient-locale", () => ({
  getRecipientLocale: async () => "da",
}));

import {
  createPaymentLinkToken,
  PAYMENT_LINK_PATH,
  PAYMENT_LINK_TTL_MS,
} from "@/lib/billing/payment-link";
import { GET, POST } from "./route";

const PAY_URL = "https://app.alunta.com/pay-invoice/1042?a=1&b=2";
const DAY = 864e5;

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  "betalingslink til én faktura",
  () => {
    const testDb = isolatedTestDatabase();
    let client: ReturnType<typeof testPostgres>;
    let db: ReturnType<typeof drizzle<typeof schema>>;

    const id = randomUUID();
    const orgId = `org_${id}`;
    const owner = `owner_${id}`;
    const member = `member_${id}`;
    const pastDueSince = new Date(
      Math.floor(Date.now() / 1000) * 1000 - 3 * DAY,
    );

    const invoice = (over: Record<string, unknown> = {}) => ({
      data: {
        uuid: "inv_1",
        number: 1042,
        status: "overdue",
        is_cancelled: false,
        outstanding: 9875,
        total: 7900,
        currency: "DKK",
        date: pastDueSince.toISOString(),
        pay_url: PAY_URL,
        customer: { uuid: "cus_alunta", name: "Hemmelig Kunde ApS" },
        invoice_lines: [
          { subscription_uuid: "sub_alunta", text: "Hemmelig linje" },
        ],
        ...over,
      },
    });

    // Hvert token får sit eget udløb og dermed sit eget engangsbrug.
    let tick = 0;
    const token = (
      over: Partial<Parameters<typeof createPaymentLinkToken>[0]> = {},
      now = Date.now() - ++tick,
    ) =>
      createPaymentLinkToken(
        {
          subscriptionId: id,
          userId: owner,
          pastDueSince: pastDueSince.getTime(),
          provider: "alunta",
          invoiceId: "inv_1",
          ...over,
        },
        now,
      );
    const request = (t: string, method = "GET", ip = randomUUID()) =>
      new NextRequest(
        `http://localhost${PAYMENT_LINK_PATH}?token=${encodeURIComponent(t)}`,
        { method, headers: { "x-forwarded-for": ip } },
      );
    const claimed = () => db.$count(verifications);

    beforeAll(async () => {
      await testDb.create();
      client = testPostgres({ max: 4, database: testDb.name });
      await connectTestDb(client);
      db = drizzle(client, { schema });
      state.db = db;
      for (const userId of [owner, member]) {
        await db.insert(users).values({
          id: userId,
          name: "Hemmeligt Navn",
          email: `${userId}@example.test`,
        });
      }
      await db
        .insert(organizations)
        .values({ id: orgId, name: "Test", slug: orgId });
      await db.insert(members).values([
        { id: `m1_${id}`, organizationId: orgId, userId: owner, role: "owner" },
        {
          id: `m2_${id}`,
          organizationId: orgId,
          userId: member,
          role: "member",
        },
      ]);
      await db.insert(subscriptions).values({
        id,
        userId: owner,
        organizationId: orgId,
        status: "past_due",
        billingCycle: "monthly",
        trialEndsAt: pastDueSince,
        pastDueSince,
        aluntaCustomerId: "cus_alunta",
        aluntaSubscriptionId: "sub_alunta",
      });
    });

    afterAll(async () => {
      vi.unstubAllEnvs();
      await client?.end();
      await testDb.drop();
    });

    beforeEach(async () => {
      vi.unstubAllEnvs();
      vi.stubEnv(
        "DUNNING_INVOICE_LINK_FROM",
        new Date(pastDueSince.getTime() - DAY).toISOString(),
      );
      alunta.invoices.get.mockReset().mockResolvedValue(invoice());
      stripe.invoices.retrieve.mockReset();
      await db.delete(verifications);
      await db
        .update(subscriptions)
        .set({ status: "past_due", pastDueSince })
        .where(eq(subscriptions.id, id));
    });

    const expectDead = async (t: string) => {
      for (const res of [
        await GET(request(t)),
        await POST(request(t, "POST")),
      ]) {
        expect(res.status).toBe(410);
        const html = await res.text();
        expect(html).toContain("/dashboard/settings/subscription");
        expect(html).not.toContain("<form");
        expect(html).not.toContain("pay.example.test");
      }
      expect(await claimed()).toBe(0);
    };

    it("viser kun fakturanummer og beløb og en knap", async () => {
      const res = await GET(request(token()));
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const html = await res.text();
      expect(html).toContain("Faktura 1042");
      expect(html.replace(/\s/g, " ")).toContain("98,75 kr. på fakturaen.");
      expect(html).toContain('<form method="POST"');
      expect(html).toContain("Betal fakturaen");
      expect(html).toContain("skifter ikke dit faste kort");
      expect(html).not.toContain("Hemmelig");
      expect(html).not.toContain("example.test");
    });

    it("virker efter mailprogrammets forhåndshentning (GET og HEAD)", async () => {
      const t = token();
      for (const method of ["HEAD", "GET", "HEAD", "GET", "GET"]) {
        expect((await GET(request(t, method))).status).toBe(200);
      }
      expect(await claimed()).toBe(0);

      const res = await POST(request(t, "POST"));
      expect(res.status).toBe(200);
      // Ingen HTTP-viderestilling: CSP'ens form-action ville blokere den.
      expect(res.headers.get("location")).toBeNull();
      const html = await res.text();
      const url = PAY_URL.replace("&", "&amp;");
      expect(html).toContain(
        `<meta http-equiv="refresh" content="0;url=${url}">`,
      );
      expect(html).toContain(`<a href="${url}"`);
    });

    it("lader præcis ét af to samtidige POST gå igennem", async () => {
      const t = token();
      const all = await Promise.all([
        POST(request(t, "POST")),
        POST(request(t, "POST")),
      ]);
      expect(all.map((res) => res.status).sort()).toEqual([200, 410]);
      expect((await GET(request(t))).status).toBe(410);
      expect((await POST(request(t, "POST"))).status).toBe(410);
    });

    it("bruger ikke linket op, når udbyderen fejler", async () => {
      const t = token();
      alunta.invoices.get.mockRejectedValueOnce(new Error("down"));
      const failed = await POST(request(t, "POST"));
      expect(failed.status).toBe(502);
      expect(await failed.text()).not.toContain("<form");
      expect(await claimed()).toBe(0);
      expect((await POST(request(t, "POST"))).status).toBe(200);
    });

    it.each([
      ["betalt", { status: "paid", outstanding: 0 }],
      ["annulleret", { is_cancelled: true }],
      ["krediteret", { status: "credited", outstanding: 0 }],
    ])("siger, at fakturaen er %s, uden betalingsknap", async (word, over) => {
      alunta.invoices.get.mockResolvedValue(invoice(over));
      const t = token();
      for (const res of [
        await GET(request(t)),
        await POST(request(t, "POST")),
      ]) {
        const html = await res.text();
        expect(html).toContain(`Fakturaen er ${word}`);
        expect(html).toContain("1042");
        expect(html).not.toContain("<form");
        expect(html).not.toContain("pay.example.test");
      }
      expect(await claimed()).toBe(0);
    });

    it("siger, at fakturaen er betalt, når restancen er slut", async () => {
      await db
        .update(subscriptions)
        .set({ status: "active", pastDueSince: null })
        .where(eq(subscriptions.id, id));
      const t = token();
      // Udbyderen er bagud: linket kan stadig ikke bruges.
      await expectDead(t);
      alunta.invoices.get.mockResolvedValue(
        invoice({ status: "paid", outstanding: 0 }),
      );
      expect(await (await GET(request(t))).text()).toContain(
        "Fakturaen er betalt",
      );
    });

    it.each([
      ["et almindeligt medlem", () => token({ userId: member })],
      ["en ukendt bruger", () => token({ userId: "nobody" })],
      ["en anden udbyder", () => token({ provider: "stripe" })],
      ["et ukendt abonnement", () => token({ subscriptionId: randomUUID() })],
      ["et udløbet link", () => token({}, Date.now() - PAYMENT_LINK_TTL_MS)],
      // Samme længde: kun selve sammenligningen kan afvise den.
      [
        "en ændret signatur",
        () => token().replace(/\.(.)/, (_, c) => `.${c === "A" ? "B" : "A"}`),
      ],
      [
        "en anden faktura med den oprindelige signatur",
        () => {
          const [payload, signature] = token().split(".");
          const claims = JSON.parse(
            Buffer.from(payload, "base64url").toString("utf8"),
          ) as unknown[];
          claims[4] = "inv_2";
          const changed = Buffer.from(JSON.stringify(claims)).toString(
            "base64url",
          );
          return `${changed}.${signature}`;
        },
      ],
      ["intet token", () => ""],
    ])("afviser %s uden opslag hos udbyderen", async (_name, make) => {
      await expectDead(make());
      expect(alunta.invoices.get).not.toHaveBeenCalled();
      expect(stripe.invoices.retrieve).not.toHaveBeenCalled();
    });

    it("dør, når kontakten slukkes eller flyttes frem", async () => {
      const t = token();
      expect((await GET(request(t))).status).toBe(200);
      for (const value of [
        "",
        "ikke en dato",
        new Date(pastDueSince.getTime() + DAY).toISOString(),
        new Date(Date.now() + DAY).toISOString(),
      ]) {
        vi.stubEnv("DUNNING_INVOICE_LINK_FROM", value);
        await expectDead(t);
      }
    });

    it("dør, når modtageren ikke længere er ejer eller admin", async () => {
      const t = token();
      const mine = and(
        eq(members.organizationId, orgId),
        eq(members.userId, owner),
      );
      await db.update(members).set({ role: "member" }).where(mine);
      try {
        await expectDead(t);
      } finally {
        await db.update(members).set({ role: "owner" }).where(mine);
      }
      expect((await GET(request(t))).status).toBe(200);
    });

    it("dør, når modtageren bliver spærret", async () => {
      const t = token();
      await db.update(users).set({ banned: true }).where(eq(users.id, owner));
      try {
        await expectDead(t);
      } finally {
        await db
          .update(users)
          .set({ banned: false })
          .where(eq(users.id, owner));
      }
    });

    it("dør, når en ny restanceperiode begynder", async () => {
      const t = token();
      await db
        .update(subscriptions)
        .set({ pastDueSince: new Date(pastDueSince.getTime() + DAY) })
        .where(eq(subscriptions.id, id));
      await expectDead(t);
    });

    it("bruger ikke en faktura, der hører til en anden", async () => {
      alunta.invoices.get.mockResolvedValue(
        invoice({ customer: { uuid: "cus_other" } }),
      );
      await expectDead(token());
    });

    it("begrænser antallet af kald pr. IP", async () => {
      const ip = randomUUID();
      const t = token();
      for (let i = 0; i < 30; i++) await GET(request(t, "GET", ip));
      const calls = alunta.invoices.get.mock.calls.length;
      expect((await GET(request(t, "GET", ip))).status).toBe(429);
      expect((await POST(request(t, "POST", ip))).status).toBe(429);
      expect(alunta.invoices.get).toHaveBeenCalledTimes(calls);
      expect(await claimed()).toBe(0);
    });

    it("åbner Stripes fakturaside for en TimeWren-konto", async () => {
      vi.stubEnv("MULTIBRAND_ENABLED", "1");
      vi.stubEnv("TIMEWREN_APP_ENABLED", "1");
      vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_dummy");
      await db
        .update(users)
        .set({ brand: "timewren" })
        .where(eq(users.id, owner));
      await db
        .update(subscriptions)
        .set({
          stripeCustomerId: "cus_stripe",
          stripeSubscriptionId: "sub_stripe",
        })
        .where(eq(subscriptions.id, id));
      stripe.invoices.retrieve.mockResolvedValue({
        id: "in_1",
        number: "TW-0007",
        status: "open",
        customer: "cus_stripe",
        parent: { subscription_details: { subscription: "sub_stripe" } },
        amount_remaining: 1100,
        amount_paid: 0,
        pre_payment_credit_notes_amount: 0,
        currency: "eur",
        hosted_invoice_url: "https://invoice.stripe.com/i/1",
      });
      try {
        const t = token({ provider: "stripe", invoiceId: "in_1" });
        expect(await (await GET(request(t))).text()).toContain("TW-0007");
        const res = await POST(request(t, "POST"));
        expect(res.status).toBe(200);
        expect(await res.text()).toContain("https://invoice.stripe.com/i/1");
        expect(stripe.invoices.retrieve).toHaveBeenCalledWith("in_1");
        expect(alunta.invoices.get).not.toHaveBeenCalled();
      } finally {
        await db
          .update(users)
          .set({ brand: "timetrack" })
          .where(eq(users.id, owner));
        await db
          .update(subscriptions)
          .set({ stripeCustomerId: null, stripeSubscriptionId: null })
          .where(eq(subscriptions.id, id));
      }
    });

    // Sidst: gælder hele filens kald.
    it("åbner aldrig kundeportalen", () => {
      expect(alunta.portalLinks.create).not.toHaveBeenCalled();
      expect(stripe.billingPortal.sessions.create).not.toHaveBeenCalled();
    });
  },
);
