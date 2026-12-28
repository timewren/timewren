import { describe, expect, it } from "vitest";
import { readCancellations, stoppedAgain } from "@/lib/billing/seat-stops";

const stoppedAt = new Date("2026-03-10T12:00:00Z");
const minutes = (...at: number[]) =>
  at.map((m) => new Date(stoppedAt.getTime() + m * 60_000));

describe("stoppedAgain: er pladserne opsagt igen efter vores eget stop", () => {
  it.each<[string, number[], boolean]>([
    ["loggen er tom", [], false],
    ["kun vores egen", [-0.05], false],
    ["vores eget ur går lidt foran", [-0.9], false],
    ["Aluntas ur går lidt foran", [0.9], false],
    ["en gammel fra før, pladserne sidst løb", [-60 * 24 * 30, 0], false],
    ["én, længe efter at vores blev bekræftet", [40], true],
    ["vi har opsagt to gange lige efter hinanden", [-0.2, 0], false],
    ["support en time og et minut efter, vores er ikke i loggen", [61], true],
    ["vores og support ti minutter efter", [0, 10], true],
    ["vores og support dagen efter", [-0.05, 60 * 24], true],
  ])("%s", (_n, at, expected) => {
    expect(stoppedAgain({ stoppedAt }, minutes(...at))).toBe(expected);
  });
});

describe("readCancellations: et uventet svar er ikke et svar", () => {
  const event = {
    uuid: "e",
    type: "membership_cancelled",
    created_at: "2026-03-10T12:00:00.000000Z",
    membership: { uuid: "seat" },
    metadata: null,
  };
  const read = (answer: unknown) =>
    readCancellations("seat", { stoppedAt }, answer);

  it("læser formatet fra dokumentationen", () => {
    expect(read({ data: [event], meta: {} })).toEqual([stoppedAt]);
  });

  it.each<[string, unknown]>([
    ["intet svar", undefined],
    ["en fejltekst", { message: "Server Error" }],
    ["en tom liste", { data: [] }],
    ["ukendt type", { data: [event, { ...event, type: "other" }] }],
    ["intet tidspunkt", { data: [event, { ...event, created_at: null }] }],
    [
      "tidspunkt uden tidszone",
      { data: [event, { ...event, created_at: "2026-03-10T12:00:00" }] },
    ],
    ["intet abonnement", { data: [event, { ...event, membership: null }] }],
    [
      "et andet abonnement",
      { data: [event, { ...event, membership: { uuid: "other" } }] },
    ],
    [
      "vores egen mangler",
      { data: [{ ...event, created_at: "2026-03-10T11:58:59Z" }] },
    ],
  ])("%s", (_n, answer) => {
    expect(() => read(answer)).toThrow("kan ikke læses");
  });
});
