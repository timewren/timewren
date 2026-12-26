// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTimerStore } from "@/stores/timerStore";

vi.mock("sonner", () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/i18n/shared-text", () => ({
  sharedT: (_ns: string, key: string) => key,
}));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

const { useTimerShortcuts } = await import("../useTimerShortcuts");
const { MobileActionsSheet } = await import(
  "@/components/timer/MobileActionsSheet"
);

/**
 * Escape annullerer en timer under 60 s (#1418-review), men ikke når Escape
 * lukker en dialog: arket, en modal eller noget, der selv har håndteret
 * tasten. Dialogen afmonteres, før genvejen ser tasten, så genvejen må vide
 * det på forhånd.
 */
function Shortcuts() {
  useTimerShortcuts();
  return null;
}

function WithSheet() {
  useTimerShortcuts();
  const [open, setOpen] = useState(true);
  return createElement(MobileActionsSheet, {
    isOpen: open,
    onClose: () => setOpen(false),
    description: "",
    onDescriptionChange: () => {},
    onOpenAddTime: () => {},
    onOpenRecentTasks: () => {},
    onOpenQuickActions: () => {},
    onSave: () => {},
    elapsedTime: 5,
    isRunning: true,
    canSave: true,
  });
}

function pressEscape(target: EventTarget = document.body) {
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
  });
}

describe("useTimerShortcuts: Escape", () => {
  let container: HTMLElement;
  let root: Root;

  // Som TimeTrackingBar: annulleringen udføres af den, der lytter
  const onCancel = () => useTimerStore.getState().resetTimer();

  beforeEach(() => {
    window.addEventListener("timer-cancel-shortcut", onCancel);
    useTimerStore.getState().resetTimer();
    useTimerStore.getState().startTimer({ projectId: "p1" });
    useTimerStore.setState({ elapsedTime: 5 });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    window.removeEventListener("timer-cancel-shortcut", onCancel);
    act(() => root.unmount());
    container.remove();
    for (const el of document.querySelectorAll("[data-test-dialog]")) {
      el.remove();
    }
  });

  it("annullerer en timer på 5 s, når intet er åbent (som før)", () => {
    act(() => root.render(createElement(Shortcuts)));
    pressEscape();
    expect(useTimerStore.getState().isRunning).toBe(false);
  });

  it("asks for a sync when T pauses the timer", () => {
    const request = vi.fn();
    window.addEventListener("timer-sync-request", request);
    try {
      act(() => root.render(createElement(Shortcuts)));
      act(() => {
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", { key: "t", bubbles: true }),
        );
      });
      expect(useTimerStore.getState().isRunning).toBe(false);
      expect(request).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener("timer-sync-request", request);
    }
  });

  it("Escape, der lukker handlingsarket, annullerer ikke timeren", () => {
    act(() => root.render(createElement(WithSheet)));
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    // Fokus i arkets tekstfelt flyttes til body, som når arket lukker
    (document.activeElement as HTMLElement | null)?.blur?.();
    pressEscape();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(useTimerStore.getState().isRunning).toBe(true);
  });

  it("en modal, der lukker sig selv før genvejen (uden preventDefault), annullerer ikke", () => {
    act(() => root.render(createElement(Shortcuts)));
    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.dataset.testDialog = "";
    document.body.appendChild(modal);
    // Modalens egen handler kører før genvejen og fjerner den
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape") modal.remove();
    };
    document.addEventListener("keydown", close, true);
    try {
      pressEscape();
    } finally {
      document.removeEventListener("keydown", close, true);
    }
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(useTimerStore.getState().isRunning).toBe(true);
  });

  it("Escape, som en anden har håndteret (preventDefault), annullerer ikke", () => {
    act(() => root.render(createElement(Shortcuts)));
    const handled = (e: KeyboardEvent) => e.preventDefault();
    document.addEventListener("keydown", handled, true);
    try {
      pressEscape();
    } finally {
      document.removeEventListener("keydown", handled, true);
    }
    expect(useTimerStore.getState().isRunning).toBe(true);
  });

  const addDialog = () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.dataset.testDialog = "";
    document.body.appendChild(dialog);
    return dialog;
  };

  it("en dialog skjult med CSS spærrer ikke for Escape (#1424)", () => {
    act(() => root.render(createElement(Shortcuts)));
    addDialog().checkVisibility = () => false;
    pressEscape();
    expect(useTimerStore.getState().isRunning).toBe(false);
  });

  it("et synligt ikke-modalt panel spærrer for Escape", () => {
    act(() => root.render(createElement(Shortcuts)));
    addDialog().checkVisibility = () => true;
    pressEscape();
    expect(useTimerStore.getState().isRunning).toBe(true);
  });

  it("et felt i arket, der selv håndterer Escape, lukker ikke arket (#1424)", () => {
    act(() => root.render(createElement(WithSheet)));
    const field = document.querySelector("textarea") as HTMLTextAreaElement;
    field.addEventListener("keydown", (e) => e.preventDefault());
    pressEscape(field);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(useTimerStore.getState().isRunning).toBe(true);
  });

  it("annullerer ikke en timer over 60 s (som før)", () => {
    act(() => root.render(createElement(Shortcuts)));
    useTimerStore.setState({
      startTime: Date.now() - 120_000,
      elapsedTime: 120,
    });
    act(() => root.render(createElement(Shortcuts)));
    pressEscape();
    expect(useTimerStore.getState().isRunning).toBe(true);
  });

  it("keeps a long timer when the stored time is stale after a reload", () => {
    useTimerStore.setState({
      startTime: Date.now() - 3 * 3_600_000,
      elapsedTime: 30,
    });
    act(() => root.render(createElement(Shortcuts)));
    pressEscape();
    expect(useTimerStore.getState().isRunning).toBe(true);
  });
});
