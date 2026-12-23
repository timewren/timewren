import { expect, it } from "vitest";
import { calculate, readValues, shareParams, shift } from "./timewren-tools";

it("deducts a midnight break and prices exact minutes", () => {
  expect(shift("22:30", "02:00", 30)).toBe(180);
  expect(shift("00:00", "00:00", 0)).toBe(0);
  expect(shift("01:00", "02:00", 61)).toBeNull();
  expect(shift("01:00", "02:00", -1)).toBeNull();
  expect(
    calculate("work-hours", {
      start0: "22:30",
      end0: "02:00",
      break0: "30",
      start4: "10:00",
      end4: "10:01",
      rate: "60",
    }),
  ).toEqual(["3:01", 3.02, 181]);
  expect(calculate("work-hours", { start0: "09:00" })).toBeNull();
});
it("prices a day from available billable hours", () => {
  const v = {
    income: "5000",
    expenses: "1000",
    weeks: "4",
    weekly: "40",
    share: "75",
    day: "7",
  };
  expect(calculate("hourly-rate", v)).toEqual([50, 350, 1440]);
  for (const invalid of [
    { weeks: "52" },
    { share: "0" },
    { share: "0.5" },
    { income: "-1" },
    { share: "101" },
  ])
    expect(calculate("hourly-rate", { ...v, ...invalid })).toBeNull();
});
it("converts gross pay in all directions", () => {
  for (const [period, amount] of ["25", "3250", "39000"].entries()) {
    const result = calculate("hourly-wage", {
      weekly: "30",
      period: String(period),
      amount,
    });
    for (const [i, value] of [25, 3250, 39000].entries())
      expect(result?.[i]).toBeCloseTo(value);
  }
  expect(
    calculate("hourly-wage", { weekly: "0", amount: "1", period: "0" }),
  ).toBeNull();
});
it("separates premium and total pay and rejects impossible hours", () => {
  const v = { hours: "42", limit: "40", rate: "20", extra: "25" };
  expect(calculate("overtime", v)).toEqual([2, 10, 50]);
  expect(calculate("overtime", { ...v, hours: "0" })).toEqual([0, 0, 0]);
  expect(calculate("overtime", { ...v, extra: "-1" })).toBeNull();
  expect(
    calculate("billable-hours", { hours: "40", billable: "30", rate: "90" }),
  ).toEqual([75, 10, 900]);
  expect(
    calculate("billable-hours", { hours: "0", billable: "0", rate: "90" }),
  ).toBeNull();
  expect(
    calculate("billable-hours", { hours: "10", billable: "11", rate: "90" }),
  ).toBeNull();
});
it("shares only known numeric fields and times", () => {
  const v = {
    start0: "23:00",
    end0: "01:00",
    break0: "10",
    name: "PII",
    rate: "text",
  };
  const params = shareParams("work-hours", v);
  expect(params).not.toMatch(/PII|text|name/);
  expect(readValues("work-hours", params)).toMatchObject({
    start0: "23:00",
    end0: "01:00",
    break0: "10",
  });
});

it("only restores exact wage period options", () => {
  for (const period of ["01", "1.0", "3", "0", "1", "2"]) {
    expect(
      readValues("hourly-wage", `period=${period}&amount=3250&weekly=30`),
    ).toEqual({
      period: ["0", "1", "2"].includes(period) ? period : "2",
      amount: "3250",
      weekly: "30",
    });
  }
});
