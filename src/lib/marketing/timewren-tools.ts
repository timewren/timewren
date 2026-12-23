import type { Tool } from "./calculator-source";
import { maanedsloenTilTimeloen, timeloenTilMaanedsloen } from "./loen";
import { beregnBelaegning } from "./noegletal";
import { calculations } from "./seo-calculations";
import { minutterTilDecimal } from "./tidsomregning";
import { elapsedMinutes, freelanceRate } from "./work-time";

export type Values = Record<string, string>;
export const days = Array.from({ length: 7 }, (_, i) => i);
export const defaults = {
  "work-hours": { rate: "" },
  "timesheet-template": {},
  "hourly-rate": {
    income: "5000",
    expenses: "1000",
    weekly: "40",
    weeks: "4",
    share: "75",
    day: "8",
  },
  "hourly-wage": { period: "2", amount: "52000", weekly: "40" },
  overtime: { hours: "45", limit: "40", rate: "20", extra: "50" },
  "billable-hours": { hours: "40", billable: "30", rate: "80" },
} satisfies Record<Tool, Values>;

export function isWeek(tool: Tool) {
  return tool === "work-hours" || tool === "timesheet-template";
}
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
function numeric(s: string) {
  return /^\d{1,9}(?:\.\d{1,6})?$/.test(s);
}

export function readValues(tool: Tool, params: string) {
  const values: Values = {};
  const keys = Object.keys(defaults[tool]);
  if (isWeek(tool))
    for (const i of days) keys.push("start" + i, "end" + i, "break" + i);
  const query = new URLSearchParams(params);
  for (const key of keys) {
    const raw = query.get(key);
    if (raw === null) continue;
    if (key === "period" && !["0", "1", "2"].includes(raw)) continue;
    if (/^(start|end)/.test(key) ? clock.test(raw) : numeric(raw))
      values[key] = raw;
  }
  return Object.keys(values).length ? { ...defaults[tool], ...values } : null;
}
export function shareParams(tool: Tool, v: Values) {
  return new URLSearchParams(
    readValues(tool, new URLSearchParams(v).toString()) ?? defaults[tool],
  ).toString();
}

export function shift(start: string, end: string, minutes: number) {
  if (
    !clock.test(start) ||
    !clock.test(end) ||
    !Number.isInteger(minutes) ||
    minutes < 0
  )
    return null;
  const net = elapsedMinutes(start, end) - minutes;
  return net >= 0 ? net : null;
}
export function daily(v: Values, i: number) {
  const start = v["start" + i],
    end = v["end" + i],
    pause = v["break" + i] || "0";
  if (!start && !end && Number(pause) === 0) return 0;
  return numeric(pause) ? shift(start, end, Number(pause)) : null;
}
export function duration(minutes: number) {
  return Math.floor(minutes / 60) + ":" + String(minutes % 60).padStart(2, "0");
}

export function calculate(tool: Tool, v: Values) {
  for (const key of Object.keys(defaults[tool])) {
    if (tool === "work-hours" && !v.rate) continue;
    if (!numeric(v[key])) return null;
  }
  const {
    rate = 0,
    hours,
    billable,
    weekly,
    amount,
    period,
    day,
    share,
    weeks,
    income,
    expenses,
    limit,
    extra,
  } = Object.fromEntries(Object.entries(v).map(([k, s]) => [k, Number(s)]));
  switch (tool) {
    case "work-hours":
    case "timesheet-template": {
      let total = 0;
      for (const i of days) {
        const net = daily(v, i);
        if (net === null) return null;
        total += net;
      }
      const result = [duration(total), minutterTilDecimal(total)];
      if (tool === "work-hours" && v.rate) result.push((total * rate) / 60);
      return result;
    }
    case "hourly-rate": {
      if (
        weekly > 168 ||
        !weekly ||
        weeks >= 52 ||
        share < 1 ||
        share > 100 ||
        day > 24 ||
        !day
      )
        return null;
      const { hourlyRateExMoms: hourly, billableHoursPerYear } = freelanceRate(
        income,
        expenses,
        weekly,
        weeks,
        share,
      );
      return [hourly, hourly * day, billableHoursPerYear];
    }
    case "hourly-wage": {
      if (!weekly || weekly > 168 || ![0, 1, 2].includes(period)) return null;
      const monthly =
        period === 0
          ? timeloenTilMaanedsloen(amount, weekly)
          : period === 1
            ? amount
            : amount / 12;
      return [maanedsloenTilTimeloen(monthly, weekly), monthly, monthly * 12];
    }
    case "overtime": {
      const [over, pay] = calculations.overtime([hours, limit, rate, extra]);
      return [over, pay - over * rate, pay];
    }
    case "billable-hours": {
      if (!hours || billable > hours || hours > 168) return null;
      const { belaegningsgrad } = beregnBelaegning({
        normtidPrUge: hours,
        fravaersuger: 0,
        fakturerbareTimerPrUge: billable,
        timepris: rate,
      });
      return [belaegningsgrad, hours - billable, (hours - billable) * rate];
    }
  }
}
