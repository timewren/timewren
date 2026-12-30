import { describe, expect, it } from "vitest";
import { generateImportTemplate } from "@/lib/utils/csv-export";
import { IMPORT_FIELDS, type ImportType, matchColumns } from "./columns";

describe("matchColumns", () => {
  it("prefers the exact name to a part of a name", () => {
    expect(
      matchColumns(["Kunde ID", "Projektnavn", "Kunde"], "projects"),
    ).toEqual({ name: "Projektnavn", clientName: "Kunde" });
  });

  it("knows our own export in every language, whatever the page is in", () => {
    for (const headers of [
      ["Klippekort", "Klient", "Brugt timer", "Udløber"],
      ["Prepaid package", "Client", "Hours used", "Expires"],
      ["Stundenpaket", "Kunde", "Verbrauchte Stunden", "Läuft ab"],
      ["Bono de horas", "Cliente", "Horas usadas", "Caduca"],
    ])
      expect(matchColumns(headers, "prepaidPackages")).toEqual({
        name: headers[0],
        clientName: headers[1],
        usedHours: headers[2],
        expiryDate: headers[3],
      });
  });

  it.each(Object.keys(IMPORT_FIELDS) as ImportType[])(
    "knows every column of the template for %s",
    (type) => {
      const headers = generateImportTemplate(type).split("\n")[0].split(";");
      const used = Object.values(matchColumns(headers, type));
      expect(used.toSorted()).toEqual(headers.toSorted());
    },
  );
});
