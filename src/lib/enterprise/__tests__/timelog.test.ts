import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  parseTimeEntryImport,
  timeLogLabel,
  uniqueTimeLogProjects,
} from "../import";

import { indexTimeLogEntry, timeLogHierarchy, unseen } from "../timelog";

const fixture = (locale: string) =>
  parseTimeEntryImport(
    readFileSync(
      new URL(`./fixtures/timelog-${locale}.csv`, import.meta.url),
      "utf8",
    ),
  );
it("maps Danish and English TimeLog hierarchies", () => {
  expect(fixture("da").rows[0]).toMatchObject({
    email: "a@example.test",
    date: "2026-01-06",
    hours: 1.25,
    clientName: "Ø Test",
    projectName: "Web",
    taskName: "Design",
    activityName: "Møde",
    description: "Plan; del 1",
  });
  expect(fixture("en").rows[0]).toMatchObject({
    date: "2026-01-06",
    hours: 1.25,
    clientName: "North",
    projectName: "Web",
    taskName: "Review",
    description: "One, two",
  });
});

it("reuses customers, projects and tasks on replay, including case variants", () => {
  const { rows } = fixture("da");
  const existing = new Set<string>();
  const keys = new Set<string>();
  const first = timeLogHierarchy([], [], []);
  const run = (plan: ReturnType<typeof timeLogHierarchy>) =>
    rows.filter((r) =>
      unseen(existing, keys, {
        ...r,
        ...plan.resolve(r),
        userId: "u",
        activity: "møde",
      }),
    );
  expect(run(first)).toHaveLength(2);
  expect(first.newProjects).toHaveLength(2);
  expect(first.newTasks).toHaveLength(2);
  for (const key of keys) existing.add(key);
  keys.clear();
  const replay = timeLogHierarchy(
    first.newClients,
    first.newProjects,
    first.newTasks,
  );
  rows[0].clientName = "ø test";
  expect(run(replay)).toHaveLength(0);
  expect(replay.newTasks).toHaveLength(0);
  rows[1].description = "Different work";
  expect(run(replay)).toHaveLength(1);
});

it.each([
  ["Employee,Employee Email", "Test,a@example.test"],
  ["Medarbejder,Medarbejder email", "Test,a@example.test"],
  ["Employee Email,Employee", "a@example.test,Test"],
])("prefers an explicit address in %s", (headers, cells) => {
  expect(
    parseTimeEntryImport(`${headers},Date,Hours\n${cells},2026-01-06,2`).rows[0]
      ?.email,
  ).toBe("a@example.test");
});

it("recognizes the previous default description when replaying a blank row", () => {
  const row = {
    userId: "u",
    date: "2026-01-06",
    hours: 2,
    clientId: null,
    projectId: null,
    taskId: null,
    activity: "",
  };
  const existing = new Set<string>();
  indexTimeLogEntry(existing, {
    ...row,
    source: "import",
    description: "Importeret fra TimeLog",
  });
  const batch = new Set<string>();
  expect(unseen(existing, batch, { ...row, description: null })).toBe(false);
  expect(unseen(existing, batch, { ...row, description: "TimeLog" })).toBe(
    true,
  );
  expect(unseen(existing, batch, { ...row, description: "Other" })).toBe(true);
});

it("keeps explicit TimeLog descriptions distinct within a CSV", () => {
  const { rows } = parseTimeEntryImport(
    "Employee Email,Date,Hours,Description\na@example.test,2026-01-06,2,TimeLog\na@example.test,2026-01-06,2,Importeret fra TimeLog",
  );
  const batch = new Set<string>();
  const accepted = rows.filter((r) =>
    unseen(new Set(), batch, {
      ...r,
      userId: "u",
      clientId: null,
      projectId: null,
      taskId: null,
      activity: "",
    }),
  );
  expect(accepted.map((r) => r.hours)).toEqual([2, 2]);
});

it("merges projects across batches by customer and project, including literal separators", () => {
  const first = timeLogHierarchy([], [], []);
  first.resolve({ clientName: "North", projectName: "Web" });
  const second = timeLogHierarchy([], [], []);
  second.resolve({ projectName: "North / Web" });
  second.resolve({ clientName: "North", projectName: "web" });
  const paths = uniqueTimeLogProjects([
    ...first.projectPaths,
    ...second.projectPaths,
  ]);
  expect(paths.map(timeLogLabel)).toEqual(["North / web", '"North / Web"']);
});
