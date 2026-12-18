// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useTimerStore } from "@/stores/timerStore";
import { HomeWelcome } from "./HomeWelcome";

const example = { clientId: "example-client", projectId: "example-project" };
const createExample = vi.fn(async () => example);
vi.mock("next-intl", () => ({
  useTranslations: () =>
    Object.assign((key: string) => key, { rich: (key: string) => key }),
}));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    useUtils: () => ({ invalidate: vi.fn() }),
    user: { dismissBanner: { useMutation: () => ({}) } },
    onboarding: {
      createExampleProject: {
        useMutation: () => ({ mutateAsync: createExample }),
      },
      setPrimaryUse: { useMutation: () => ({}) },
    },
  },
}));

it("starts the shared timer on the newly created project", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(<HomeWelcome showFirstTimer showSurvey primaryUse={null} />),
    );
    const click = async (label: string) => {
      const button = Array.from(host.querySelectorAll("button")).find(
        (b) => b.textContent === label,
      );
      expect(button, label).toBeDefined();
      await act(async () => button?.click());
    };
    expect(host.querySelector("fieldset")).toBeNull();
    await click("startExample");
    expect(createExample).toHaveBeenCalledOnce();
    expect(useTimerStore.getState()).toMatchObject({
      ...example,
      exampleProjectId: example.projectId,
      isRunning: true,
    });
    expect(host.textContent).toContain("timerBusy");
  } finally {
    await act(async () => root.unmount());
    useTimerStore.getState().resetTimer();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
