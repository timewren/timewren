// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";

const created = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock("@/hooks/useInlineClientCreate", () => ({
  MIN_CLIENT_NAME_LENGTH: 2,
  useInlineClientCreate: () => ({
    createClient: created.createClient,
    isCreating: false,
  }),
}));

const { ClientProjectSelectModal } = await import("../ProjectSelectModal");
const messages = await loadMessages("da");

// Timerbjælkens kunde/projekt-vælger: med en tom kundeliste var der før kun
// teksten "Opret en kunde først", og fokus lå på luk-knappen.
describe("ClientProjectSelectModal: ny kunde fra søgefeltet", () => {
  let host: HTMLElement;
  let root: Root;
  const onSelectClientOnly = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    created.createClient.mockReset().mockResolvedValue("k-ny");
    onSelectClientOnly.mockReset();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function render(clients: Array<{ id: string; name: string }>) {
    act(() =>
      root.render(
        <NextIntlClientProvider locale="da" messages={messages}>
          <ClientProjectSelectModal
            isOpen
            onClose={() => {}}
            onSelectProject={() => {}}
            onSelectClientOnly={onSelectClientOnly}
            clients={clients}
            projects={[]}
            selectedProjectId={null}
            selectedClientId={null}
          />
        </NextIntlClientProvider>,
      ),
    );
    act(() => {
      vi.advanceTimersByTime(60);
    });
    const input =
      document.body.querySelector<HTMLInputElement>('input[type="text"]');
    if (!input) throw new Error("search field missing");
    return input;
  }

  function type(input: HTMLInputElement, text: string) {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    act(() => {
      setter?.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it("giver søgefeltet fokus, så brugeren kan skrive med det samme", () => {
    const input = render([]);
    expect(document.activeElement).toBe(input);
  });

  it("opretter kunden med Enter og vælger den", async () => {
    const input = render([]);
    type(input, "Bager Hansen");
    expect(document.body.textContent).toContain("Opret kunden “Bager Hansen”");
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(created.createClient).toHaveBeenCalledWith("Bager Hansen");
    expect(onSelectClientOnly).toHaveBeenCalledWith("k-ny");
  });

  it("opretter ikke med Enter, når søgningen matcher en kunde", async () => {
    const input = render([{ id: "k1", name: "Bager Hansen ApS" }]);
    type(input, "Bager");
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(created.createClient).not.toHaveBeenCalled();
  });
});
