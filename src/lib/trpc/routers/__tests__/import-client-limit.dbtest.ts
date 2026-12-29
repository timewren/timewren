/**
 * The client limit on the free plan, for every importer in the web app: under,
 * at and over the limit, existing clients, simultaneous imports, paid plans and
 * self-hosted. Over the limit nothing at all is created.
 *
 * Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md).
 */
import { and, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  employeeProfiles,
  organizationModules,
  prepaidPackages,
  projects,
  subscriptions,
  tasks,
  timeEntries,
  users,
} from "@/lib/db/schema";
import { lockClientCapacity } from "@/lib/imports/client-capacity";
import { appCodeOf, upgradeUrlOf } from "@/lib/trpc/app-code";
import { enterpriseTimelogImportRouter } from "@/lib/trpc/routers/enterprise/timelog-import";
import { encrypt } from "@/lib/utils/encryption";
import { type Account, seedAccount, webCaller } from "../ext/__tests__/fixture";
import { seedClient } from "./db-seed";

const enabled = process.env.TT_DB_TESTS === "1";
process.env.ENCRYPTION_KEY ??= "a".repeat(64);

const contacts = vi.hoisted(() => ({
  billy: [] as Array<Record<string, unknown>>,
  dinero: [] as Array<Record<string, unknown>>,
  economic: [] as Array<Record<string, unknown>>,
}));
vi.mock("@/lib/integrations/billy", async (original) => ({
  ...(await original<typeof import("@/lib/integrations/billy")>()),
  BillyIntegration: class {
    getContacts = async () => contacts.billy;
  },
}));
vi.mock("@/lib/integrations/dinero", async (original) => ({
  ...(await original<typeof import("@/lib/integrations/dinero")>()),
  DineroIntegration: class {
    getAllContacts = async () => contacts.dinero;
  },
}));
vi.mock("@/lib/integrations/economic", async (original) => ({
  ...(await original<typeof import("@/lib/integrations/economic")>()),
  EconomicIntegration: class {
    getAllCustomers = async () => contacts.economic;
  },
}));

