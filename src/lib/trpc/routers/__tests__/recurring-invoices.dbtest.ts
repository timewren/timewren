/**
 * The recurring invoice router against a real database: validation, scope,
 * client access, and the rhythm when an agreement is changed or paused.
 *
 * Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md).
 */
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  prepaidPackages,
  projects,
  recurringInvoices,
} from "@/lib/db/schema";
import {
  type Account,
  seedAccount,
  seedMember,
  webCaller,
} from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";
const MISSING = "00000000-0000-4000-8000-000000000000";
const LINE = { description: "Hosting", quantity: "1", unitPrice: "500" };

async function seedClient(acc: Account, values: Record<string, unknown> = {}) {
  const [row] = await db
    .insert(clients)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      name: "Kunde",
      ...values,
    } as never)
    .returning();
  return row.id;
}

async function seedCard(
  acc: Account,
  clientId: string,
  values: Record<string, unknown> = {},
) {
  const [row] = await db
    .insert(prepaidPackages)
    .values({
      userId: acc.userId,
      organizationId: acc.orgId,
      clientId,
      name: "Kort",
      totalHours: "10",
      usedHours: "0",
      remainingHours: "10",
      hourlyRate: "800",
      totalValue: "8000",
      purchaseDate: new Date("2026-10-01"),
      renewalInterval: "quarterly",
      renewalNextAt: new Date("2027-01-31T12:00:00Z"),
      ...values,
    } as never)
    .returning();
  return row.id;
}

const template = (clientId: string, extra: Record<string, unknown> = {}) =>
  ({
    name: "Hosting",
    clientId,
    billingMode: "fixed",
    lines: [LINE],
    interval: "monthly",
    nextRunDate: "2026-12-31",
    ...extra,
  }) as never;

