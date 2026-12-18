import { describe, expect, it } from "vitest";
import {
  organizationChanged,
  orgLinkGate,
  subscriptionSettingsUrl,
} from "./org-link";

describe("org-link", () => {
  it("abonnementslinket bærer organisationen", () => {
    expect(subscriptionSettingsUrl("https://timewren.com/", "org a&b")).toBe(
      "https://timewren.com/dashboard/settings/subscription?org=org%20a%26b",
    );
  });

  describe("orgLinkGate", () => {
    const gate = (over: Partial<Parameters<typeof orgLinkGate>[0]> = {}) =>
      orgLinkGate({
        linkOrgId: "org_a",
        activeOrgId: "org_b",
        memberOrgIds: ["org_a", "org_b"],
        pending: false,
        switchFailed: false,
        ...over,
      });

    it("intet link eller linkets organisation er aktiv: siden vises", () => {
      expect(gate({ linkOrgId: null })).toEqual({ kind: "none" });
      expect(gate({ activeOrgId: "org_a" })).toEqual({ kind: "none" });
      expect(gate({ activeOrgId: "org_a", switchFailed: true })).toEqual({
        kind: "none",
      });
    });

    it("venter på session og medlemsliste, før noget vises", () => {
      expect(gate({ pending: true })).toEqual({ kind: "pending" });
    });

    it("skifter til linkets organisation, når brugeren er medlem", () => {
      expect(gate()).toEqual({ kind: "switch", organizationId: "org_a" });
      expect(gate({ activeOrgId: null })).toEqual({
        kind: "switch",
        organizationId: "org_a",
      });
    });

    it("ikke medlem, tom medlemsliste eller fejlet skift: spærret, aldrig den aktive organisations abonnement", () => {
      expect(gate({ memberOrgIds: ["org_b"] })).toEqual({ kind: "blocked" });
      expect(gate({ memberOrgIds: [] })).toEqual({ kind: "blocked" });
      expect(gate({ switchFailed: true })).toEqual({ kind: "blocked" });
    });

    it("skiftede sessionen væk efter linkets organisation var aktiv: spærret, intet skift tilbage", () => {
      expect(gate({ matchedBefore: true })).toEqual({ kind: "blocked" });
      expect(gate({ activeOrgId: "org_a", matchedBefore: true })).toEqual({
        kind: "none",
      });
    });
  });

  describe("organizationChanged", () => {
    it("samme organisation eller ingen binding: handlingen må køre", () => {
      expect(organizationChanged("org_a", "org_a")).toBe(false);
      expect(organizationChanged(undefined, "org_b")).toBe(false);
      expect(organizationChanged(null, null)).toBe(false);
      expect(organizationChanged(null, undefined)).toBe(false);
    });

    it("sessionen er skiftet siden siden blev vist: afvises", () => {
      expect(organizationChanged("org_a", "org_b")).toBe(true);
      expect(organizationChanged("org_a", null)).toBe(true);
      expect(organizationChanged(null, "org_b")).toBe(true);
    });
  });
});
