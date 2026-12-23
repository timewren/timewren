// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DialogPanel } from "./DialogPanel";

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

const onClose = vi.fn();
function Page({ closeOnEscape }: { closeOnEscape?: boolean }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  return (
    <>
      <button type="button" id="opener" onClick={() => setOpen(true)}>
        Åbn
      </button>
      {open && (
        <DialogPanel
          labelledBy="t"
          closeOnEscape={closeOnEscape}
          onClose={() => {
            onClose();
            setOpen(false);
          }}
        >
          <h2 id="t">Tilføj timer</h2>
          <button type="button" disabled>
            Låst
          </button>
          <input
            id="first"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <button type="button" id="last">
            Gem
          </button>
          <button type="button" disabled>
            Låst
          </button>
        </DialogPanel>
      )}
    </>
  );
}

const byId = (id: string) => document.getElementById(id) as HTMLElement;
const press = (key: string, shiftKey = false) =>
  act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        shiftKey,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
async function open(closeOnEscape?: boolean) {
  onClose.mockClear();
  await act(async () => root.render(<Page closeOnEscape={closeOnEscape} />));
  byId("opener").focus();
  await act(async () => byId("opener").click());
}

it("announces itself with its heading and focuses the first enabled control", async () => {
  await open();
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.getAttribute("aria-modal")).toBe("true");
  expect(byId(dialog?.getAttribute("aria-labelledby") ?? "").textContent).toBe(
    "Tilføj timer",
  );
  expect(document.activeElement).toBe(byId("first"));
});

it("keeps Tab inside, also when the last control is disabled", async () => {
  await open();
  await press("Tab", true);
  expect(document.activeElement).toBe(byId("last"));
  await press("Tab");
  expect(document.activeElement).toBe(byId("first"));
});

it("closes on Escape and returns focus to the opener", async () => {
  await open();
  await press("Escape");
  expect(onClose).toHaveBeenCalledOnce();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(byId("opener"));
});

it("stays open on Escape while closing is not allowed", async () => {
  await open(false);
  await press("Escape");
  expect(onClose).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
});
