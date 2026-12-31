// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";

vi.mock("@/hooks/usePlanGate", () => ({ usePlanGate: () => ({}) }));
vi.mock("@/providers/trpc-provider", () => {
  const mutation = { useMutation: () => ({ mutateAsync: vi.fn() }) };
  return {
    trpc: {
      useUtils: () => ({}),
      dataExport: {
        bulkImportClients: mutation,
        previewBulkClients: mutation,
        bulkImportProjects: mutation,
        bulkImportTasks: mutation,
        bulkImportInvoices: mutation,
        bulkImportPrepaidPackages: mutation,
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
});

const render = (file: File) =>
  act(async () =>
    root.render(
      <NextIntlClientProvider locale="da" messages={messages}>
        <DataImportWizard file={file} dataType="clients" onClose={onClose} />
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
