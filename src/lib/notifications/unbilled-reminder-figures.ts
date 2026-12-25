import type { UnbilledClientTotal } from "@/lib/invoicing/unbilled";

/** Så mange kunder nævnes ved navn; resten samles i én række. */
export const UNBILLED_REMINDER_MAX_CLIENTS = 5;

export type UnbilledReminderRow = {
  /** Timer med højst to decimaler. */
  hours: number;
  /** Værdi i hele kroner. */
  value: number;
} & (
  | { kind: "client"; clientId: string; name: string }
  /** Kunderne med værdi ud over de største, lagt sammen. */
  | { kind: "others"; count: number }
  /** Alle poster uden værdi, på tværs af kunder. */
  | { kind: "withoutValue" }
);

export interface UnbilledReminderFigures {
  totalHours: number;
  totalValue: number;
  rows: UnbilledReminderRow[];
}

/**
 * Fordeler den afrundede total på rækkerne i hele kroner (største rests
 * metode): hver række rundes ned, og de kroner, der mangler op til totalen,
 * gives til rækkerne med de største ørebeløb. Summen passer altid, og ingen
 * række flytter sig en hel krone.
 */
function wholeKroner(ore: number[]): number[] {
  const kroner = ore.map((o) => Math.floor(o / 100));
  const total = Math.round(ore.reduce((a, b) => a + b, 0) / 100);
  const missing = total - kroner.reduce((a, b) => a + b, 0);
  const byRemainder = ore
    .map((o, i) => ({ i, remainder: o - kroner[i] * 100 }))
    .sort((a, b) => b.remainder - a.remainder);
  for (const { i } of byRemainder.slice(0, missing)) kroner[i]++;
  return kroner;
}

/**
 * Tallene i påmindelsen om ufaktureret tid, fælles for mail, Discord og Slack.
 * `clients` er sorteret efter værdi, som `loadUnbilledByClient` leverer dem.
 *
 * Rækkerne summer præcis til totalerne. Timer er gemt med to decimaler og
 * regnes i hele hundrededele, så de skal ikke afrundes; se `wholeKroner` for
 * værdien. En kundes timer uden værdi står kun i rækken "uden værdi".
 */
export function unbilledReminderFigures(
  clients: UnbilledClientTotal[],
): UnbilledReminderFigures {
  const split = clients.map((c) => {
    const withoutValue = Math.round(c.hoursWithoutValue * 100);
    return {
      client: c,
      hours: Math.round(c.hours * 100) - withoutValue,
      withoutValue,
      ore: Math.round(c.value * 100),
    };
  });
  const sum = (key: "hours" | "withoutValue" | "ore", list = split) =>
    list.reduce((total, c) => total + c[key], 0);

  const valued = split.filter((c) => c.ore !== 0);
  const others = valued.slice(UNBILLED_REMINDER_MAX_CLIENTS);
  const withoutValue = sum("withoutValue");

  const named = valued.slice(0, UNBILLED_REMINDER_MAX_CLIENTS);
  const kroner = wholeKroner([...named.map((c) => c.ore), sum("ore", others)]);

  const rows: UnbilledReminderRow[] = named.map((c, i) => ({
    kind: "client",
    clientId: c.client.clientId,
    name: c.client.clientName,
    hours: c.hours / 100,
    value: kroner[i],
  }));
  if (others.length > 0) {
    rows.push({
      kind: "others",
      count: others.length,
      hours: sum("hours", others) / 100,
      value: kroner[named.length],
    });
  }
  if (withoutValue > 0) {
    rows.push({ kind: "withoutValue", hours: withoutValue / 100, value: 0 });
  }

  return {
    totalHours: (sum("hours") + withoutValue) / 100,
    totalValue: Math.round(sum("ore") / 100),
    rows,
  };
}

/** Rækkens navn; `t` er `mailT("emailsReports", …)`. */
export function unbilledReminderRowLabel(
  row: UnbilledReminderRow,
  t: (key: string, values?: Record<string, string | number>) => string,
): string {
  if (row.kind === "others") {
    return t("unbilled.otherClients", { count: row.count });
  }
  if (row.kind === "withoutValue") return t("unbilled.withoutValue");
  return row.name || t("unknownClient");
}
