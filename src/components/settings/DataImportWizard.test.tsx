// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";
import { parseImportDay, parseImportNumber } from "@/lib/imports/values";
import {
  CLIENT_COLUMNS,
  convertToExcelCSV,
  INVOICE_COLUMNS,
  PREPAID_COLUMNS,
  PROJECT_COLUMNS,
  TASK_COLUMNS,
  translateHeader,
} from "@/lib/utils/csv-export";

const {
  previewClients,
  importClients,
  importProjects,
  importTasks,
  importInvoices,
  importPackages,
} = vi.hoisted(() => ({
  previewClients: vi.fn(),
  importClients: vi.fn(),
  importProjects: vi.fn(),
  importTasks: vi.fn(),
  importInvoices: vi.fn(),
  importPackages: vi.fn(),
}));
vi.mock("@/hooks/usePlanGate", () => ({ usePlanGate: () => ({}) }));
vi.mock("@/providers/trpc-provider", () => {
  const mutation = (mutateAsync = vi.fn()) => ({
    useMutation: () => ({ mutateAsync }),
  });
  return {
    trpc: {
      useUtils: () => ({ invalidate: vi.fn() }),
      dataExport: {
        bulkImportClients: mutation(importClients),
        previewBulkClients: mutation(previewClients),
        bulkImportProjects: mutation(importProjects),
        bulkImportTasks: mutation(importTasks),
        bulkImportInvoices: mutation(importInvoices),
        bulkImportPrepaidPackages: mutation(importPackages),
      },
    },
  };
});

import { DataImportWizard } from "./DataImportWizard";

/** A file that is read when the test says so. */
function slowFile(client: string) {
  const file = new File([""], `${client}.csv`);
  let done: (text: string) => void = () => {};
  file.text = () =>
    new Promise<string>((resolve) => {
      done = resolve;
    });
  return { file, finish: () => act(async () => done(`Navn\n${client}`)) };
}

let root: Root;
let messages: Awaited<ReturnType<typeof loadMessages>>;
const onClose = vi.fn();

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  messages = await loadMessages("da");
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  document.documentElement.lang = "";
});

type DataType = Parameters<typeof DataImportWizard>[0]["dataType"];
const render = (file: File, dataType: DataType = "clients", locale = "da") =>
  act(async () =>
    root.render(
      <NextIntlClientProvider locale={locale} messages={messages}>
        <DataImportWizard file={file} dataType={dataType} onClose={onClose} />
      </NextIntlClientProvider>,
    ),
  );

it("shows the file that was chosen last, whichever is read first", async () => {
  const old = slowFile("Gammel Kunde");
  const latest = slowFile("Ny Kunde");
  await render(old.file);
  await render(latest.file);
  await latest.finish();
  await old.finish();

  expect(document.body.textContent).toContain("Ny Kunde");
  expect(document.body.textContent).not.toContain("Gammel Kunde");
});

function textFile(name: string, text: string) {
  const file = new File([""], name);
  file.text = async () => text;
  return file;
}

/** The button that goes on is the last one in the dialog. */
const goOn = () =>
  act(async () =>
    Array.from(document.body.querySelectorAll("button")).at(-1)?.click(),
  );

it("shows rows that cannot be read when the file is checked", async () => {
  previewClients.mockResolvedValue({
    newClients: [{ key: "0", name: "Acme" }],
    existingClients: 0,
    capacity: { limit: 3, active: 0, remaining: 3, upgradeUrl: null },
    errors: ['Uklar: Tallet "1.000"'],
  });
  await render(textFile("k.csv", "Navn;Timepris\nAcme;750\nUklar;1.000"));
  await goOn();

  await vi.waitFor(() =>
    expect(document.body.textContent).toContain('Uklar: Tallet "1.000"'),
  );
});

it("sends a number in a JSON file with its dot as the decimal", async () => {
  importInvoices.mockResolvedValue({ imported: 1, skipped: 0, errors: [] });
  const row = {
    invoiceNumber: 2026.001,
    clientName: "Acme",
    amount: 37.125,
    issueDate: "2026-11-05",
  };
  await render(textFile("f.json", JSON.stringify([row])), "invoices");
  await goOn();

  await vi.waitFor(() => expect(importInvoices).toHaveBeenCalledOnce());
  expect(importInvoices.mock.calls[0][0].entries).toEqual([
    expect.objectContaining({ invoiceNumber: "2026.001", amount: "37.1250" }),
  ]);
});

it("shows a line that does not fit the columns", async () => {
  await render(
    textFile("p.csv", "Titel,Projekt\nMøde,Web\nPris,1000,00"),
    "tasks",
  );
  expect(document.body.textContent).toContain("Linje 3: 3 felter");
  expect(document.body.textContent).toContain("2 rækker totalt");
});

