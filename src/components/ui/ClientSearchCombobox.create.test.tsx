// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientSearchCombobox } from "./ClientSearchCombobox";

// Ny bruger uden kunder: kunden skal kunne oprettes i selve feltet, ellers
// er første tidsregistrering en blindgyde.
describe("ClientSearchCombobox: opret kunde fra søgefeltet", () => {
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

  function render(
    clients: Array<{ id: string; name: string }>,
    onCreate?: (name: string) => Promise<string | null>,
  ) {
    const onChange = vi.fn();
    act(() =>
      root.render(
        <ClientSearchCombobox
          clients={clients}
          value=""
          onChange={onChange}
          onCreate={onCreate}
        />,
      ),
    );
    act(() => container.querySelector<HTMLButtonElement>("button")?.click());
    return onChange;
  }

  function type(text: string) {
    const input = container.querySelector<HTMLInputElement>(
      'input[role="searchbox"]',
    );
    if (!input) throw new Error("search field missing");
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    act(() => {
      setter?.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    return input;
  }

  const createOption = () =>
    [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(
      (b) => b.textContent?.includes("Opret kunden"),
    );

  it("opretter kunden ved klik og vælger den nye kunde", async () => {
    const onCreate = vi.fn(async () => "ny-kunde");
    const onChange = render([], onCreate);
    type("  Bager Hansen ");
    const option = createOption();
    expect(option?.textContent).toContain("“Bager Hansen”");
    await act(async () => option?.click());
    expect(onCreate).toHaveBeenCalledWith("Bager Hansen");
    expect(onChange).toHaveBeenCalledWith("ny-kunde");
  });

  it("opretter med Enter, når intet andet matcher", async () => {
    const onCreate = vi.fn(async () => "ny-kunde");
    const onChange = render([{ id: "a", name: "Acme" }], onCreate);
    const input = type("Bager");
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(onCreate).toHaveBeenCalledWith("Bager");
    expect(onChange).toHaveBeenCalledWith("ny-kunde");
  });

  it("vælger den eksisterende kunde med Enter i stedet for at oprette en ny", async () => {
    const onCreate = vi.fn(async () => "ny-kunde");
    const onChange = render([{ id: "a", name: "Acme" }], onCreate);
    const input = type("acm");
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(onCreate).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledWith("a");
  });

  it("tilbyder ikke en dublet, et for kort navn eller oprettelse uden onCreate", () => {
    render(
      [{ id: "a", name: "Acme" }],
      vi.fn(async () => "x"),
    );
    type("ACME ");
    expect(createOption()).toBeUndefined();
    type("B");
    expect(createOption()).toBeUndefined();

    act(() => root.unmount());
    root = createRoot(container);
    render([]);
    type("Bager Hansen");
    expect(createOption()).toBeUndefined();
  });

  it("beholder valget uændret, når oprettelsen fejler", async () => {
    const onCreate = vi.fn(async () => null);
    const onChange = render([], onCreate);
    type("Bager Hansen");
    await act(async () => createOption()?.click());
    expect(onCreate).toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(createOption()).toBeDefined();
  });
});
