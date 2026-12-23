// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./use-ui-text", () => ({ useUiText: () => (key: string) => key }));

const { Modal } = await import("./Modal");

/**
 * Forælderen ejer teksten og sender en ny inline onClose ved hvert tastetryk,
 * som de fleste kaldere gør. Fokus må kun flyttes, når dialogen åbner og lukker.
 */
describe("Modal: fokus", () => {
  let host: HTMLElement;
  let opener: HTMLButtonElement;
  let root: Root;
  const closed = vi.fn();

  function Parent({ autoFocus = false }: { autoFocus?: boolean }) {
    const [isOpen, setIsOpen] = useState(false);
    const [text, setText] = useState("");
    return (
      <>
        <button type="button" id="opener" onClick={() => setIsOpen(true)}>
          open
        </button>
        <Modal
          isOpen={isOpen}
          onClose={() => {
            closed(text);
            setIsOpen(false);
          }}
          title="Dialog"
        >
          <input
            id="field"
            // biome-ignore lint/a11y/noAutofocus: testen dækker netop et felt med autoFocus
            autoFocus={autoFocus}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <button type="button" id="last-enabled">
            ok
          </button>
          <button type="button" disabled>
            locked
          </button>
        </Modal>
      </>
    );
  }

  const field = () => document.querySelector("#field") as HTMLInputElement;

  function open(autoFocus = false) {
    act(() => root.render(<Parent autoFocus={autoFocus} />));
    opener = document.querySelector("#opener") as HTMLButtonElement;
    opener.focus();
    act(() => opener.click());
  }

  /** Hvert tegn går til det element, der har fokus, som rigtige tastetryk. */
  function type(text: string) {
    for (const char of text) {
      const target = document.activeElement;
      if (!(target instanceof HTMLInputElement)) continue;
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )?.set;
        setter?.call(target, target.value + char);
        target.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
  }

  function press(key: string, target: EventTarget = document) {
    act(() => {
      target.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
    });
  }

  beforeEach(() => {
    (
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    closed.mockReset();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("beholder fokus og hele teksten, mens forælderen tegnes om", () => {
    open();
    field().focus();
    type("kollega@example.com");
    expect(field().value).toBe("kollega@example.com");
    expect(document.activeElement).toBe(field());
  });

  it("Escape kalder den nyeste onClose én gang, og åbneren får fokus igen", () => {
    open();
    field().focus();
    type("abc");
    expect(document.body.style.overflow).toBe("hidden");
    press("Escape");
    expect(closed.mock.calls).toEqual([["abc"]]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(document.body.style.overflow).not.toBe("hidden");
  });

  it("flytter ikke fokus fra et felt, der allerede har det ved åbning", () => {
    open(true);
    expect(document.activeElement).toBe(field());
  });

  it("Tab springer låste knapper over og bliver i dialogen", () => {
    open();
    const last = document.querySelector("#last-enabled") as HTMLButtonElement;
    last.focus();
    press("Tab", last);
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "modal.close",
    );
  });
});