describe.skipIf(!enabled)("recurringInvoices", () => {
  let acc: Account;
  let clientId: string;
  let api: ReturnType<typeof webCaller>["recurringInvoices"];

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T10:00:00Z"));
    acc = await seedAccount();
    clientId = await seedClient(acc);
    api = webCaller(acc).recurringInvoices;
    return () => vi.useRealTimers();
  });

  // Not a validation error: that would hide the rule being tested
  const refused = async (promise: Promise<unknown>, code: string) => {
    const error = await promise.then(
      () => undefined,
      (e) => e,
    );
    expect(error).toMatchObject({ code });
    expect(error.cause?.name).not.toBe("ZodError");
  };

  it("creates and lists a fixed agreement", async () => {
    const row = await api.create(template(clientId, { notes: "  Tak  " }));
    expect(row).toMatchObject({
      userId: acc.userId,
      organizationId: acc.orgId,
      clientId,
      interval: "monthly",
      nextRunDate: "2026-12-31",
      anchorDay: 31,
      notes: "Tak",
      isPaused: false,
    });
    const list = await api.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: row.id,
      client: { id: clientId, name: "Kunde" },
      lastRun: null,
    });
    expect(await api.list({ clientId: MISSING })).toEqual([]);
  });

  it.each([
    ["no lines", { lines: [] }],
    ["lines worth nothing", { lines: [{ ...LINE, unitPrice: "0" }] }],
    ["a first date in the past", { nextRunDate: "2026-12-14" }],
    ["an unknown invoice template", { invoiceTemplateId: MISSING }],
    [
      "a prepaid card on hourly billing",
      {
        billingMode: "time",
        prepaidPackageId: MISSING,
      },
    ],
  ])("refuses %s", async (_name, extra) => {
    await refused(api.create(template(clientId, extra)), "BAD_REQUEST");
    expect(await api.list()).toEqual([]);
  });

  it("refuses archived, example and other organisations' clients", async () => {
    const other = await seedAccount();
    const archived = await seedClient(acc, { isArchived: true });
    const demo = await seedClient(acc, { isDemoData: true });
    const foreign = await seedClient(other);
    await refused(api.create(template(archived)), "BAD_REQUEST");
    await refused(api.create(template(demo)), "NOT_FOUND");
    await refused(api.create(template(foreign)), "NOT_FOUND");
  });

  it("keeps a project only on hourly billing, and only the client's own", async () => {
    const [project, otherProject] = await db
      .insert(projects)
      .values(
        [clientId, await seedClient(acc)].map((id) => ({
          userId: acc.userId,
          organizationId: acc.orgId,
          name: "Projekt",
          clientId: id,
        })) as never,
      )
      .returning();
    const hourly = { billingMode: "time", lines: [], projectId: project.id };
    expect(await api.create(template(clientId, hourly))).toMatchObject({
      projectId: project.id,
    });
    expect(
      await api.create(template(clientId, { projectId: project.id })),
    ).toMatchObject({ projectId: null });
    await refused(
      api.create(template(clientId, { ...hourly, projectId: otherProject.id })),
      "NOT_FOUND",
    );
  });

  describe("linked to a prepaid card", () => {
    it("follows the card's renewal, and a card has one agreement", async () => {
      const prepaidPackageId = await seedCard(acc, clientId);
      const input = template(clientId, { prepaidPackageId, lines: [] });
      expect(await api.create(input)).toMatchObject({
        prepaidPackageId,
        interval: "quarterly",
        nextRunDate: "2027-01-31",
        anchorDay: 31,
      });
      await refused(api.create(input), "BAD_REQUEST");
      expect(await api.list()).toHaveLength(1);
    });

    it("refuses a card without renewal or for another client", async () => {
      const plain = await seedCard(acc, clientId, {
        renewalInterval: null,
        renewalNextAt: null,
      });
      const foreign = await seedCard(acc, await seedClient(acc));
      await refused(
        api.create(template(clientId, { prepaidPackageId: plain })),
        "BAD_REQUEST",
      );
      await refused(
        api.create(template(clientId, { prepaidPackageId: foreign })),
        "NOT_FOUND",
      );
    });
  });

  describe("update", () => {
    it("keeps the anchor day when the date is unchanged", async () => {
      const { id } = await api.create(template(clientId));
      // Next run fell on a shorter month
      await db
        .update(recurringInvoices)
        .set({ nextRunDate: "2027-02-28" })
        .where(eq(recurringInvoices.id, id));
      const input = template(clientId, {
        id,
        name: "Nyt navn",
        nextRunDate: "2027-02-28",
      });
      expect(await api.update(input)).toMatchObject({
        name: "Nyt navn",
        anchorDay: 31,
      });
      expect(
        await api.update(template(clientId, { id, nextRunDate: "2027-03-15" })),
      ).toMatchObject({ anchorDay: 15 });
    });

    it("refuses a new date in the past", async () => {
      const { id } = await api.create(template(clientId));
      await refused(
        api.update(template(clientId, { id, nextRunDate: "2026-12-01" })),
        "BAD_REQUEST",
      );
    });
  });

  it("skips the periods that passed during a pause", async () => {
    const { id } = await api.create(template(clientId));
    expect(await api.setPaused({ id, paused: true })).toMatchObject({
      isPaused: true,
      nextRunDate: "2026-12-31",
    });
    vi.setSystemTime(new Date("2027-02-10T10:00:00Z"));
    expect(await api.setPaused({ id, paused: false })).toMatchObject({
      isPaused: false,
      nextRunDate: "2027-02-28",
      anchorDay: 31,
    });
  });

  it("archives instead of deleting", async () => {
    const { id } = await api.create(template(clientId));
    await api.delete({ id });
    expect(await api.list()).toEqual([]);
    const row = await db.query.recurringInvoices.findFirst({
      where: eq(recurringInvoices.id, id),
    });
    expect(row?.isArchived).toBe(true);
    await refused(api.setPaused({ id, paused: true }), "NOT_FOUND");
  });

  it("gives another organisation no access", async () => {
    const { id } = await api.create(template(clientId));
    const other = webCaller(await seedAccount()).recurringInvoices;
    expect(await other.list()).toEqual([]);
    await refused(other.delete({ id }), "NOT_FOUND");
    await refused(other.setPaused({ id, paused: true }), "NOT_FOUND");
    await refused(other.update(template(clientId, { id })), "NOT_FOUND");
  });

  it("gives a restricted member only their own clients", async () => {
    const visible = await seedClient(acc);
    const { id: hidden } = await api.create(template(clientId));
    const { id: shown } = await api.create(template(visible));
    const member = webCaller(
      await seedMember(acc, { clientIds: [visible] }),
    ).recurringInvoices;
    expect((await member.list()).map((r) => r.id)).toEqual([shown]);
    await refused(member.create(template(clientId)), "FORBIDDEN");
    await refused(member.delete({ id: hidden }), "FORBIDDEN");
    await refused(member.setPaused({ id: hidden, paused: true }), "FORBIDDEN");
    await refused(
      member.update(template(clientId, { id: hidden })),
      "FORBIDDEN",
    );
  });
});
