// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ remove: vi.fn() }));

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("@/components/ui/use-ui-text", () => ({
  useUiText: () => (key: string) => key,
}));
vi.mock("sonner", () => ({ toast: vi.fn() }));
vi.mock("@/providers/trpc-provider", () => {
  const mutation = { useMutation: () => ({ mutate: vi.fn() }) };
  return {
    trpc: {
      useUtils: () => ({}),
      tasks: {
        create: mutation,
        update: mutation,
        delete: {
          useMutation: () => ({ mutate: mocks.remove, isPending: false }),
        },
      },
    },
  };
});

const { DeleteTaskDialog, SECOND_STEP_DELAY_MS } = await import(
  "./DeleteTaskDialog"
);
const { SubtasksSection } = await import("./SubtasksSection");

let root: Root;

async function render(node: React.ReactNode) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(node));
}

const button = (text: string) =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent === text || b.getAttribute("aria-label") === text,
  );
const click = (text: string) => act(async () => button(text)?.click());
const waitForSecondStep = () =>
  act(async () => vi.advanceTimersByTime(SECOND_STEP_DELAY_MS));

beforeEach(() => {
  vi.useFakeTimers();
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.remove.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
});

function Page() {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setIsOpen(true)}>
        open
      </button>
      <DeleteTaskDialog
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        onConfirm={mocks.remove}
        title="Slet opgave"
        description="Er du sikker?"
      />
    </>
  );
}

describe("DeleteTaskDialog", () => {
  it("deletes only after both steps", async () => {
    await render(<Page />);
    await click("open");
    expect(document.body.textContent).toContain("Er du sikker?");
    expect(button("deleteDialog.confirm")).toBeUndefined();

    await click("deleteDialog.continue");
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("deleteDialog.description");

    await waitForSecondStep();
    await click("deleteDialog.confirm");
    expect(mocks.remove).toHaveBeenCalledTimes(1);
  });

  it("does not let a double click go through both steps", async () => {
    await render(<Page />);
    await click("open");
    await click("deleteDialog.continue");
    await click("deleteDialog.confirm");
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("moves focus to Cancel in the second step and names the dialog", async () => {
    await render(<Page />);
    await click("open");
    button("deleteDialog.continue")?.focus();
    await click("deleteDialog.continue");

    expect(document.activeElement).toBe(button("modal.cancel"));
    const dialog = document.querySelector('[role="dialog"]');
    const text = (attr: string) =>
      document.getElementById(dialog?.getAttribute(attr) ?? "")?.textContent;
    expect(text("aria-labelledby")).toBe("deleteDialog.title");
    expect(text("aria-describedby")).toBe("deleteDialog.description");
  });

  it("starts over after Cancel or Escape in the second step", async () => {
    await render(<Page />);
    for (const leave of [
      () => click("modal.cancel"),
      () =>
        act(async () => {
          document.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape" }),
          );
        }),
    ]) {
      await click("open");
      await click("deleteDialog.continue");
      await leave();
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      await click("open");
      expect(button("deleteDialog.continue")).toBeDefined();
      await click("modal.cancel");
    }
    expect(mocks.remove).not.toHaveBeenCalled();
  });
});

describe("SubtasksSection", () => {
  it("deletes a subtask only after both steps", async () => {
    await render(
      <SubtasksSection
        taskId="task"
        subtasks={[{ id: "sub", title: "Del", status: "todo" }]}
      />,
    );
    await click("subtasks.deleteLabel");
    await click("deleteDialog.continue");
    expect(mocks.remove).not.toHaveBeenCalled();

    await waitForSecondStep();
    await click("deleteDialog.confirm");
    expect(mocks.remove).toHaveBeenCalledWith({ id: "sub" });
  });
});