const names = (n: number, prefix = "Ny") =>
  Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`);

/** Two entries on two projects per client. */
const rowsFor = (list: string[]) =>
  list.flatMap((c) => [
    [c, "Web"],
    [c, "App"],
  ]);
const togglCsv = (list: string[]) =>
  [
    "Client,Project,Description,Task,Tags,Billable,Start date,Start time,End date,End time,Duration,Amount (DKK)",
    ...rowsFor(list).map(
      ([c, p]) => `${c},${p},Arbejde,,,Yes,2026-11-20,,,,01:00:00,`,
    ),
  ].join("\n");
const clockifyCsv = (list: string[]) =>
  [
    "Project,Client,Description,Task,Tags,Billable,Start Date,Start Time,End Date,End Time,Duration (h),Duration (decimal)",
    ...rowsFor(list).map(
      ([c, p]) => `${p},${c},Arbejde,,,Yes,2026-11-20,,,,01:00:00,1.00`,
    ),
  ].join("\n");
const harvestCsv = (list: string[]) =>
  [
    "Date,Client,Project,Task,Notes,Hours,Billable?,Invoiced?,Billable Rate,External Reference URL",
    ...rowsFor(list).map(([c, p]) => `2026-11-20,${c},${p},T,,1,Yes,No,,`),
  ].join("\n");
const effihubFiles = (list: string[]) => ({
  customersCSV: [
    "Kunde ID;Kunde;Kundetype",
    ...list.map((c, i) => `${i + 1};${c};Firma`),
  ].join("\n"),
  usersCSV: null,
  tasksCSV: [
    "Kunde;Forbrug;Forbrugsenhed;Opgavebeskrivelse;Dato;Klippekort ID;Opgave type;Faktureringsstatus;Opgave detaljer",
    ...list.flatMap((c) => [
      `${c};01:00;timer;Et;20.11.2026;---;Timeseddel;;`,
      `${c};01:00;timer;To;21.11.2026;---;Timeseddel;;`,
    ]),
  ].join("\n"),
  prepaidPlansCSV: [
    "Klippekort ID;Kunde;Klip;Klip værdi;Klip enhed;Klip brugt;Klip status;Salgspris;Udløbsdato;Klippekort navn;Kommentarer",
    ...list.map((c, i) => `K${i};${c};10;1;timer;0;Aktiv;1.000,00;---;Kort;`),
  ].join("\n"),
  planTemplatesCSV: null,
  labelsCSV: null,
});

const count = async (
  acc: Account,
  table:
    | typeof clients
    | typeof projects
    | typeof timeEntries
    | typeof tasks
    | typeof prepaidPackages,
) =>
  db.$count(
    table,
    and(eq(table.userId, acc.userId), eq(table.organizationId, acc.orgId)),
  );
const expectNothingCreated = async (acc: Account, clientsBefore = 0) => {
  expect(await count(acc, clients)).toBe(clientsBefore);
  for (const table of [projects, timeEntries, tasks, prepaidPackages]) {
    expect(await count(acc, table)).toBe(0);
  }
};
const fill = async (acc: Account, n: number) => {
  for (const name of names(n, "Gammel")) await seedClient(acc, { name });
};
const caught = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e,
  );
const expectLimitError = (err: unknown) => {
  expect(appCodeOf(err)).toBe("PLAN_LIMIT_REACHED");
  expect(upgradeUrlOf(err)).toMatch(/\/dashboard\/settings\/subscription$/);
};

describe.skipIf(!enabled)("client limit in the web importers", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  type Api = ReturnType<typeof webCaller>["integrations"];
  const sources = [
    [
      "toggl",
      (api: Api, list: string[], newClients?: string[]) =>
        api.importToggl({ csvContent: togglCsv(list), newClients }),
      (list: string[]) => ({ source: "toggl", csvContent: togglCsv(list) }),
    ],
    [
      "clockify",
      (api: Api, list: string[], newClients?: string[]) =>
        api.importClockify({ csvContent: clockifyCsv(list), newClients }),
      (list: string[]) => ({
        source: "clockify",
        csvContent: clockifyCsv(list),
      }),
    ],
    [
      "harvest",
      (api: Api, list: string[], newClients?: string[]) =>
        api.importHarvest({ csvContent: harvestCsv(list), newClients }),
      (list: string[]) => ({ source: "harvest", csvContent: harvestCsv(list) }),
    ],
    [
      "effihub",
      (api: Api, list: string[], newClients?: string[]) =>
        api.importEffihub({ ...effihubFiles(list), newClients }),
      (list: string[]) => ({ source: "effihub", ...effihubFiles(list) }),
    ],
  ] as const;

  describe.each(sources)("%s", (source, run, previewInput) => {
    it("imports under and up to the limit", async () => {
      const acc = await seedAccount("free");
      const api = webCaller(acc).integrations;
      expect(await run(api, names(2))).toMatchObject({
        clients: 2,
        timeEntries: 4,
        omittedClients: [],
      });
      expect(await run(api, ["Ny 3"])).toMatchObject({ clients: 1 });
      expect(await count(acc, clients)).toBe(3);
      expect(await count(acc, timeEntries)).toBe(6);
    });

    it("creates nothing over the limit", async () => {
      const acc = await seedAccount("free");
      const api = webCaller(acc).integrations;
      expectLimitError(await caught(run(api, names(4))));
      // A choice with too many clients is refused too
      expectLimitError(await caught(run(api, names(5), names(4))));
      await expectNothingCreated(acc);
    });

    it("imports the chosen clients and says what was left out", async () => {
      const acc = await seedAccount("free");
      await fill(acc, 1);
      const api = webCaller(acc).integrations;
      const result = await run(
        api,
        ["Gammel 1", ...names(4)],
        ["Ny 2", "Ny 4"],
      );
      expect(result).toMatchObject({ clients: 2, timeEntries: 6 });
      const counts = {
        timeEntries: 2,
        ...(source === "effihub" ? { prepaidPackages: 1 } : { projects: 2 }),
      };
      expect(result.omittedClients).toEqual([
        expect.objectContaining({ name: "Ny 1", ...counts }),
        expect.objectContaining({ name: "Ny 3", ...counts }),
      ]);
      const rows = await db
        .select({ name: clients.name })
        .from(clients)
        .where(eq(clients.organizationId, acc.orgId));
      expect(rows.map((r) => r.name).sort()).toEqual([
        "Gammel 1",
        "Ny 2",
        "Ny 4",
      ]);
      expect(await count(acc, timeEntries)).toBe(6);
    });

    it("always imports time for existing clients, also over the limit", async () => {
      const acc = await seedAccount("free");
      await fill(acc, 5);
      const api = webCaller(acc).integrations;
      expect(await run(api, names(5, "Gammel"))).toMatchObject({
        clients: 0,
        timeEntries: 10,
        omittedClients: [],
      });
      expectLimitError(await caught(run(api, ["Gammel 1", "Ny 1"])));
      expect(await count(acc, clients)).toBe(5);
      expect(await count(acc, timeEntries)).toBe(10);
      expect(await run(api, ["Gammel 1", "Ny 1"], [])).toMatchObject({
        clients: 0,
        timeEntries: 2,
        omittedClients: [{ name: "Ny 1" }],
      });
    });

    it("does not count an archived client as new", async () => {
      const acc = await seedAccount("free");
      await fill(acc, 3);
      await seedClient(acc, { name: "Arkiveret", isArchived: true });
      const api = webCaller(acc).integrations;
      expect(await run(api, ["Arkiveret"])).toMatchObject({
        clients: 0,
        timeEntries: 2,
      });
    });

    it("lets only one of two simultaneous imports use the last places", async () => {
      const acc = await seedAccount("free");
      await fill(acc, 1);
      const api = webCaller(acc).integrations;
      const results = await Promise.allSettled([
        run(api, names(2, "A")),
        run(api, names(2, "B")),
        run(api, names(2, "C")),
      ]);
      const failed = results.filter((r) => r.status === "rejected");
      expect(failed).toHaveLength(2);
      for (const r of failed) expectLimitError(r.reason);
      expect(await count(acc, clients)).toBe(3);
      expect(await count(acc, timeEntries)).toBe(4);
    });

    it("has no limit on a paid plan, in the trial or self-hosted", async () => {
      const paid = await seedAccount("solo");
      const trial = await seedAccount("solo");
      await db
        .update(subscriptions)
        .set({ status: "trialing", isTrial: true })
        .where(eq(subscriptions.userId, trial.userId));
      for (const acc of [paid, trial]) {
        const api = webCaller(acc).integrations;
        expect(await run(api, names(12))).toMatchObject({
          clients: 12,
          timeEntries: 24,
        });
        expect(
          await api.previewImportClients(previewInput(names(20)) as never),
        ).toMatchObject({ capacity: { limit: null, remaining: null } });
      }
      vi.stubEnv("ALUNTA_API_KEY", "");
      const selfhost = await seedAccount("free");
      expect(
        await run(webCaller(selfhost).integrations, names(6)),
      ).toMatchObject({ clients: 6 });
    });

    it("previews new clients and room without creating anything", async () => {
      const acc = await seedAccount("free");
      await fill(acc, 1);
      const preview = await webCaller(acc).integrations.previewImportClients(
        previewInput(["Gammel 1", ...names(3)]) as never,
      );
      expect(preview).toMatchObject({
        existingClients: 1,
        capacity: { limit: 3, active: 1, remaining: 2 },
      });
      expect(preview.newClients.map((c) => [c.key, c.timeEntries])).toEqual([
        ["Ny 1", 2],
        ["Ny 2", 2],
        ["Ny 3", 2],
      ]);
      await expectNothingCreated(acc, 1);
    });
  });

  const trello = JSON.stringify({
    lists: [{ id: "l", name: "Web", closed: false }],
    cards: [
      {
        id: "c",
        name: "Kort",
        desc: "",
        due: null,
        closed: false,
        idList: "l",
        labels: [],
      },
    ],
    checklists: [],
  });
  const todoist = `TYPE,CONTENT,DESCRIPTION,PRIORITY,INDENT,DATE,DURATION,DURATION_UNIT,CHECKED
