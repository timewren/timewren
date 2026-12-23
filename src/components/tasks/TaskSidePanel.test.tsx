// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  remove: vi.fn(),
  task: {
    id: "task",
    title: "Opgave",
    status: "todo",
    priority: "medium",
    subtasks: [{ id: "sub", title: "Del", status: "todo" }],
  },
}));

vi.mock("next-intl", () => ({
  useLocale: () => "da",
  useTranslations: () => (key: string) => key,
}));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("sonner", () => ({ toast: vi.fn() }));
vi.mock("@/components/ui/use-ui-text", () => ({
  useUiText: () => (key: string) => key,
}));
vi.mock("@/hooks/useModules", () => ({
  useModules: () => ({ isEnabled: () => false, isPlaceholder: false }),
}));
vi.mock("@/hooks/useProjectListSummary", () => ({
  useProjectListSummary: () => ({ data: [] }),
}));
vi.mock("@/stores/timerStore", () => ({
  useTimerStore: () => ({ isRunning: false, taskId: null }),
}));
vi.mock("@/providers/trpc-provider", () => {
  const mutation = { useMutation: () => ({ mutate: vi.fn() }) };
  const query = (data?: unknown) => ({ useQuery: () => ({ data }) });
  return {
    trpc: {
      useUtils: () => ({}),
      tasks: {
        getById: query(mocks.task),
        create: mutation,
        update: mutation,
        move: mutation,
        setAssignee: mutation,
        delete: { useMutation: () => ({ mutate: mocks.remove }) },
      },
      time: { list: query() },
      clients: { list: query([]) },
      taskStatuses: { listForContext: query([]) },
      organization: { getMembers: query([]) },
    },
  };
});

const { TaskSidePanel } = await import("./TaskSidePanel");

let root: Root;
const onClose = vi.fn();

const button = (text: string) =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent === text || b.getAttribute("aria-label") === text,
  );
const click = (text: string) => act(async () => button(text)?.click());
const pressEscape = () =>
  act(async () => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", cancelable: true }),
    );
  });

beforeEach(async () => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root.render(<TaskSidePanel taskId="task" onClose={onClose} />),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

describe("TaskSidePanel: the delete dialog on top of the panel", () => {
  it("stays open through both steps", async () => {
    await click("subtasks.deleteLabel");
    await click("deleteDialog.continue");
    expect(button("deleteDialog.confirm")).toBeDefined();
    expect(onClose).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("closes only the dialog on Escape, then the panel", async () => {
    await click("subtasks.deleteLabel");
    await pressEscape();
    expect(button("deleteDialog.continue")).toBeUndefined();
    expect(onClose).not.toHaveBeenCalled();
    await pressEscape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes only the dialog on Escape after the page has drawn again", async () => {
    await click("subtasks.deleteLabel");
    // A new onClose registers the panel's listener after the dialog's
    const inlineClose = vi.fn();
    await act(async () =>
      root.render(<TaskSidePanel taskId="task" onClose={inlineClose} />),
    );
    // In a browser the dialog is gone before the panel's listener runs
    document.addEventListener(
      "keydown",
      () =>
        document
          .querySelector('[aria-modal="true"]')
          ?.removeAttribute("aria-modal"),
      { once: true, capture: true },
    );
    await pressEscape();
    expect(inlineClose).not.toHaveBeenCalled();
  });

  it("still closes on a click on the backdrop", async () => {
    await act(async () =>
      document.querySelector<HTMLElement>('[role="presentation"]')?.click(),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