it("lets the user choose a column for a field that is not required", async () => {
  importPackages.mockResolvedValue({ imported: 1, skipped: 0, errors: [] });
  await render(
    textFile(
      "k.csv",
      "Navn;Kunde;Total timer;Timepris;Købsdato;Slut\nKlip;Acme;10;750;2026-11-05;2027-11-05",
    ),
    "prepaidPackages",
  );
  const text = "Disse kolonner importeres ikke: Slut";
  expect(document.body.textContent).toContain(text);
  const select = document.querySelector<HTMLSelectElement>(
    "#mapping-expiryDate",
  );
  if (!select) throw new Error("no field for the expiry date");
  await act(async () => {
    select.value = "Slut";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(document.body.textContent).not.toContain(text);
  await goOn();

  await vi.waitFor(() => expect(importPackages).toHaveBeenCalledOnce());
  expect(importPackages.mock.calls[0][0]).toMatchObject({
    locale: "da",
    entries: [{ expiryDate: "2027-11-05" }],
  });
});

const NUMBERS = [
  "defaultHourlyRate",
  "hourlyRate",
  "fixedPrice",
  "estimatedMinutes",
  "amount",
  "totalHours",
  "usedHours",
];
const DATES = [
  "deadline",
  "issueDate",
  "dueDate",
  "paidDate",
  "purchaseDate",
  "expiryDate",
];

/** What each import must get back from our own export. */
const EXPORTS = [
  {
    type: "clients",
    columns: CLIENT_COLUMNS,
    send: importClients,
    row: {
      name: "Acme",
      email: "a@example.test",
      phone: "+45 12 34 56 78",
      company: "Acme ApS",
      cvrNumber: "12345678",
      address: "Vej 1; 2. sal",
      city: "Aarhus",
      postalCode: "8000",
      defaultHourlyRate: 750.5,
    },
  },
  {
    type: "projects",
    columns: PROJECT_COLUMNS,
    send: importProjects,
    row: {
      name: "Web",
      clientName: "Acme",
      status: "completed",
      hourlyRate: 750,
      fixedPrice: 12000,
    },
  },
  {
    type: "tasks",
    columns: TASK_COLUMNS,
    send: importTasks,
    row: {
      title: "- Ring",
      description: "Linje 1\nLinje 2; mere",
      projectName: "Web",
      clientName: "Acme",
      status: "done",
      priority: "high",
      deadline: "2026-11-05",
      estimatedMinutes: 90,
    },
  },
  {
    type: "invoices",
    columns: INVOICE_COLUMNS,
    send: importInvoices,
    row: {
      invoiceNumber: "2001",
      clientName: "Acme",
      issueDate: "2026-11-05",
      dueDate: "2026-11-19",
      amount: 1000,
      status: "paid",
      paidDate: "2026-12-06",
    },
  },
  {
    type: "prepaidPackages",
    columns: PREPAID_COLUMNS,
    send: importPackages,
    row: {
      name: "Klip",
      clientName: "Acme",
      totalHours: 10,
      usedHours: 6,
      hourlyRate: 1000,
      purchaseDate: "2026-11-05",
      expiryDate: "2027-11-05",
    },
  },
] as const;

describe.each(["da", "en", "de", "es"] as const)(
  "our own export in %s",
  (locale) => {
    it.each(EXPORTS)(
      "loses nothing of $type",
      async ({ type, columns, send, row }) => {
        document.documentElement.lang = locale;
        messages = await loadMessages(locale);
        previewClients.mockResolvedValue({
          newClients: [],
          existingClients: 0,
          capacity: {
            limit: null,
            active: 0,
            remaining: null,
            upgradeUrl: null,
          },
        });
        send.mockResolvedValue({ imported: 1, skipped: 0, errors: [] });

        await render(
          textFile("e.csv", convertToExcelCSV([row], columns)),
          type,
          locale,
        );
        const unused = columns
          .filter((column) => !(column.key in row))
          .map((column) => translateHeader(column.header));
        if (unused.length > 0)
          expect(document.body.textContent).toContain(`: ${unused.join(", ")}`);
        await goOn();

        await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
        const [entry] = send.mock.calls[0][0].entries;
        const read = Object.keys(row).map((key) => [
          key,
          NUMBERS.includes(key)
            ? Number(parseImportNumber(entry[key]))
            : DATES.includes(key)
              ? parseImportDay(entry[key], locale)
              : entry[key],
        ]);
        expect(Object.fromEntries(read)).toEqual(row);
      },
    );
  },
);
