import { describe, expect, it } from "vitest";
import {
  invoiceNotesWithProjectDefault,
  projectOrClientTerms,
  singleProjectDefaults,
} from "./project-defaults";

const first = {
  projectId: "p-first",
  project: { paymentTermsDays: 77, invoiceNote: "Order 1001 (Example)" },
};
const second = {
  projectId: "p-second",
  project: { paymentTermsDays: 65, invoiceNote: "Your order 20002000" },
};

describe("singleProjectDefaults", () => {
  it("bruger projektet når alle poster er fra det", () => {
    expect(singleProjectDefaults([first, first], "c1")).toEqual({
      paymentTermsDays: 77,
      invoiceNote: "Order 1001 (Example)",
    });
  });

  it("giver null ved blandede projekter", () => {
    expect(singleProjectDefaults([first, second], "c1")).toBeNull();
  });

  it("giver null når en post mangler projekt eller listen er tom", () => {
    expect(
      singleProjectDefaults([first, { projectId: null, project: null }], "c1"),
    ).toBeNull();
    expect(singleProjectDefaults([], "c1")).toBeNull();
  });

  it("bruger ikke projektet, når det hører til en anden kunde end fakturaen", () => {
    const flyttet = {
      ...first,
      project: { ...first.project, clientId: "c2" },
    };
    expect(singleProjectDefaults([flyttet], "c1")).toBeNull();
    expect(singleProjectDefaults([flyttet], "c2")?.paymentTermsDays).toBe(77);
  });

  it("bruger også et projekt uden kunde", () => {
    const internal = {
      ...first,
      project: { ...first.project, clientId: null },
    };
    expect(singleProjectDefaults([internal], "c1")).toEqual({
      paymentTermsDays: 77,
      invoiceNote: "Order 1001 (Example)",
    });
  });

  it("behandler en tom fakturatekst som ingen", () => {
    expect(
      singleProjectDefaults(
        [
          {
            projectId: "p",
            project: { paymentTermsDays: null, invoiceNote: "  " },
          },
        ],
        "c1",
      ),
    ).toEqual({ paymentTermsDays: null, invoiceNote: null });
  });
});

describe("projectOrClientTerms", () => {
  const project = { paymentTermsDays: 77, invoiceNote: null };

  it("foretrækker projektets betingelser", () => {
    expect(projectOrClientTerms(project, 30)).toBe(77);
  });

  it("falder tilbage til kunden, ellers null (skabelon → 14)", () => {
    expect(projectOrClientTerms(null, 30)).toBe(30);
    expect(
      projectOrClientTerms({ paymentTermsDays: null, invoiceNote: null }, 30),
    ).toBe(30);
    expect(projectOrClientTerms(null, null)).toBeNull();
  });

  it("respekterer 0 dage (kontant) på projektet", () => {
    expect(
      projectOrClientTerms({ paymentTermsDays: 0, invoiceNote: null }, 30),
    ).toBe(0);
  });
});

describe("invoiceNotesWithProjectDefault", () => {
  const project = {
    paymentTermsDays: null,
    invoiceNote: "Order 1001 (Example)",
  };

  it("bruger den indtastede bemærkning", () => {
    expect(invoiceNotesWithProjectDefault("November", project)).toBe(
      "November",
    );
  });

  it("bruger projektets tekst når intet er indtastet", () => {
    expect(invoiceNotesWithProjectDefault(undefined, project)).toBe(
      "Order 1001 (Example)",
    );
    expect(invoiceNotesWithProjectDefault("  ", project)).toBe(
      "Order 1001 (Example)",
    );
  });

  it("giver undefined uden tekst nogen steder", () => {
    expect(invoiceNotesWithProjectDefault(undefined, null)).toBeUndefined();
  });
});
