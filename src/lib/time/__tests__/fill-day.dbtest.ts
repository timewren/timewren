import { and, eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";

vi.mock("@/lib/email/engagement", () => ({
  sendFirstTimeEntryEmail: vi.fn(async () => undefined),
}));

/**
 * "Udfyld" i ugevisningens huller: kopiér den seneste tidligere dag med tid
 * til en tom dag. Mod rigtig Postgres og den rigtige time-router.
 */
it.skipIf(process.env.TT_DB_TESTS !== "1")(
  "udfylder en tom dag med posterne fra den seneste dag med tid, uden klippekort- og faktureret-status",
  async () => {
    const { seedFixture, sessionCaller } = await import(
      "@/lib/timer/__model__/world"
    );
    const { db } = await import("@/lib/db");
    const { timeEntries } = await import("@/lib/db/schema");
    const fx = await seedFixture();
    const api = sessionCaller(fx, { "x-timetrack-client": "web/model" });
    const A = fx.targets.A;

    const insert = (date: string, hours: string, description: string) =>
      db.insert(timeEntries).values({
        userId: fx.userId,
        organizationId: fx.orgId,
        projectId: A.projectId,
        clientId: A.clientId,
        description,
        hours,
        date: new Date(`${date}T00:00:00Z`),
        billableRate: "800",
        isBillable: true,
        isBilled: true,
        isPrepaid: true,
        source: "timer",
      } as never);
    await insert("2026-12-15", "1.00", "Tirsdag");
    await insert("2026-12-17", "3.50", "Torsdag formiddag");
    await insert("2026-12-17", "2.25", "Torsdag eftermiddag");

    const res = await api.time.fillDayFromPrevious({
      targetDate: "2026-12-18",
    });
    expect(res).toMatchObject({ count: 2, sourceDate: "2026-12-17" });
    expect(res.ids).toHaveLength(2);

    const copies = await db.query.timeEntries.findMany({
      where: and(
        eq(timeEntries.userId, fx.userId),
        eq(timeEntries.date, new Date("2026-12-18T00:00:00Z")),
      ),
    });
    expect(copies.map((c) => c.description).sort()).toEqual([
      "Torsdag eftermiddag",
      "Torsdag formiddag",
    ]);
    for (const c of copies) {
      expect(c).toMatchObject({
        isBilled: false,
        isPrepaid: false,
        source: "manual",
      });
    }

    // Gentaget klik på samme dag: dagen har tid nu, intet kopieres igen
    expect(
      await api.time.fillDayFromPrevious({ targetDate: "2026-12-18" }),
    ).toEqual({ count: 0, ids: [], sourceDate: null, alreadyFilled: true });

    // Intet inden for 14 dage: intet at kopiere
    expect(
      await api.time.fillDayFromPrevious({ targetDate: "2026-12-01" }),
    ).toEqual({ count: 0, ids: [], sourceDate: null, alreadyFilled: false });
  },
);

it.skipIf(process.env.TT_DB_TESTS !== "1")(
  "to faner der udfylder samme tomme dag samtidig, kopierer dagen én gang",
  async () => {
    const { seedFixture, sessionCaller } = await import(
      "@/lib/timer/__model__/world"
    );
    const { db } = await import("@/lib/db");
    const { timeEntries } = await import("@/lib/db/schema");
    const fx = await seedFixture();
    const tab1 = sessionCaller(fx, { "x-timetrack-client": "web/model" });
    const tab2 = sessionCaller(fx, { "x-timetrack-client": "web/model" });
    const A = fx.targets.A;
    await db.insert(timeEntries).values({
      userId: fx.userId,
      organizationId: fx.orgId,
      projectId: A.projectId,
      clientId: A.clientId,
      description: "Torsdag",
      hours: "7.40",
      date: new Date("2026-12-17T00:00:00Z"),
      isBillable: true,
      source: "manual",
    } as never);

    const results = await Promise.all([
      tab1.time.fillDayFromPrevious({ targetDate: "2026-12-18" }),
      tab2.time.fillDayFromPrevious({ targetDate: "2026-12-18" }),
      tab1.time.fillDayFromPrevious({ targetDate: "2026-12-18" }),
    ]);
    expect(results.map((r) => r.count).sort()).toEqual([0, 0, 1]);
    expect(results.filter((r) => r.alreadyFilled)).toHaveLength(2);

    const friday = await db.query.timeEntries.findMany({
      where: and(
        eq(timeEntries.userId, fx.userId),
        eq(timeEntries.date, new Date("2026-12-18T00:00:00Z")),
      ),
    });
    expect(friday.map((e) => Number(e.hours))).toEqual([7.4]);
  },
);

it.skipIf(process.env.TT_DB_TESTS !== "1")(
  "udfylder med én forbindelse i puljen: alle opslag går gennem transaktionen",
  async () => {
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const postgres = (await import("postgres")).default;
    const schema = await import("@/lib/db/schema");
    const { seedFixture, sessionCaller } = await import(
      "@/lib/timer/__model__/world"
    );
    const { db } = await import("@/lib/db");
    const fx = await seedFixture();
    const A = fx.targets.A;
    await db.insert(schema.timeEntries).values({
      userId: fx.userId,
      organizationId: fx.orgId,
      projectId: A.projectId,
      clientId: A.clientId,
      description: "Mandag",
      hours: "2.00",
      date: new Date("2026-12-14T00:00:00Z"),
      isBillable: true,
      source: "manual",
    } as never);

    // Én forbindelse: et opslag uden om transaktionen ville vente for evigt
    // på den forbindelse, transaktionen selv holder
    const client = postgres(process.env.DATABASE_URL ?? "", { max: 1 });
    try {
      const single = drizzle(client, { schema }) as unknown as typeof db;
      const api = sessionCaller(
        fx,
        { "x-timetrack-client": "web/model" },
        single,
      );
      const res = await Promise.race([
        api.time.fillDayFromPrevious({ targetDate: "2026-12-15" }),
        new Promise<"timeout">((r) => setTimeout(() => r("timeout"), 10_000)),
      ]);
      expect(res).toMatchObject({ count: 1, sourceDate: "2026-12-14" });
    } finally {
      await client.end({ timeout: 1 });
    }
  },
);
