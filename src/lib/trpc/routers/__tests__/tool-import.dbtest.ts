/**
 * The importers (Clockify, Toggl, Harvest, Trello, Todoist, Effihub) against a
 * real database: one valid, one malformed and one repeated file each.
 *
 * Runs only with TT_DB_TESTS=1 (see docs/testing/timer-model-tests.md).
 */
import { and, asc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import {
  clients,
  prepaidPackages,
  projects,
  tasks,
  timeEntries,
} from "@/lib/db/schema";
import { type Account, seedAccount, webCaller } from "../ext/__tests__/fixture";

const enabled = process.env.TT_DB_TESTS === "1";

const CLOCKIFY = `Project,Client,Description,Task,Tags,Billable,Start Date,Start Time,End Date,End Time,Duration (h),Duration (decimal),Billable Rate (DKK)
Website,Kunde ApS,Design,Forside,ux,Yes,2026-11-20,09:00:00,2026-11-20,11:30:00,02:30:00,2.50,800.00
Website,Kunde ApS,Møde,,,No,2026-11-21,,,,01:00:00,1.00,
Website,Kunde ApS,Tom,,,Yes,2026-11-21,,,,00:00:00,0,`;
const TOGGL = `Client,Project,Description,Task,Tags,Billable,Start date,Start time,End date,End time,Duration,Amount (DKK)
Kunde ApS,Website,Design,Forside,ux,Yes,2026-11-20,09:00:00,2026-11-20,11:30:00,02:30:00,2000.00
Kunde ApS,Website,Møde,,,No,2026-11-21,,,,01:00:00,`;
const HARVEST = `Date,Client,Project,Task,Notes,Hours,Billable?,Invoiced?,Billable Rate,External Reference URL
2026-11-20,Kunde ApS,Website,Design,Forside,2.5,Yes,No,800,https://example.com/1
2026-11-21,Kunde ApS,Website,Møde,,1,No,Yes,,`;
const TRELLO = JSON.stringify({
  lists: [
    { id: "l1", name: "Website", closed: false },
    { id: "l2", name: "Arkiv", closed: true },
  ],
  cards: [
    {
      id: "c1",
      name: "Design",
      desc: "Forside",
      due: "2026-11-20T12:00:00.000Z",
      closed: false,
      idList: "l1",
      labels: [{ name: "ux", color: "red" }],
    },
    {
      id: "c2",
      name: "Færdig",
      desc: "",
      due: null,
      closed: true,
      idList: "l1",
      labels: [],
    },
    {
      id: "c3",
      name: "Gammel",
      desc: "",
      due: null,
      closed: false,
      idList: "l2",
      labels: [],
    },
  ],
  checklists: [
    {
      id: "k1",
      idCard: "c1",
      name: "Trin",
      checkItems: [
        { name: "Skitse", state: "complete" },
        { name: "Farver", state: "incomplete" },
      ],
    },
  ],
});
const TODOIST = `TYPE,CONTENT,DESCRIPTION,PRIORITY,INDENT,DATE,DURATION,DURATION_UNIT,CHECKED
section,Website,,,,,,,
task,Design,Forside,1,1,2026-11-20,2,hour,0
task,Skitse,,4,2,,,,1
note,Husk farver,,,,,,,
task,Møde,,3,1,,30,minute,0`;

const own = (acc: Account) => ({
  userId: acc.userId,
  organizationId: acc.orgId,
});
const entriesOf = (acc: Account) =>
  db
    .select()
    .from(timeEntries)
    .where(eq(timeEntries.userId, acc.userId))
    .orderBy(asc(timeEntries.date), asc(timeEntries.description));
const tasksOf = (acc: Account) =>
  db
    .select()
    .from(tasks)
    .where(eq(tasks.userId, acc.userId))
    .orderBy(asc(tasks.title));
const clientsOf = (acc: Account) =>
  db.select().from(clients).where(eq(clients.userId, acc.userId));
const projectsOf = (acc: Account) =>
  db.select().from(projects).where(eq(projects.userId, acc.userId));

describe.skipIf(!enabled)("importers", () => {
  let acc: Account;
  let api: ReturnType<typeof webCaller>["integrations"];
  beforeEach(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    acc = await seedAccount();
    api = webCaller(acc).integrations;
    return () => vi.restoreAllMocks();
  });

  describe.each([
    ["Clockify", CLOCKIFY, "importClockify"],
    ["Toggl", TOGGL, "importToggl"],
    ["Harvest", HARVEST, "importHarvest"],
  ] as const)("%s", (name, csvContent, procedure) => {
    const run = (input: Record<string, unknown> = {}) =>
      api[procedure]({ csvContent, ...input } as never);

    it("stores time entries on the client and project", async () => {
      expect(await run()).toMatchObject({
        timeEntries: 2,
        timeEntriesSkipped: 0,
        totalHoursImported: 3.5,
      });
      const [client] = await clientsOf(acc);
      const [project] = await projectsOf(acc);
      expect(client).toMatchObject({ ...own(acc), name: "Kunde ApS" });
      expect(project).toMatchObject({
        ...own(acc),
        name: "Website",
        clientId: client.id,
      });

      const [design, meeting] = await entriesOf(acc);
      expect(design).toMatchObject({
        ...own(acc),
        clientId: client.id,
        projectId: project.id,
        description: "Design",
        hours: "2.50",
        billableRate: "800.00",
        isBillable: true,
        source: "import",
      });
      expect(design.date.toISOString().slice(0, 10)).toBe("2026-11-20");
      expect(design.notes).toContain("Forside");
      expect(meeting).toMatchObject({
        description: "Møde",
        hours: "1.00",
        billableRate: null,
        isBillable: false,
        // Only Harvest exports say what is already invoiced
        isBilled: name === "Harvest",
      });
      if (name !== "Harvest") {
        // 09:00 in Copenhagen
        expect(design.startTime?.toISOString()).toBe(
          "2026-11-20T08:00:00.000Z",
        );
      }
    });

    it("refuses a file without valid rows", async () => {
      await expect(
        run({ csvContent: "Client,Project\nKunde ApS,Website" }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(await clientsOf(acc)).toEqual([]);
    });

    it("reuses the client and project when the file is imported again", async () => {
      await run();
      await run();
      expect(await clientsOf(acc)).toHaveLength(1);
      expect(await projectsOf(acc)).toHaveLength(1);
    });
  });

  it.each(["importClockify", "importToggl"] as const)(
    "%s can mark everything as billed and refuses ambiguous dates",
    async (procedure) => {
      const csv = procedure === "importClockify" ? CLOCKIFY : TOGGL;
      expect(
        await api[procedure]({ csvContent: csv, markAllAsBilled: true }),
      ).toMatchObject({ timeEntriesBilled: 2 });
      expect((await entriesOf(acc)).every((e) => e.isBilled)).toBe(true);

      const ambiguous = csv
        .replaceAll("2026-11-20", "05/06/2026")
        .replaceAll("2026-11-21", "06/06/2026");
      await expect(
        api[procedure]({ csvContent: ambiguous }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(
        await api[procedure]({
          csvContent: ambiguous,
          dateFormat: "DD/MM/YYYY",
        }),
      ).toMatchObject({ timeEntries: 2 });
    },
  );

  it.each([
    ["unbilled", "Design"],
    ["billed", "Møde"],
  ] as const)("Harvest imports only %s time", async (billingFilter, kept) => {
    expect(
      await api.importHarvest({ csvContent: HARVEST, billingFilter }),
    ).toMatchObject({ timeEntries: 1, timeEntriesFilteredOut: 1 });
    expect((await entriesOf(acc)).map((e) => e.description)).toEqual([kept]);
  });

  describe("Trello", () => {
    it("turns lists, cards and checklists into projects, tasks and subtasks", async () => {
      expect(await api.importTrello({ jsonContent: TRELLO })).toMatchObject({
        tasks: 2,
        subtasks: 2,
        tasksSkipped: 0,
      });
      expect((await projectsOf(acc)).map((p) => p.name)).toEqual(["Website"]);
      const rows = await tasksOf(acc);
      const design = rows.find((t) => t.title === "Design");
      expect(design).toMatchObject({
        ...own(acc),
        status: "backlog",
        parentTaskId: null,
        description: "Forside\n\n[Labels: ux]",
      });
      expect(
        rows.map((t) => [t.title, t.status, t.parentTaskId === design?.id]),
      ).toEqual(
        expect.arrayContaining([
          ["Færdig", "done", false],
          ["Skitse", "done", true],
          ["Farver", "backlog", true],
        ]),
      );
    });

    it("creates nothing from a file that is not JSON", async () => {
      await expect(
        api.importTrello({ jsonContent: "ikke json" }),
      ).rejects.toThrow();
      expect(await clientsOf(acc)).toEqual([]);
    });

    it("reuses the project when the file is imported again", async () => {
      await api.importTrello({ jsonContent: TRELLO });
      await api.importTrello({ jsonContent: TRELLO });
      expect(await clientsOf(acc)).toHaveLength(1);
      expect(await projectsOf(acc)).toHaveLength(1);
    });
  });

  describe("Todoist", () => {
    it("keeps the hierarchy, priority, estimate and notes", async () => {
      expect(await api.importTodoist({ csvContent: TODOIST })).toMatchObject({
        tasks: 2,
        subtasks: 1,
        tasksSkipped: 0,
      });
      const rows = await tasksOf(acc);
      const design = rows.find((t) => t.title === "Design");
      expect(design).toMatchObject({
        priority: "urgent",
        estimatedMinutes: 120,
        status: "backlog",
      });
      expect(rows.find((t) => t.title === "Skitse")).toMatchObject({
        parentTaskId: design?.id,
        description: "Husk farver",
        status: "done",
      });
      expect((await projectsOf(acc)).map((p) => p.name)).toEqual(["Website"]);
    });

    it("creates no tasks from a file without task rows", async () => {
      expect(
        await api.importTodoist({ csvContent: "noget,andet\n1,2" }),
      ).toMatchObject({ tasks: 0, subtasks: 0 });
      expect(await tasksOf(acc)).toEqual([]);
    });

    it("reuses the project when the file is imported again", async () => {
      await api.importTodoist({ csvContent: TODOIST });
      await api.importTodoist({ csvContent: TODOIST });
      expect(await projectsOf(acc)).toHaveLength(1);
    });
  });

  it.each(["importTrello", "importTodoist"] as const)(
    "%s puts tasks on a chosen client, but not on another organisation's",
    async (procedure) => {
      const other = await seedAccount();
      const [mine, theirs] = await db
        .insert(clients)
        .values([
          { ...own(acc), name: "Min" },
          { ...own(other), name: "Deres" },
        ] as never)
        .returning();
      const run = (clientId: string) =>
        procedure === "importTrello"
          ? api.importTrello({ jsonContent: TRELLO, clientId })
          : api.importTodoist({ csvContent: TODOIST, clientId });
      await expect(run(theirs.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await tasksOf(acc)).toEqual([]);
      await run(mine.id);
      const rows = await tasksOf(acc);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((t) => t.clientId === mine.id)).toBe(true);
    },
  );

  describe("Effihub", () => {
    const CUSTOMERS = `Kunde ID;Kunde;Kundetype;Adresse;Postnummer;By;E-mail;Telefon;Noter;Mærkater;CVR nummer
1;Kunde ApS;Firma;Gade 1;8000;Aarhus;;;Vigtig;vip;12345678
2;Bo Privat;Privatperson;;;;bo@example.com;;;;`;
    const USERS = `Kunde ID;Navn;E-mail;Telefon
1;Kontakt;kontakt@example.com;11111111
1;Nummer to;to@example.com;22222222`;
    const LABELS = "Kunde ID;Mærkat\n1;hosting";
    const PLANS = `Klippekort ID;Kunde;Klip;Klip værdi;Klip enhed;Klip brugt;Klip status;Salgspris;Udløbsdato;Klippekort navn;Kommentarer
K1;Kunde ApS;10;30;minutter;4;Aktiv;4.000,00;---;Kort 5 t;Note
K2;Ukendt;10;1;timer;0;Aktiv;100,00;---;Uden kunde;`;
    const TASK_HEADER =
      "Kunde;Forbrug;Forbrugsenhed;Opgavebeskrivelse;Dato;Klippekort ID;Opgave type;Faktureringsstatus;Opgave detaljer";
    const TASKS = `${TASK_HEADER}
Kunde ApS;02:30;timer;A design;20.11.2026;---;Stopur;Fakturerbart;<p>Forside</p>
Kunde ApS;01:00;timer;B betalt;21.11.2026;---;Timeseddel;Betalt;
Kunde ApS;01:00;timer;C gratis;22.11.2026;---;Timeseddel;Gratis;
Kunde ApS;2;klip;D klip;23.11.2026;K1;Klippekort;;
Ukendt;01:00;timer;E ukendt;23.11.2026;---;Timeseddel;;
Kunde ApS;00:00;timer;F nul;23.11.2026;---;Timeseddel;;
Kunde ApS;01:00;timer;G dato;ikke en dato;---;Timeseddel;;`;
    const run = (input: Record<string, unknown> = {}) =>
      api.importEffihub({
        customersCSV: CUSTOMERS,
        usersCSV: USERS,
        tasksCSV: TASKS,
        prepaidPlansCSV: PLANS,
        planTemplatesCSV: null,
        labelsCSV: LABELS,
        ...input,
      } as never);
    /** A client that was there before the import. */
    const seedClient = async () => {
      await db
        .insert(clients)
        .values({ ...own(acc), name: "Kunde ApS" } as never);
    };

    it("imports customers with contact details, labels and notes", async () => {
      expect(await run({ tasksCSV: TASK_HEADER })).toMatchObject({
        clients: 2,
        clientsEnriched: 1,
        timeEntries: 0,
      });
      const rows = await clientsOf(acc);
      expect(rows.find((c) => c.name === "Kunde ApS")).toMatchObject({
        company: "Kunde ApS",
        email: "kontakt@example.com",
        phone: "11111111",
        address: "Gade 1, 8000, Aarhus",
        cvrNumber: "12345678",
        notes: "Vigtig\n[Mærkater: vip, hosting]",
      });
      expect(rows.find((c) => c.name === "Bo Privat")).toMatchObject({
        company: null,
        email: "bo@example.com",
      });
    });

    it("imports prepaid cards and time with the right billing state", async () => {
      await seedClient();
      expect(await run()).toMatchObject({
        prepaidPackages: 1,
        timeEntries: 4,
        timeEntriesBilled: 1,
        timeEntriesSkipped: 3,
        totalHoursImported: 5.5,
      });
      const [card] = await db
        .select()
        .from(prepaidPackages)
        .where(
          and(
            eq(prepaidPackages.userId, acc.userId),
            eq(prepaidPackages.organizationId, acc.orgId),
          ),
        );
      expect(card).toMatchObject({
        totalHours: "5.00",
        usedHours: "2.00",
        remainingHours: "3.00",
        hourlyRate: "800.00",
        isActive: true,
        description: "Note",
      });
      const rows = await entriesOf(acc);
      expect(
        rows.map((e) => [
          e.description,
          e.hours,
          e.isBillable,
          e.isBilled,
          e.isPrepaid,
          e.source,
        ]),
      ).toEqual([
        ["A design", "2.50", true, false, false, "timer"],
        ["B betalt", "1.00", true, true, false, "manual"],
        ["C gratis", "1.00", false, false, false, "manual"],
        ["D klip", "1.00", true, false, true, "manual"],
      ]);
      expect(rows[0].notes).toBe("Forside");
      // The client has no hourly rate: it is missing, not agreed to be 0
      expect(rows[0].billableRate).toBeNull();
    });

    it.each([
      ["unbilled", 3],
      ["billed", 1],
    ] as const)("imports only %s time", async (billingFilter, expected) => {
      await seedClient();
      expect(await run({ billingFilter })).toMatchObject({
        timeEntries: expected,
        timeEntriesFilteredOut: 4 - expected,
      });
    });

    it("puts new clients in the organisation, with their cards and time", async () => {
      expect(await run()).toMatchObject({
        clients: 2,
        prepaidPackages: 1,
        timeEntries: 4,
        timeEntriesSkipped: 3,
      });
      const mine = await db
        .select()
        .from(clients)
        .where(eq(clients.userId, acc.userId));
      expect(mine.map((c) => c.organizationId)).toEqual([acc.orgId, acc.orgId]);
    });

    it.each([
      ["with a comma", "7,5", "1.234,5"],
      ["with a dot", "7.5", "1234.5"],
    ])("reads decimals %s", async (_name, value, large) => {
      await run({
        prepaidPlansCSV: `${PLANS.split("\n")[0]}
K1;Kunde ApS;${large};${value};timer;${value};Aktiv;${large};---;Stort;
K2;Kunde ApS;${value};1;timer;0;Aktiv;${value};---;Lille;`,
        tasksCSV: `${TASK_HEADER}
Kunde ApS;${value};klip;A klip;20.11.2026;K1;Klippekort;;
Kunde ApS;${value};klip;B uden kort;20.11.2026;---;Klippekort;;
Kunde ApS;${value};timer;C timer;20.11.2026;---;Timeseddel;;`,
      });
      const cards = await db
        .select()
        .from(prepaidPackages)
        .where(eq(prepaidPackages.userId, acc.userId))
        .orderBy(asc(prepaidPackages.name));
      expect(
        cards.map((c) => [c.name, c.totalHours, c.usedHours, c.totalValue]),
      ).toEqual([
        ["Lille", "7.50", "0.00", "7.50"],
        ["Stort", "9258.75", "56.25", "1234.50"],
      ]);
      expect((await entriesOf(acc)).map((e) => e.hours)).toEqual([
        "56.25",
        "7.50",
        "7.50",
      ]);
    });

    it("creates nothing from a file with other columns", async () => {
      expect(
        await run({
          customersCSV: "a;b\n1;2",
          tasksCSV: "a;b\n1;2",
          prepaidPlansCSV: "a;b\n1;2",
        }),
      ).toMatchObject({ clients: 0, prepaidPackages: 0, timeEntries: 0 });
      expect(await clientsOf(acc)).toEqual([]);
    });

    it("reuses a client that is already in the organisation", async () => {
      await seedClient();
      await run();
      await run();
      expect(
        (await clientsOf(acc)).filter((c) => c.name === "Kunde ApS"),
      ).toHaveLength(1);
    });
  });
});
