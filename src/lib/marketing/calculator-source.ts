export const timewrenTools = [
  "work-hours",
  "hourly-rate",
  "hourly-wage",
  "overtime",
  "billable-hours",
  "timesheet-template",
] as const;
export type Tool = (typeof timewrenTools)[number];

const calculators = [
  ...timewrenTools,
  "arbejdstimer-beregner",
  "arbejdstimer-pr-maaned",
  "minutter-til-timer",
  "timeloen-beregner",
  "timepris-beregner",
] as const;

export type Calculator = (typeof calculators)[number];

// Query values are untrusted. Never pass arbitrary input to OAuth or analytics.
export function calculatorSource(search: string) {
  const source = new URLSearchParams(search).get("kilde");
  return calculators.find((slug) => slug === source);
}
