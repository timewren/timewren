import { describe, expect, it } from "vitest";
import { duePlanEndNotice, type PlanEndSubscription } from "../plan-end";

const DAY = 86_400_000;
const now = new Date("2027-02-10T08:00:00Z");
const day = (d: number) => new Date(now.getTime() + d * DAY);

const running: PlanEndSubscription = {
  status: "active",
  cancelAtPeriodEnd: true,
  canceledAt: day(-20),
  cancellationReasonAt: day(-20),
  trialEndsAt: day(-200),
};
const over: PlanEndSubscription = { ...running, status: "canceled" };

describe("mails, når et opsagt abonnement slutter", () => {
  it.each([
    ["8 dage før", 8, null],
    ["7 dage før", 7, "ending"],
    ["4 dage før, efter fejlede kørsler", 4, "ending"],
    ["3 dage før", 3, null],
    ["på dagen", 0, null],
  ])("før slutningen: %s", (_name, left, kind) => {
    const end = { endsAt: day(left), ended: false };
    expect(duePlanEndNotice(running, end, now)).toBe(kind);
  });

  it.each([
    ["dagen før", 1, null],
    ["samme øjeblik", 0, "ended"],
    ["6 dage efter", -6, "ended"],
    ["7 dage efter", -7, null],
  ])("efter slutningen: %s", (_name, left, kind) => {
    const end = { endsAt: day(left), ended: true };
    expect(duePlanEndNotice(over, end, now)).toBe(kind);
    expect(duePlanEndNotice({ ...over, status: "free" }, end, now)).toBe(kind);
  });

  it("sender ikke mailen før slutningen lige efter bekræftelsen", () => {
    const end = { endsAt: day(6), ended: false };
    const at = (d: number) => ({
      ...running,
      canceledAt: day(d),
      cancellationReasonAt: day(d),
    });
    expect(duePlanEndNotice(at(-6), end, now)).toBeNull();
    expect(duePlanEndNotice(at(-7), end, now)).toBe("ending");
  });

  it.each<[string, Partial<PlanEndSubscription>, number, boolean]>([
    ["genoptaget", { cancelAtPeriodEnd: false, canceledAt: null }, 5, false],
    ["genoptaget, dato tilbage", { cancelAtPeriodEnd: false }, 5, false],
    // Adgangen er allerede faldet til Gratis, så "adgang som nu" er forkert
    ["allerede på Gratis", { status: "canceled" }, 5, false],
    ["bagud med betalingen", { status: "past_due" }, 5, false],
    ["ikke afsluttet hos udbyderen", { status: "canceled" }, -1, false],
    ["stadig aktiv efter datoen", {}, -1, true],
    ["opsagt i prøven", { status: "canceled", trialEndsAt: day(-1) }, -1, true],
    // Datoen er fra en tidligere periode: afbrudt på grund af betaling
    ["slut før opsigelsen", { status: "canceled" }, -21, true],
  ])("ingen mail: %s", (_name, sub, left, ended) => {
    const end = { endsAt: day(left), ended };
    expect(duePlanEndNotice({ ...running, ...sub }, end, now)).toBeNull();
  });
});
