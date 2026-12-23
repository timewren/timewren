// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MoreMenu } from "./MoreMenu";

let container: HTMLElement;
let root: Root;
const edit = vi.fn();
const copy = vi.fn();
beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() =>
    root.render(
      <MoreMenu
        label="Flere handlinger"
        items={[
          { key: "edit", label: "Rediger", onSelect: edit },
          { key: "copy", label: "Dupliker", onSelect: copy, disabled: true },
          { key: "report", label: "Belægning", href: "/dashboard/reports" },
        ]}
      />,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const trigger = () => container.querySelector("button") as HTMLButtonElement;
const items = () => [
  ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
];
const press = (key: string) =>
  act(() => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });

it("opens on the first item and moves with the arrow keys", () => {
  expect(items()).toHaveLength(0);
  act(() => trigger().click());
  expect(trigger().getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(items()[0]);
  press("ArrowDown");
  expect(document.activeElement).toBe(items()[1]);
  press("End");
  expect(document.activeElement).toBe(items()[2]);
  press("ArrowDown");
  expect(document.activeElement).toBe(items()[0]);
});

it("closes on Escape and gives focus back to the button", () => {
  act(() => trigger().click());
  press("Escape");
  expect(items()).toHaveLength(0);
  expect(document.activeElement).toBe(trigger());
});

it("runs an action once and ignores a disabled one", () => {
  act(() => trigger().click());
  act(() => items()[1].click());
  expect(copy).not.toHaveBeenCalled();
  act(() => items()[0].click());
  expect(edit).toHaveBeenCalledOnce();
  expect(items()).toHaveLength(0);
});

it("closes on a press outside the menu", () => {
  act(() => trigger().click());
  act(() => {
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  });
  expect(items()).toHaveLength(0);
});
