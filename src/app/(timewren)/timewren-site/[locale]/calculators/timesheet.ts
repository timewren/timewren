import type copy from "@/i18n/timewren-site/calculators/en.json";
import { daily, days, type Values } from "@/lib/marketing/timewren-tools";

export async function timesheet(
  v: Values,
  ui: typeof copy.ui,
  total: string,
  format: "CSV" | "XLSX",
  locale: string,
) {
  const { start, end, break: pause, net } = ui.labels;
  const header = ["", start, end, pause, net];
  const rows = days.map((i) => {
    const from = v["start" + i],
      to = v["end" + i];
    const minutes = daily(v, i);
    if (minutes === null) throw Error("Invalid shift");
    return {
      label: ui.days[i],
      from,
      to,
      pause: Number(v["break" + i] || 0),
      minutes,
    };
  });
  const hours = rows.reduce((sum, row) => sum + row.minutes, 0) / 60;
  if (format === "CSV") {
    const separator = locale === "en" ? "," : ";";
    const decimal = (n: number) =>
      n.toLocaleString(locale, {
        useGrouping: false,
        maximumFractionDigits: 4,
      });
    const data = [
      header,
      ...rows.map((r) => [
        r.label,
        r.from,
        r.to,
        r.from ? r.pause : "",
        r.from ? decimal(r.minutes / 60) : "",
      ]),
      [total, "", "", "", decimal(hours)],
    ];
    return new Blob(
      ["\uFEFF", data.map((row) => row.join(separator)).join("\r\n")],
      { type: "text/csv;charset=utf-8" },
    );
  }
  const ExcelJS = (await import("exceljs")).default;
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("TimeWren");
  sheet.columns = [26, 16, 16, 18, 18].map((width) => ({ width }));
  sheet.addRow(header).font = { bold: true };
  function time(s: string) {
    if (!s) return null;
    const [h, m] = s.split(":").map(Number);
    return (60 * h + m) / 1440;
  }
  for (const r of rows) {
    const row = sheet.addRow([
      r.label,
      time(r.from),
      time(r.to),
      r.from ? r.pause : null,
    ]);
    const n = row.number;
    row.getCell(5).value = {
      formula: `IF(COUNT(B${n}:C${n})=2,MAX(0,ROUND(MOD(C${n}-B${n},1)*1440,0)-D${n})/60,"")`,
      result: r.from ? r.minutes / 60 : "",
    };
  }
  sheet.addRow([
    total,
    null,
    null,
    null,
    { formula: "SUM(E2:E8)", result: hours },
  ]).font = { bold: true };
  for (const col of [2, 3]) sheet.getColumn(col).numFmt = "hh:mm";
  sheet.getColumn(5).numFmt = "0.00";
  return new Blob([new Uint8Array(await book.xlsx.writeBuffer())], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}
