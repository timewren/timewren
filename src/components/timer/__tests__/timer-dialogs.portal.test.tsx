// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";

vi.mock("@/providers/trpc-provider", () => {
  const make = (path: string[]): object =>
    new Proxy(() => {}, {
      get: (_t, prop: string) => {
        if (prop === "useQuery")
          return () => ({ data: undefined, isLoading: false, isError: false });
        if (prop === "useMutation")
          return () => ({
            mutate: vi.fn(),
            mutateAsync: vi.fn(),
            isPending: false,
          });
        if (prop === "useUtils") return () => make([]);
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

const { AddTimeModal } = await import("../AddTimeModal");
const { CreateTemplateModal } = await import("../CreateTemplateModal");
const { ClientProjectSelectModal } = await import("../ProjectSelectModal");
const { QuickActionsDropdown } = await import("../QuickActionsDropdown");
const { RecentTasksModal } = await import("../RecentTasksModal");
const { SaveTimeEntryModal } = await import("../SaveTimeEntryModal");
const messages = await loadMessages("da");

type State = { isOpen: boolean; onClose: () => void };
const noop = () => {};
const recentTasks = [
  {
    projectId: null,
    clientId: null,
    description: "Logo",
    projectName: null,
    clientName: null,
    lastUsed: new Date(0),
  },
];

const dialogs: Record<string, (state: State) => ReactElement> = {
  AddTimeModal: (s) => <AddTimeModal {...s} onAddTime={noop} />,
  CreateTemplateModal: (s) => <CreateTemplateModal {...s} />,
  ClientProjectSelectModal: (s) => (
    <ClientProjectSelectModal
      {...s}
      onSelectProject={noop}
      onSelectClientOnly={noop}
      clients={[]}
      projects={[]}
      selectedProjectId={null}
      selectedClientId={null}
    />
  ),
  QuickActionsDropdown: (s) => (
    <QuickActionsDropdown {...s} onStartTimer={noop} onCreateTemplate={noop} />
  ),
  RecentTasksModal: (s) => (
    <RecentTasksModal {...s} onSelectTask={noop} tasks={recentTasks} />
  ),
  SaveTimeEntryModal: (s) => (
    <SaveTimeEntryModal
      {...s}
      onSave={async () => {}}
      hours={1}
      isSaving={false}
      description=""
      projectId={null}
      clientId={null}
      onProjectChange={noop}
    />
  ),
};

let host: HTMLElement;
let root: Root;
const onClose = vi.fn();

const show = (dialog: ReactElement) =>
  act(() =>
    root.render(
      <NextIntlClientProvider locale="da" messages={messages}>
        {dialog}
      </NextIntlClientProvider>,
    ),
  );
const shown = () => document.querySelector('[role="dialog"]') as HTMLElement;

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  onClose.mockReset();
  host = document.createElement("div");
  host.className = "sticky z-10";
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

/**
 * Topbjælken er sticky med eget z-lag. Dialoger, der tegnes inde i den, kan
 * dækkes af sidens egne sticky overskrifter, så de skal ligge direkte i body.
 */
describe.each(Object.entries(dialogs))("%s", (_name, dialog) => {
  const render = (isOpen: boolean, close: () => void = onClose) =>
    show(dialog({ isOpen, onClose: close }));

  it("tegnes i body, uden for topbjælkens lag", () => {
    render(true);
    expect(shown().parentElement).toBe(document.body);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });

  it("lukker på klik udenfor, men ikke på klik i dialogen", () => {
    render(true);
    act(() => (shown().firstElementChild as HTMLElement).click());
    expect(onClose).not.toHaveBeenCalled();
    act(() => shown().click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("en ny onClose fra forælderen (timeren tegnes hvert sekund) flytter ikke fokus", () => {
    render(true);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    const buttons = shown().querySelectorAll<HTMLElement>(
      "button:not([disabled])",
    );
    const chosen = buttons[buttons.length - 1];
    chosen.focus();
    const newest = vi.fn();
    render(true, newest);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(document.activeElement).toBe(chosen);

    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(newest).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });
});

it("RecentTasksModal: en genhentning med ens rækker flytter ikke fokus", () => {
  const withFreshRows = () => (
    <RecentTasksModal
      isOpen
      onClose={onClose}
      onSelectTask={noop}
      tasks={recentTasks.map((task) => ({ ...task }))}
    />
  );
  show(withFreshRows());
  act(() => {
    vi.advanceTimersByTime(100);
  });
  const buttons = shown().querySelectorAll<HTMLElement>("button");
  const task = buttons[buttons.length - 1];
  task.focus();
  show(withFreshRows());
  act(() => {
    vi.advanceTimersByTime(100);
  });
  expect(document.activeElement).toBe(task);
});

it("SaveTimeEntryModal: Escape lukker ikke, mens der gemmes", () => {
  const saveDialog = (isSaving: boolean) => (
    <SaveTimeEntryModal
      isOpen
      onClose={onClose}
      onSave={async () => {}}
      hours={1}
      isSaving={isSaving}
      description=""
      projectId={null}
      clientId={null}
      onProjectChange={noop}
    />
  );
  const pressEscape = () =>
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
  show(saveDialog(false));
  show(saveDialog(true));
  pressEscape();
  expect(onClose).not.toHaveBeenCalled();
  show(saveDialog(false));
  pressEscape();
  expect(onClose).toHaveBeenCalledTimes(1);
});
