// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";

const state = vi.hoisted(() => ({
  preview: null as unknown,
  start: vi.fn(),
}));
vi.mock("@/providers/trpc-provider", () => {
  const mutation =
    (data: unknown) =>
    ({ onSuccess }: { onSuccess: (data: unknown) => void }) => ({
      mutate: () => onSuccess(data),
      isPending: false,
    });
  return {
    trpc: {
      useUtils: () => ({}),
      imports: {
        testConnection: {
          useMutation: mutation({
            organization: { name: "Org", vatNumber: null },
          }),
        },
        createPreview: { useMutation: mutation({ importId: "i" }) },
        getPreview: {
          useQuery: () => ({ data: state.preview, isLoading: false }),
        },
        startImport: {
          useMutation: () => ({ mutate: state.start, isPending: false }),
        },
      },
    },
  };
});

import TimeOpsImportPage from "./page";

let container: HTMLDivElement;
let root: Root;
const button = (text: string) =>
  [...container.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === text,
  );
const click = (el: HTMLElement | undefined) => act(async () => el?.click());

/** Two new clients, and `existing` clients that are merged. */
async function openPreview(options: {
  remaining: number;
  entryCount: number;
  existing?: number;
  locale?: "da" | "en";
}) {
  const { remaining, entryCount, existing = 0, locale = "da" } = options;
  const client = (sourceId: string, conflict: unknown) => ({
    sourceId,
    name: `Kunde ${sourceId}`,
    vatNumber: null,
    defaultRate: null,
    conflict,
  });
  state.preview = {
    previewData: {
      clients: [
        client("1", null),
        client("2", null),
        ...Array.from({ length: existing }, (_, i) =>
          client(`g${i}`, { existingClientId: "x", existingName: "Gammel" }),
        ),
      ],
      projects: [],
      tags: [],
      entryCount,
      dateRange: null,
    },
    capacity: { limit: 3, active: 3 - remaining, remaining, upgradeUrl: null },
  };
  const messages = await loadMessages(locale);
  await act(async () =>
    root.render(
      <NextIntlClientProvider locale={locale} messages={messages}>
        <TimeOpsImportPage />
      </NextIntlClientProvider>,
    ),
  );
  const key = container.querySelector(
    'input[type="password"]',
  ) as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(key, "k");
    key.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const [connect, next] = [...container.querySelectorAll("button")].slice(-2);
  await click(connect);
  await click(next);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.start.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("a full account can import time without a project", async () => {
  await openPreview({ remaining: 0, entryCount: 5 });
  expect(container.textContent).toContain(
    "Alle nye kunder bliver udeladt med deres projekter og tid.",
  );
  expect(container.textContent).toContain(
    "Tid uden projekt i TimeOps kommer altid med.",
  );
  expect(container.textContent).not.toContain("Filen kan ikke importeres nu");
  await click(button("Start import"));
  expect(state.start).toHaveBeenCalledWith({
    importId: "i",
    conflictResolutions: {
      clients: { "1": "omit", "2": "omit" },
      projects: {},
    },
  });
});

it("says the same in English", async () => {
  await openPreview({ remaining: 0, entryCount: 5, locale: "en" });
  expect(container.textContent).toContain(
    "All new clients are left out, with their projects and time.",
  );
  expect(container.textContent).toContain(
    "Time without a project in TimeOps is always included.",
  );
});

it("lets the user leave out every client when there is room for some", async () => {
  await openPreview({ remaining: 1, entryCount: 5 });
  expect(container.textContent).toContain("Alle nye kunder bliver udeladt");
  expect(container.textContent).not.toContain("Vælg mindst én kunde");
  expect(button("Start import")?.disabled).toBe(false);

  await click(
    container.querySelector('input[type="checkbox"]') as HTMLInputElement,
  );
  expect(container.textContent).not.toContain("Alle nye kunder bliver udeladt");
  expect(container.textContent).toContain("Tid uden projekt i TimeOps");
});

it("still needs a client when TimeOps has no time at all", async () => {
  await openPreview({ remaining: 0, entryCount: 0 });
  expect(container.textContent).toContain("Filen kan ikke importeres nu");
  expect(container.textContent).not.toContain("Tid uden projekt");
  expect(button("Start import")?.disabled).toBe(true);
});

it("mentions both existing clients and time without a project", async () => {
  await openPreview({ remaining: 0, entryCount: 5, existing: 1 });
  await click(button("Næste"));
  expect(container.textContent).toContain("dine nuværende kunder");
  expect(container.textContent).toContain("Tid uden projekt i TimeOps");
  expect(button("Fortsæt til import")?.disabled).toBe(false);
});
