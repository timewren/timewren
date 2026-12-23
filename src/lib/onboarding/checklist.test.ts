import { describe, expect, it } from "vitest";
import {
  type ChecklistFacts,
  checklistComplete,
  checklistSteps,
  doneChecklistSteps,
} from "./checklist";

const none: ChecklistFacts = {
  hasTimeEntry: false,
  hasClientWithRate: false,
  clientWithoutRateId: null,
  hasKlippekort: false,
  hasInvoice: false,
  hasDevice: false,
  hasTeammates: false,
};
const all = {
  showClients: true,
  showInvoicing: true,
  showKlippekort: true,
  canManageTeam: true,
};

describe("checklistSteps", () => {
  it("viser fem trin for en ejer med alle moduler", () => {
    const steps = checklistSteps(none, all);
    expect(steps.map((s) => s.key)).toEqual([
      "time",
      "clientRate",
      "billing",
      "device",
      "invite",
    ]);
    expect(steps.filter((s) => s.optional).map((s) => s.key)).toEqual([
      "invite",
    ]);
  });

  it("udelader trin, som moduler eller rolle ikke giver adgang til", () => {
    const steps = checklistSteps(none, {
      showClients: false,
      showInvoicing: false,
      showKlippekort: false,
      canManageTeam: false,
    });
    expect(steps.map((s) => s.key)).toEqual(["time", "device"]);
  });

  it("linker til kunden uden timepris, ellers til en ny kunde", () => {
    const rate = (facts: ChecklistFacts) =>
      checklistSteps(facts, all).find((s) => s.key === "clientRate")?.href;
    expect(rate(none)).toBe("/dashboard/clients/new");
    expect(rate({ ...none, clientWithoutRateId: "k1" })).toBe(
      "/dashboard/clients/k1/edit",
    );
  });

  it("tæller klippekort eller faktura som faktureringstrinnet", () => {
    const billing = (facts: ChecklistFacts) =>
      checklistSteps(facts, all).find((s) => s.key === "billing")?.done;
    expect(billing(none)).toBe(false);
    expect(billing({ ...none, hasKlippekort: true })).toBe(true);
    expect(billing({ ...none, hasInvoice: true })).toBe(true);
  });

  it("peger på klippekort, når fakturering ikke er tilgængelig", () => {
    const step = checklistSteps(none, { ...all, showInvoicing: false }).find(
      (s) => s.key === "billing",
    );
    expect(step?.href).toBe("/dashboard/klippekort/new");
  });
});

describe("checklistComplete", () => {
  const required: ChecklistFacts = {
    ...none,
    hasTimeEntry: true,
    hasClientWithRate: true,
    hasInvoice: true,
    hasDevice: true,
  };

  it("er færdig uden det valgfrie invitationstrin", () => {
    expect(checklistComplete(checklistSteps(required, all))).toBe(true);
  });

  it.each([
    "hasTimeEntry",
    "hasClientWithRate",
    "hasInvoice",
    "hasDevice",
  ] as const)("er ikke færdig, når %s mangler", (key) => {
    expect(
      checklistComplete(checklistSteps({ ...required, [key]: false }, all)),
    ).toBe(false);
  });
});

it("doneChecklistSteps følger fakta uanset moduler", () => {
  expect(doneChecklistSteps(none)).toEqual([]);
  expect(
    doneChecklistSteps({ ...none, hasKlippekort: true, hasTeammates: true }),
  ).toEqual(["billing", "invite"]);
});
