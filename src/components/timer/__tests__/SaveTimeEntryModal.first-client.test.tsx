// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";

// Kundelisten styres pr. test; alle andre forespørgsler svarer tomt.
let clientList: Array<{ id: string; name: string; isArchived: boolean }> = [];
vi.mock("@/providers/trpc-provider", () => {
  const make = (path: string[]): object =>
    new Proxy(() => {}, {
      get: (_t, prop: string) => {
        if (prop === "useQuery") {
          return () => ({
            data: path.join(".") === "clients.list" ? clientList : undefined,
            isLoading: false,
            isError: false,
          });
        }
        if (prop === "useMutation") {
          return () => ({ mutateAsync: vi.fn(), isPending: false });
        }
        return make([...path, prop]);
      },
    });
  return { trpc: make([]) };
});

vi.mock("@/hooks/useModules", () => ({
  useModules: () => ({ isEnabled: () => true, isPlaceholder: false }),
}));

vi.mock("@/hooks/useClientProjectSelection", () => ({
  useClientProjectSelection: () => ({
    autoSelectedProjectId: null,
    projects: [],
    isLoading: false,
  }),
}));

const { SaveTimeEntryModal } = await import("../SaveTimeEntryModal");
const messages = await loadMessages("da");

describe("SaveTimeEntryModal: første timer uden kunder", () => {
  let container: HTMLElement;
  let root: Root;

  beforeEach(() => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function render() {
    const onSave = vi.fn(async () => {});
    act(() =>
      root.render(
        <NextIntlClientProvider locale="da" messages={messages}>
          {createElement(SaveTimeEntryModal, {
            isOpen: true,
            onClose: () => {},
            onSave,
            hours: 0.5,
            description: "Skitser",
            projectId: null,
            clientId: null,
            isSaving: false,
          })}
        </NextIntlClientProvider>,
      ),
    );
    const done = document.body.querySelector<HTMLButtonElement>(
      '[data-testid="save-entry-done"]',
    );
    return { done, onSave };
  }

  it("kan gemme som intern tid og forklarer, at kunden kan oprettes i feltet", async () => {
    clientList = [];
    const { done, onSave } = render();
    expect(done?.disabled).toBe(false);
    // Portal til body: inde i den sticky topbjælke lå den svævende
    // timerknap over "Færdig" på mobil
    expect(container.contains(done ?? null)).toBe(false);
    expect(document.body.textContent).toContain("Hvem var det til? (valgfrit)");
    expect(document.body.textContent).toContain("Skriv kundens navn");
    await act(async () => done?.click());
    expect(onSave).toHaveBeenCalled();
  });

  it("kræver stadig et valg, når brugeren allerede har kunder", () => {
    clientList = [{ id: "k1", name: "Acme", isArchived: false }];
    const { done } = render();
    expect(done?.disabled).toBe(true);
    expect(document.body.textContent).not.toContain("(valgfrit)");
  });

  it("tæller ikke arkiverede kunder som eksisterende kunder", () => {
    clientList = [{ id: "k1", name: "Gammel", isArchived: true }];
    const { done } = render();
    expect(done?.disabled).toBe(false);
  });
});
