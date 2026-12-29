import { describe, expect, it } from "vitest";
import {
  buildExpenseReport,
  type ExpenseReportRow,
  expenseReportCsv,
} from "./expense-report";

const row = (over: Partial<ExpenseReportRow>): ExpenseReportRow => ({
  id: "x",
  date: "2026-12-01",
  projectId: "p1",
  projectName: "Badeværelse Hansen",
  userName: "Mads",
  description: "Gips",
  quantity: "6",
  unit: "stk",
  unitCost: "80",
  unitPrice: "100",
  vatRate: "25",
  billable: true,
  invoiced: false,
  ...over,
});

describe("materialer på tværs af sager", () => {
  const report = buildExpenseReport([
    row({ id: "a" }),
    row({ id: "b", invoiced: true, quantity: "1", unitPrice: "200" }),
    row({
      id: "c",
      projectId: "p2",
      projectName: "Altan Jensen",
      billable: false,
      quantity: "2",
      unitCost: "50",
      unitPrice: "50",
      vatRate: "0",
    }),
  ]);

  it("summerer pr. sag og i alt", () => {
    const hansen = report.projects.find((p) => p.projectId === "p1");
    // a: kost 480, salg 600; b: kost 80, salg 200
    expect(hansen).toMatchObject({
      count: 2,
      cost: 560,
      sale: 800,
      margin: 240,
      inputVat: 140,
      // Kun a er fakturerbar og ikke faktureret
      uninvoicedSale: 600,
    });
    expect(report.totals).toMatchObject({
      count: 3,
      cost: 660,
      sale: 900,
      inputVat: 140,
      uninvoicedSale: 600,
    });
    expect(report.projects.map((p) => p.projectName)).toEqual([
      "Altan Jensen",
      "Badeværelse Hansen",
    ]);
  });

  it("CSV med semikolon, decimalkomma og status", () => {
    const csv = expenseReportCsv(
      report,
      {
        date: "Dato",
        job: "Sag",
        employee: "Medarbejder",
        description: "Beskrivelse",
        quantity: "Antal",
        unit: "Enhed",
        cost: "Kost",
        sale: "Salg",
        margin: "DB",
        inputVat: "Købsmoms",
        status: "Status",
      },
      (l) =>
        !l.billable ? "ikke fakturerbar" : l.invoiced ? "faktureret" : "åben",
    );
    const lines = csv.replace("﻿", "").trim().split("\r\n");
    expect(lines[0]).toBe(
      "Dato;Sag;Medarbejder;Beskrivelse;Antal;Enhed;Kost;Salg;DB;Købsmoms;Status",
    );
    expect(lines[1]).toBe(
      "2026-12-01;Badeværelse Hansen;Mads;Gips;6,00;stk;480,00;600,00;120,00;120,00;åben",
    );
    expect(lines[3]).toContain(";ikke fakturerbar");
  });

  it("CSV-injektion neutraliseres", () => {
    const csv = expenseReportCsv(
      buildExpenseReport([row({ description: "=HYPERLINK(1)" })]),
      {
        date: "",
        job: "",
        employee: "",
        description: "",
        quantity: "",
        unit: "",
        cost: "",
        sale: "",
        margin: "",
        inputVat: "",
        status: "",
      },
      () => "",
    );
    expect(csv).toContain(";'=HYPERLINK(1);");
  });
});

describe("expense CSV cells", () => {
  const headers = {
    date: "Date",
    job: "Job",
    employee: "Employee",
    description: "Description",
    quantity: "Quantity",
    unit: "Unit",
    cost: "Cost",
    sale: "Sale",
    margin: "Margin",
    inputVat: "VAT",
    status: "Status",
  };
  const lineFor = (over: Partial<ExpenseReportRow>) =>
    expenseReportCsv(
      buildExpenseReport([row(over)]),
      headers,
      () => "open",
    ).split("\r\n")[1];

  it("leaves an ordinary expense row unchanged", () => {
    expect(lineFor({ description: 'Gips; 13 mm "A" plate' })).toBe(
      '2026-12-01;Badeværelse Hansen;Mads;"Gips; 13 mm ""A"" plate";6,00;stk;480,00;600,00;120,00;120,00;open',
    );
  });

  it("writes formula-like expense text as escapeCsv does", () => {
    expect(
      lineFor({
        projectName: "=1+1",
        userName: "'=1+1",
        description: "-5",
        unitPrice: "70",
      }),
    ).toBe(
      "2026-12-01;'=1+1;''=1+1;-5;6,00;stk;480,00;420,00;-60,00;120,00;open",
    );
  });
});
