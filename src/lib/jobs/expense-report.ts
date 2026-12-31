/**
 * Materialer og udlæg på tværs af sager for en periode (rapport og CSV).
 * Ren funktion uden database: jobs.expenses.report henter rækkerne, her
 * samles de pr. sag med kost, salg, dækningsbidrag og købsmoms.
 */

import { roundMoney } from "@/lib/format";
import { expenseTotals } from "./calc";

export interface ExpenseReportRow {
  id: string;
  date: string;
  projectId: string;
  projectName: string;
  userName: string;
  description: string;
  quantity: number | string;
  unit: string | null;
  unitCost: number | string;
  unitPrice: number | string;
  vatRate: number | string;
  billable: boolean;
  invoiced: boolean;
}

export interface ExpenseReportTotals {
  cost: number;
  sale: number;
  margin: number;
  inputVat: number;
  /** Fakturerbart salg, der endnu ikke er faktureret. */
  uninvoicedSale: number;
}

export interface ExpenseReport {
  lines: Array<ExpenseReportRow & ExpenseReportTotals>;
  projects: Array<
    {
      projectId: string;
      projectName: string;
      count: number;
    } & ExpenseReportTotals
  >;
  totals: ExpenseReportTotals & { count: number };
}

const zero = (): ExpenseReportTotals => ({
  cost: 0,
  sale: 0,
  margin: 0,
  inputVat: 0,
  uninvoicedSale: 0,
});

function add(target: ExpenseReportTotals, line: ExpenseReportTotals) {
  target.cost = roundMoney(target.cost + line.cost);
  target.sale = roundMoney(target.sale + line.sale);
  target.margin = roundMoney(target.margin + line.margin);
  target.inputVat = roundMoney(target.inputVat + line.inputVat);
  target.uninvoicedSale = roundMoney(
    target.uninvoicedSale + line.uninvoicedSale,
  );
}

export function buildExpenseReport(rows: ExpenseReportRow[]): ExpenseReport {
  const lines = rows.map((row) => {
    const t = expenseTotals(row);
    return {
      ...row,
      ...t,
      uninvoicedSale: row.billable && !row.invoiced ? t.sale : 0,
    };
  });
  const byProject = new Map<
    string,
    {
      projectId: string;
      projectName: string;
      count: number;
    } & ExpenseReportTotals
  >();
  const totals = { ...zero(), count: 0 };
  for (const line of lines) {
    const p = byProject.get(line.projectId) ?? {
      projectId: line.projectId,
      projectName: line.projectName,
      count: 0,
      ...zero(),
    };
    p.count += 1;
    add(p, line);
    byProject.set(line.projectId, p);
    totals.count += 1;
    add(totals, line);
  }
  return {
    lines,
    projects: [...byProject.values()].sort((a, b) =>
      a.projectName.localeCompare(b.projectName),
    ),
    totals,
  };
}

export interface ExpenseCsvHeaders {
  date: string;
  job: string;
  employee: string;
  description: string;
  quantity: string;
  unit: string;
  cost: string;
  sale: string;
  margin: string;
  inputVat: string;
  status: string;
}

function cell(value: string | null | undefined): string {
  let text = value ?? "";
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[";\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const dk = (n: number, digits = 2) => n.toFixed(digits).replace(".", ",");

/**
 * Semikolon og decimalkomma (dansk Excel); celler, der starter med = + - @,
 * får en apostrof foran (CSV-injektion). `statusText` giver kolonnen
 * "faktureret/ikke faktureret/ikke fakturerbar" på brugerens sprog.
 */
export function expenseReportCsv(
  report: ExpenseReport,
  headers: ExpenseCsvHeaders,
  statusText: (line: { billable: boolean; invoiced: boolean }) => string,
): string {
  const head = [
    headers.date,
    headers.job,
    headers.employee,
    headers.description,
    headers.quantity,
    headers.unit,
    headers.cost,
    headers.sale,
    headers.margin,
    headers.inputVat,
    headers.status,
  ]
    .map(cell)
    .join(";");
  const rows = report.lines.map((l) =>
    [
      cell(l.date),
      cell(l.projectName),
      cell(l.userName),
      cell(l.description),
      dk(Number(l.quantity)),
      cell(l.unit),
      dk(l.cost),
      dk(l.sale),
      dk(l.margin),
      dk(l.inputVat),
      cell(statusText(l)),
    ].join(";"),
  );
  // BOM så Excel læser æøå som UTF-8
  return `﻿${[head, ...rows].join("\r\n")}\r\n`;
}
