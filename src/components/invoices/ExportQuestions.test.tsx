// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";
import { ExportQuestions, useExportQuestions } from "./ExportQuestions";

const { questions } = vi.hoisted(() => ({ questions: vi.fn() }));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: { accountingVat: { questions: { useQuery: questions } } },
}));

const NOTE = "note-1";
let root: Root;
let host: HTMLElement;
let state: ReturnType<typeof useExportQuestions>;

function Dialog() {
  state = useExportQuestions("billy", [NOTE]);
  return <ExportQuestions state={state} />;
}

async function show(onlyWithoutLink: boolean) {
  questions.mockReturnValue({
    data: [
      {
        invoiceId: NOTE,
        invoiceNumber: "K-1",
        supplyType: { suggested: null, onlyWithoutLink },
        creditNote: { originalNumber: "F-1", originalExported: true },
      },
    ],
    isLoading: false,
    isError: false,
  });
  const messages = await loadMessages("da");
  await act(async () =>
    root.render(
      <NextIntlClientProvider locale="da" messages={messages}>
        <Dialog />
      </NextIntlClientProvider>,
    ),
  );
}

const radios = () =>
  host.querySelectorAll<HTMLInputElement>('input[type="radio"]');

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("asks about a linked credit note's sale only when it goes without the link", async () => {
  await show(true);
  expect(radios()).toHaveLength(0);
  expect(state.ready).toBe(true);

  const unlinked = host.querySelector<HTMLInputElement>(
    'input[type="checkbox"]',
  );
  await act(async () => unlinked?.click());
  expect(radios()).toHaveLength(2);
  expect(state.ready).toBe(false);

  await act(async () => radios()[1].click());
  expect(state.ready).toBe(true);
  expect(state.answersFor(NOTE)).toEqual({
    supplyType: "goods",
    allowUnlinkedCreditNote: true,
  });
});

it("asks at once when the answer is needed", async () => {
  await show(false);
  expect(radios()).toHaveLength(2);
  expect(state.ready).toBe(false);
});