task,Design,,1,1,,,,0`;

  it.each([
    [
      "trello",
      (api: Api, clientId?: string) =>
        api.importTrello({ jsonContent: trello, clientId }),
      { source: "trello", content: trello },
    ],
    [
      "todoist",
      (api: Api, clientId?: string) =>
        api.importTodoist({ csvContent: todoist, clientId }),
      { source: "todoist", content: todoist },
    ],
  ] as const)(
    "%s: the collecting client counts as new once",
    async (_name, run, input) => {
      const full = await seedAccount("free");
      await fill(full, 3);
      const fullApi = webCaller(full).integrations;
      expectLimitError(await caught(run(fullApi)));
      await expectNothingCreated(full, 3);
      expect(await fullApi.previewImportTasks(input)).toMatchObject({
        existingClients: 0,
        newClients: [{ projects: 1, tasks: 1 }],
        capacity: { limit: 3, remaining: 0 },
      });
      // An existing client can always get the tasks
      const [own] = await db
        .select()
        .from(clients)
        .where(eq(clients.organizationId, full.orgId));
      expect(await run(fullApi, own.id)).toMatchObject({ tasks: 1 });

      const acc = await seedAccount("free");
      await fill(acc, 2);
      const api = webCaller(acc).integrations;
      expect(await run(api)).toMatchObject({ tasks: 1 });
      expect(await run(api)).toMatchObject({ tasks: 1 });
      expect(await count(acc, clients)).toBe(3);
    },
  );

  describe("CSV wizard", () => {
    const entries = (list: string[]) => list.map((name) => ({ name }));

    it("refuses over the limit, and imports the chosen rows", async () => {
      const acc = await seedAccount("free");
      await fill(acc, 1);
      const api = webCaller(acc).dataExport;
      const rows = entries(["gammel 1", ...names(4), "Ny 1"]);
      expectLimitError(await caught(api.bulkImportClients({ entries: rows })));
      await expectNothingCreated(acc, 1);

      const preview = await api.previewBulkClients({ entries: rows });
      expect(preview).toMatchObject({
        existingClients: 1,
        capacity: { limit: 3, active: 1, remaining: 2 },
      });
      expect(preview.newClients.map((c) => c.name)).toEqual(names(4));

      const chosen = preview.newClients.slice(2).map((c) => c.key);
      expect(
        await api.bulkImportClients({ entries: rows, newClients: chosen }),
      ).toMatchObject({
        imported: 2,
        skipped: 2,
        errors: [],
        omittedClients: [{ name: "Ny 1" }, { name: "Ny 2" }],
      });
      expect(await count(acc, clients)).toBe(3);
    });

    it("counts every row when duplicates are kept", async () => {
      const acc = await seedAccount("free");
      const api = webCaller(acc).dataExport;
      expectLimitError(
        await caught(
          api.bulkImportClients({
            entries: entries(["Ens", "Ens", "Ens", "Ens"]),
            skipDuplicates: false,
          }),
        ),
      );
      await expectNothingCreated(acc);
    });

    it("keeps importing the good rows on a paid plan when one fails", async () => {
      const acc = await seedAccount("solo");
      const result = await webCaller(acc).dataExport.bulkImportClients({
        entries: [
          { name: "God 1" },
          { name: "Dårlig", defaultHourlyRate: "ikke et tal" },
          ...entries(names(5)),
        ],
      });
      expect(result).toMatchObject({ imported: 6, skipped: 0 });
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toMatch(/^Dårlig: /);
      expect(await count(acc, clients)).toBe(6);
    });
  });

  describe.each(["free", "solo"] as const)(
    "a client whose first row is invalid, on %s",
    (plan) => {
      it("CSV: tries the next row", async () => {
        const acc = await seedAccount(plan);
        await fill(acc, 2);
        const result = await webCaller(acc).dataExport.bulkImportClients({
          entries: [
            { name: "Birk", defaultHourlyRate: "ikke et tal" },
            { name: "BIRK", phone: "1" },
            { name: "birk", phone: "2" },
          ],
        });
        // One client, so the last place on the free plan is enough
        expect(result).toMatchObject({ imported: 1, skipped: 1 });
        expect(result.errors).toHaveLength(1);
        const saved = await db.query.clients.findMany({
          where: and(
            eq(clients.organizationId, acc.orgId),
            sql`lower(${clients.name}) = 'birk'`,
          ),
        });
        expect(saved).toMatchObject([{ name: "BIRK", phone: "1" }]);
      });

      it("Effihub: tries the next row, and its time comes along", async () => {
        const acc = await seedAccount(plan);
        await fill(acc, 2);
        const result = await webCaller(acc).integrations.importEffihub({
          ...effihubFiles(["Birk"]),
          customersCSV: [
            "Kunde ID;Kunde;Kundetype;CVR nummer",
            `1;Birk;Firma;${"9".repeat(30)}`,
            "2;Birk;Firma;12345678",
          ].join("\n"),
          usersCSV: "Kunde ID;E-mail\n2;birk@example.test",
        });
        expect(result).toMatchObject({
          clients: 1,
          clientsEnriched: 1,
          prepaidPackages: 1,
          timeEntries: 2,
        });
        const [saved] = await db
          .select()
          .from(clients)
          .where(
            and(
              eq(clients.organizationId, acc.orgId),
              eq(clients.name, "Birk"),
            ),
          );
        expect(saved).toMatchObject({
          cvrNumber: "12345678",
          email: "birk@example.test",
        });
      });
    },
  );

  it("leaves out every row of a client that was not chosen", async () => {
    const acc = await seedAccount("free");
    await fill(acc, 3);
    const result = await webCaller(acc).dataExport.bulkImportClients({
      entries: [
        { name: "Birk", defaultHourlyRate: "ikke et tal" },
        { name: "Birk" },
      ],
      newClients: [],
    });
    expect(result).toMatchObject({ imported: 0, errors: [] });
    expect(result.omittedClients).toHaveLength(1);
    expect(await count(acc, clients)).toBe(3);
  });

  describe("accounting contacts", () => {
    const connect = (acc: Account) =>
      db
        .update(users)
        .set({
          billyApiKey: encrypt("k"),
          dineroApiKey: encrypt("k"),
          dineroOrganizationId: "1",
          economicAppSecretToken: encrypt("k"),
          economicAgreementGrantToken: encrypt("k"),
        })
        .where(eq(users.id, acc.userId));
    beforeEach(() => {
      contacts.billy = names(5).map((name, i) => ({
        id: `b${i}`,
        name,
        registrationNo: `1000000${i}`,
      }));
      contacts.dinero = names(5).map((name, i) => ({
        contactGuid: `d${i}`,
        name,
        vatNumber: `1000000${i}`,
      }));
      contacts.economic = names(5).map((name, i) => ({
        customerNumber: i + 1,
        name,
        corporateIdentificationNumber: `1000000${i}`,
      }));
    });

    const systems = [
      [
        "Billy",
        (api: Api) => api.importBillyContacts(),
        (api: Api, n: number[]) =>
          api.syncBillyToTimeTrack({ contactIds: n.map((i) => `b${i}`) }),
      ],
      [
        "Dinero",
        (api: Api) => api.importDineroContacts(),
        (api: Api, n: number[]) =>
          api.syncDineroToTimeTrack({ contactIds: n.map((i) => `d${i}`) }),
      ],
      [
        "e-conomic",
        (api: Api) => api.importEconomicCustomers(),
        (api: Api, n: number[]) =>
          api.syncEconomicToTimeTrack({ customerNumbers: n.map((i) => i + 1) }),
      ],
    ] as const;

    it.each(systems)(
      "%s: shows room and creates nothing over the limit",
      async (_name, list, sync) => {
        const acc = await seedAccount("free");
        await connect(acc);
        await fill(acc, 1);
        const api = webCaller(acc).integrations;
        expect(await list(api)).toMatchObject({
          capacity: { limit: 3, active: 1, remaining: 2 },
        });
        expectLimitError(await caught(sync(api, [0, 1, 2])));
        await expectNothingCreated(acc, 1);

        expect(await sync(api, [0, 1])).toMatchObject({ imported: 2 });
        // Contacts that are already clients are not new
        expect(await sync(api, [0, 1])).toMatchObject({ imported: 0 });
        expect(await count(acc, clients)).toBe(3);
      },
    );

    it.each(systems)(
      "%s: two simultaneous imports stay within the limit",
      async (_name, _list, sync) => {
        const acc = await seedAccount("free");
        await connect(acc);
        const api = webCaller(acc).integrations;
        const results = await Promise.allSettled([
          sync(api, [0, 1]),
          sync(api, [2, 3]),
        ]);
        expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
        expect(await count(acc, clients)).toBe(2);
      },
    );

    it.each(systems)(
      "%s: a paid plan has no limit",
      async (_name, list, sync) => {
        const acc = await seedAccount("solo");
        await connect(acc);
        const api = webCaller(acc).integrations;
        expect(await list(api)).toMatchObject({ capacity: { limit: null } });
        expect(await sync(api, [0, 1, 2, 3, 4])).toMatchObject({ imported: 5 });
      },
    );

    it("e-conomic: a client with only a VAT number is shown as imported", async () => {
      contacts.economic = names(2).map((name, i) => ({
        customerNumber: i + 1,
        name,
        vatNumber: `1000000${i}`,
      }));
      const acc = await seedAccount("free");
      await connect(acc);
      // Matched by the number alone: the client has no e-conomic number
      await db.insert(clients).values({
        userId: acc.userId,
        organizationId: acc.orgId,
        name: "Andet navn",
        cvrNumber: "10 00 00 00",
      });
      const api = webCaller(acc).integrations;
      expect(await api.importEconomicCustomers()).toMatchObject({
        importedCount: 1,
        customers: [{ alreadyImported: true }, { alreadyImported: false }],
      });
      expect(
        await api.syncEconomicToTimeTrack({ customerNumbers: [1, 2] }),
      ).toMatchObject({ imported: 1 });
    });
  });

  describe("TimeLog", () => {
    const seedOrg = async (plan: "free" | "solo") => {
      const acc = await seedAccount(plan);
      await db
        .insert(employeeProfiles)
        .values({ userId: acc.userId, organizationId: acc.orgId });
      await db.insert(organizationModules).values(
        ["enterprise", "clients", "projects", "tasks"].map((moduleKey) => ({
          organizationId: acc.orgId,
          moduleKey,
          isAvailable: true,
          isEnabled: true,
        })),
      );
      const api = enterpriseTimelogImportRouter.createCaller({
        session: {
          user: { id: acc.userId },
          session: { id: `sess-${acc.userId}`, userId: acc.userId },
          activeOrganizationId: acc.orgId,
        },
        db,
        headers: new Headers(),
      } as never);
      const rows = (list: string[]) =>
        rowsFor(list).map(([clientName, projectName]) => ({
          email: `${acc.userId}@device.test`,
          date: "2026-11-20",
          hours: 1,
          clientName,
          projectName,
          description: null,
        }));
      return { acc, api, rows };
    };

    it("tests, refuses and imports the chosen clients", async () => {
      const { acc, api, rows } = await seedOrg("free");
      await fill(acc, 1);
      const file = rows(["GAMMEL 1", ...names(3)]);
      expect(await api.importTimeEntries({ rows: file })).toMatchObject({
        capacity: { limit: 3, active: 1, remaining: 2 },
        newClients: names(3).map((name) => ({
          name,
          projectNames: ["Web", "App"],
          timeEntries: 2,
        })),
      });
      expectLimitError(
        await caught(api.importTimeEntries({ rows: file, dryRun: false })),
      );
      await expectNothingCreated(acc, 1);
      // The web page sends portions with the whole choice: the first one is
      // refused when the choice as a whole does not fit.
      expectLimitError(
        await caught(
          api.importTimeEntries({
            rows: rows(["Ny 1"]),
            dryRun: false,
            newClients: names(3),
          }),
        ),
      );
      await expectNothingCreated(acc, 1);

      expect(
        await api.importTimeEntries({
          rows: file,
          dryRun: false,
          newClients: ["Ny 1", "ny 3"],
        }),
      ).toMatchObject({
        toImport: 6,
        omittedClients: [{ name: "Ny 2", timeEntries: 2 }],
      });
      expect(await count(acc, clients)).toBe(3);
      expect(await count(acc, timeEntries)).toBe(6);
    });

    it("waits for another importer that is using the last places", async () => {
      const { acc, api, rows } = await seedOrg("free");
      let settled = false;
      const timelog = await db.transaction(async (tx) => {
        // Another importer holds the lock and has not committed its clients
        await lockClientCapacity(tx, {
          planTier: "free",
          orgId: acc.orgId,
          userId: acc.userId,
        });
        await tx.insert(clients).values(
          names(2, "Toggl").map((name) => ({
            userId: acc.userId,
            organizationId: acc.orgId,
            name,
          })),
        );
        const running = caught(
          api.importTimeEntries({ rows: rows(names(2)), dryRun: false }),
        ).finally(() => {
          settled = true;
        });
        // Commit once TimeLog is waiting for the lock (or did not wait at all)
        await vi.waitUntil(
          async () => {
            if (settled) return true;
            const waiting = await db.execute(
              sql`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
                AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
            );
            return waiting.length > 0;
          },
          { timeout: 30_000, interval: 20 },
        );
        return { running };
      });
      expectLimitError(await timelog.running);
      expect(await count(acc, clients)).toBe(2);
      expect(await count(acc, timeEntries)).toBe(0);
    });

    it("saves a few seconds as 0.01 hours", async () => {
      const { acc, api, rows } = await seedOrg("solo");
      const seconds = rows(["Ny 1"]).map((row) => ({ ...row, hours: 0.0028 }));
      await api.importTimeEntries({ rows: seconds, dryRun: false });
      const saved = await db.query.timeEntries.findMany({
        where: eq(timeEntries.organizationId, acc.orgId),
      });
      expect(saved.map((entry) => entry.hours)).toEqual(["0.01", "0.01"]);
    });

    it("has no limit on a paid plan", async () => {
      const { acc, api, rows } = await seedOrg("solo");
      expect(
        await api.importTimeEntries({ rows: rows(names(6)), dryRun: false }),
      ).toMatchObject({ toImport: 12, omittedClients: [] });
      expect(await count(acc, clients)).toBe(6);
    });
  });

  it("imports Effihub time for a client the customer file leaves out", async () => {
    const acc = await seedAccount("free");
    for (const name of names(3, "Gammel")) await seedClient(acc, { name });
    const api = webCaller(acc).integrations;
    const files = {
      ...effihubFiles(["Ny 1"]),
      tasksCSV: effihubFiles(["Ny 1", "Gammel 1", "Ukendt"]).tasksCSV,
      prepaidPlansCSV: null,
    };
    const preview = await api.previewImportClients({
      source: "effihub",
      ...files,
    });
    expect(preview.newClients.map((c) => c.name)).toEqual(["Ny 1"]);
    expect(preview).toMatchObject({
      existingClients: 1,
      capacity: { remaining: 0 },
    });
    await api.importEffihub({ ...files, newClients: [] });
    expect(await count(acc, clients)).toBe(3);
    const saved = await db.query.timeEntries.findMany({
      where: eq(timeEntries.organizationId, acc.orgId),
      with: { client: true },
    });
    expect(saved.filter((e) => e.client?.name === "Gammel 1")).toHaveLength(2);
  });

  it("holds the limit across different importers at the same time", async () => {
    const acc = await seedAccount("free");
    const api = webCaller(acc);
    const results = await Promise.allSettled([
      api.integrations.importToggl({ csvContent: togglCsv(names(2, "T")) }),
      api.integrations.importEffihub(effihubFiles(names(2, "E"))),
      api.dataExport.bulkImportClients({
        entries: names(2, "C").map((name) => ({ name })),
      }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await count(acc, clients)).toBe(2);
  });
});
