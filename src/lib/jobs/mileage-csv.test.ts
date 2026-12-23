import { describe, expect, it } from "vitest";
import {
  isTradeIndustry,
  normalizeIndustry,
  projectTermKey,
} from "../org/industry";
import { mileageCsv } from "./mileage-csv";

const headers = {
  date: "Dato",
  employee: "Medarbejder",
  from: "Fra",
  to: "Til",
  purpose: "Formål",
  job: "Sag",
  km: "Km",
  rate: "Sats",
  amount: "Beløb",
};

describe("mileageCsv", () => {
  it("semikolon, decimalkomma og BOM", () => {
    const csv = mileageCsv(
      [
        {
          date: "2026-12-01",
          userName: "Søren",
          fromAddress: "Værksted",
          toAddress: "Vestergade 12; Aarhus",
          purpose: null,
          projectName: "Badeværelse",
          km: 42,
          ratePerKm: 3.94,
          amount: 165.48,
        },
      ],
      headers,
    );
    expect(csv.startsWith("﻿Dato;Medarbejder;")).toBe(true);
    expect(csv).toContain(
      '2026-12-01;Søren;Værksted;"Vestergade 12; Aarhus";;Badeværelse;42,0;3,94;165,48\r\n',
    );
  });

  it("neutraliserer formler (CSV-injektion)", () => {
    const csv = mileageCsv(
      [
        {
          date: "2026-12-01",
          userName: "=HYPERLINK(1)",
          fromAddress: null,
          toAddress: null,
          purpose: "+1",
          projectName: null,
          km: 1,
          ratePerKm: null,
          amount: 0,
        },
      ],
      headers,
    );
    expect(csv).toContain(";'=HYPERLINK(1);;;'+1;;1,0;;0,00");
  });
});

describe("branche", () => {
  it("normaliserer kun kendte værdier", () => {
    expect(normalizeIndustry(" Haandvaerk ")).toBe("haandvaerk");
    expect(normalizeIndustry("tømrer")).toBeNull();
    expect(normalizeIndustry(null)).toBeNull();
  });

  it("håndværk kalder et projekt en sag", () => {
    expect(isTradeIndustry("haandvaerk")).toBe(true);
    expect(projectTermKey("haandvaerk")).toBe("job");
    expect(projectTermKey("konsulent")).toBe("project");
    expect(projectTermKey(null)).toBe("project");
  });
});
