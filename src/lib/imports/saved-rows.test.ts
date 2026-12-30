import { describe, expect, it } from "vitest";
import { packageKey, savedRows, taskKey } from "./saved-rows";

const pack = {
  name: "Klip",
  clientId: "c1",
  totalHours: "10",
  hourlyRate: "1000",
  purchaseDate: new Date("2026-11-05"),
  expiryDate: null,
};
const task = {
  title: "Møde",
  description: null,
  projectId: null,
  clientId: null,
  deadline: new Date("2026-11-05"),
};

describe("savedRows", () => {
  it("lets each saved row answer for one row in the file", () => {
    const saved = savedRows(["a", "a", "b"]);
    expect(["a", "a", "a", "b", "c"].map(saved.take)).toEqual([
      true,
      true,
      false,
      true,
      false,
    ]);
  });
});

describe("packageKey", () => {
  it("is the same for a row and what the database made of it", () => {
    expect(packageKey({ ...pack, hourlyRate: "1.005" })).toBe(
      packageKey({ ...pack, totalHours: "10.00", hourlyRate: "1.01" }),
    );
    // Danish midnight, as earlier imports saved it
    expect(
      packageKey({ ...pack, purchaseDate: new Date("2026-11-04T23:00:00Z") }),
    ).toBe(packageKey(pack));
  });

  it.each([
    { name: "Andet" },
    { clientId: "c2" },
    { totalHours: "20" },
    { hourlyRate: "900" },
    { purchaseDate: new Date("2026-11-06") },
    { expiryDate: new Date("2027-11-05") },
  ])(
    "tells packages apart by %j",
    (other: Partial<Parameters<typeof packageKey>[0]>) => {
      expect(packageKey({ ...pack, ...other })).not.toBe(packageKey(pack));
    },
  );
});

describe("taskKey", () => {
  it("counts a task without a client as one for its project's client", () => {
    const inProject = { ...task, projectId: "p1", project: { clientId: "c1" } };
    expect(taskKey(inProject)).toBe(taskKey({ ...inProject, clientId: "c1" }));
    expect(taskKey(inProject)).not.toBe(
      taskKey({ ...inProject, clientId: "c2" }),
    );
  });

  it("does not tell empty text from none, or spaces around it", () => {
    expect(taskKey({ ...task, title: " Møde ", description: " " })).toBe(
      taskKey(task),
    );
    expect(taskKey({ ...task, description: "Noter\n" })).toBe(
      taskKey({ ...task, description: "Noter" }),
    );
  });

  it.each([
    { title: "Andet" },
    { description: "Noter" },
    { projectId: "p1" },
    { clientId: "c1" },
    { deadline: null },
  ])(
    "tells tasks apart by %j",
    (other: Partial<Parameters<typeof taskKey>[0]>) => {
      expect(taskKey({ ...task, ...other })).not.toBe(taskKey(task));
    },
  );
});
