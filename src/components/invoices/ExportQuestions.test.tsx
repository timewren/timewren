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

const show = (onlyWithoutLink: boolean) =>
  render({
    supplyType: { suggested: null, onlyWithoutLink },
    creditNote: { originalNumber: "F-1", originalExported: true },
  });

async function render(question: object) {
  questions.mockReturnValue({
    data: [
      {
        invoiceId: NOTE,
        invoiceNumber: "K-1",
        earlierAttemptId: null,
        supplyType: null,
        creditNote: null,
        ...question,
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

it("must be told again that the draft is not there after another attempt", async () => {
  const box = () =>
    host.querySelector<HTMLInputElement>('input[type="checkbox"]');
  await render({ earlierAttemptId: "attempt-1" });
  // A booked invoice is not a draft, so a question about drafts is not enough.
  expect(host.textContent).toContain("hverken som kladde eller bogført");
  // The export looks for the draft itself, so the answer is not required.
  expect(state.ready).toBe(true);
  expect(state.answersFor(NOTE).checkedAttemptId).toBeUndefined();

  await act(async () => box()?.click());
  expect(state.answersFor(NOTE).checkedAttemptId).toBe("attempt-1");

  await render({ earlierAttemptId: "attempt-2" });
  expect(box()?.checked).toBe(false);
  expect(state.answersFor(NOTE).checkedAttemptId).toBeUndefined();
});
