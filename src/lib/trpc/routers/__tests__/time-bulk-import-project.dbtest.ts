/** Imported time ends on the client in the file, or the row is reported. */
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { clients, projects, timeEntries } from "@/lib/db/schema";
import { type Account, seedAccount, webCaller } from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

describe.skipIf(!enabled)("the project of imported time", () => {
  let acc: Account;
  let acme: string;
  let birk: string;

  const client = async (name: string) => {
    const [row] = await db
      .insert(clients)
      .values({ userId: acc.userId, organizationId: acc.orgId, name })
      .returning();
    return row.id;
  };
  const project = async (name: string, clientId: string | null) => {
    const [row] = await db
      .insert(projects)
      .values({
        userId: acc.userId,
        organizationId: acc.orgId,
        name,
        clientId,
      })
      .returning();
    return row.id;
  };
  const run = (
    rows: Array<{ projectName?: string; clientName?: string }>,
    defaultProjectId?: string,
  ) =>
    webCaller(acc).time.bulkImport({
      entries: rows.map((row) => ({
        date: "2026-11-05",
        hours: 1,
        description: "Møde",
        ...row,
      })),
      defaultProjectId,
    });
  const save = (projectId: string, clientId: string | null) =>
    db.insert(timeEntries).values({
      userId: acc.userId,
      organizationId: acc.orgId,
      projectId,
      clientId,
      description: "Møde",
      date: new Date("2026-11-05"),
      hours: "1.00",
    });
  const saved = () =>
    db
      .select({
        projectId: timeEntries.projectId,
        clientId: timeEntries.clientId,
      })
      .from(timeEntries)
      .where(eq(timeEntries.organizationId, acc.orgId));

  beforeEach(async () => {
    acc = await seedAccount();
    acme = await client("Acme");
    birk = await client("Birk");
  });

  it("uses the client when two have a project with the same name", async () => {
    const a = await project("Website", acme);
    const b = await project("website", birk);
    const rows = [
      { projectName: "Website", clientName: "acme" },
      { projectName: "Website", clientName: "Birk" },
    ];
    expect(await run(rows)).toEqual({ imported: 2, skipped: 0, errors: [] });
    expect(await saved()).toEqual(
      expect.arrayContaining([
        { projectId: a, clientId: acme },
        { projectId: b, clientId: birk },
      ]),
    );
    expect(await run(rows)).toEqual({ imported: 0, skipped: 2, errors: [] });
  });

  it("reports a row that does not fit one project, and imports the rest", async () => {
    await project("Website", acme);
    await project("Website", birk);
    const app = await project("App", birk);
    const result = await run([
      { projectName: "Website" },
      { projectName: "App", clientName: "Acme" },
      { projectName: "App", clientName: "Findes ikke" },
      { projectName: "App" },
    ]);
    expect(result).toEqual({
      imported: 1,
      skipped: 0,
      errors: [
        { row: 1, error: expect.stringMatching(/^Flere projekter.*Website/) },
        { row: 2, error: expect.stringMatching(/App.*Acme/) },
        { row: 3, error: expect.stringMatching(/App.*Findes ikke/) },
      ],
    });
    expect(await saved()).toEqual([{ projectId: app, clientId: birk }]);
  });

  it("does not use the default project for another client", async () => {
    const standard = await project("Standard", birk);
    const result = await run(
      [
        { projectName: "Ukendt", clientName: "Acme" },
        { projectName: "Ukendt", clientName: "Birk" },
      ],
      standard,
    );
    expect(result).toEqual({ imported: 2, skipped: 0, errors: [] });
    expect(await saved()).toEqual(
      expect.arrayContaining([
        { projectId: null, clientId: acme },
        { projectId: standard, clientId: birk },
      ]),
    );
  });

  it("uses the default project when the file has none we know", async () => {
    const standard = await project("Standard", birk);
    expect(await run([{ clientName: "Findes ikke" }], standard)).toMatchObject({
      imported: 1,
      errors: [],
    });
    expect(await saved()).toEqual([{ projectId: standard, clientId: birk }]);
  });

  it("keeps the client when the project has none", async () => {
    const free = await project("Intern", null);
    await run([{ projectName: "Intern", clientName: "Acme" }]);
    expect(await saved()).toEqual([{ projectId: free, clientId: acme }]);
  });

  it("tells clients apart when there is no project", async () => {
    const rows = [{ clientName: "Acme" }, { clientName: "Birk" }];
    expect(await run(rows)).toMatchObject({ imported: 2, skipped: 0 });
    expect(await run(rows)).toMatchObject({ imported: 0, skipped: 2 });
  });

  it("tells clients apart on a project without a client", async () => {
    await project("Support", null);
    const carl = await client("Carl");
    const rows = ["Acme", "Birk", "Carl"].map((clientName) => ({
      projectName: "Support",
      clientName,
    }));
    await run(rows.slice(0, 1));
    expect(await run(rows)).toEqual({ imported: 2, skipped: 1, errors: [] });
    expect((await saved()).map((e) => e.clientId).toSorted()).toEqual(
      [acme, birk, carl].toSorted(),
    );
    expect(await run(rows)).toEqual({ imported: 0, skipped: 3, errors: [] });
  });

  it("knows time that was saved without the client", async () => {
    const support = await project("Support", null);
    const own = await project("Website", acme);
    // As an earlier import saved it
    for (const projectId of [support, own]) await save(projectId, null);
    const row = { projectName: "Support", clientName: "Acme" };
    const rows = [row, row, { projectName: "Website", clientName: "Acme" }];
    expect(await run(rows)).toEqual({ imported: 0, skipped: 3, errors: [] });

    // It is the time of one client only
    const both = [row, { ...row, clientName: "Birk" }];
    expect(await run(both)).toEqual({ imported: 1, skipped: 1, errors: [] });
    expect(await run(both)).toEqual({ imported: 0, skipped: 2, errors: [] });
  });

  it("knows time by its project when the client has changed", async () => {
    await save(await project("Website", acme), birk);
    // The file has no client, but somebody has added it since
    await save(await project("Support", null), birk);
    expect(
      await run([{ projectName: "Website" }, { projectName: "Support" }]),
    ).toEqual({ imported: 0, skipped: 2, errors: [] });
  });

  it("does not choose between two clients with the same name", async () => {
    const other = await client("Acme");
    const web = await project("Website", other);
    const result = await run([
      { clientName: "Acme" },
      { projectName: "Website", clientName: "Acme" },
    ]);
    expect(result).toEqual({
      imported: 1,
      skipped: 0,
      errors: [{ row: 1, error: expect.stringMatching(/^Flere kunder.*Acme/) }],
    });
    expect(await saved()).toEqual([{ projectId: web, clientId: other }]);
  });
});
