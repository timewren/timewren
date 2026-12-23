/**
 * Kørselsoversigt som CSV til skattefri godtgørelse: semikolon som
 * skilletegn og decimalkomma, så Excel med dansk opsætning åbner den rigtigt.
 * Celler der starter med = + - @ får en apostrof foran (CSV-injektion).
 */

export interface MileageCsvTrip {
  date: string;
  userName: string;
  fromAddress: string | null;
  toAddress: string | null;
  purpose: string | null;
  projectName: string | null;
  km: number;
  ratePerKm: number | null;
  amount: number;
}

export interface MileageCsvHeaders {
  date: string;
  employee: string;
  from: string;
  to: string;
  purpose: string;
  job: string;
  km: string;
  rate: string;
  amount: string;
}

function cell(value: string | null | undefined): string {
  let text = value ?? "";
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[";\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function decimalComma(n: number | null, digits: number): string {
  return n === null ? "" : n.toFixed(digits).replace(".", ",");
}

export function mileageCsv(
  trips: MileageCsvTrip[],
  headers: MileageCsvHeaders,
): string {
  const head = [
    headers.date,
    headers.employee,
    headers.from,
    headers.to,
    headers.purpose,
    headers.job,
    headers.km,
    headers.rate,
    headers.amount,
  ]
    .map(cell)
    .join(";");
  const rows = trips.map((t) =>
    [
      cell(t.date),
      cell(t.userName),
      cell(t.fromAddress),
      cell(t.toAddress),
      cell(t.purpose),
      cell(t.projectName),
      decimalComma(t.km, 1),
      decimalComma(t.ratePerKm, 2),
      decimalComma(t.amount, 2),
    ].join(";"),
  );
  // BOM så Excel læser æøå som UTF-8
  return `﻿${[head, ...rows].join("\r\n")}\r\n`;
}
