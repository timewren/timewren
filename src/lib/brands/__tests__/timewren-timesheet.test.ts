import ExcelJS from "exceljs";
import { expect, it } from "vitest";
import { timesheet } from "@/app/(timewren)/timewren-site/[locale]/calculators/timesheet";
import de from "@/i18n/timewren-site/calculators/de.json";

it("exports overnight time, breaks, editable days and the weekly sum", async () => {
  const values = {
    start0: "22:00",
    end0: "06:00",
    break0: "30",
    start6: "00:00",
    end6: "01:15",
  };
  const total = de.pages.timesheet.results[0];
  const csv = await timesheet(values, de.ui, total, "CSV", "de");
  const lines = (await csv.text()).split("\r\n");
  expect(lines[1]).toBe("Montag;22:00;06:00;30;7,5");
  expect(lines[8]).toBe("Wochenstunden;;;;8,75");
  const xlsx = await timesheet(values, de.ui, total, "XLSX", "de");
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await xlsx.arrayBuffer());
  const sheet = book.worksheets[0];
  expect(sheet.getCell("E2").result).toBe(7.5);
  for (let row = 2; row <= 8; row++) {
    expect(sheet.getCell(`E${row}`).formula).toBe(
      `IF(COUNT(B${row}:C${row})=2,MAX(0,ROUND(MOD(C${row}-B${row},1)*1440,0)-D${row})/60,"")`,
    );
  }
  expect(sheet.getCell("E9").value).toMatchObject({
    formula: "SUM(E2:E8)",
    result: 8.75,
  });
});
