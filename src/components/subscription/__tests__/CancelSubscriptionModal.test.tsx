// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Opsigelsen spørger om årsag før bekræftelse og viser Gratis og pause som
 * alternativer (#1292).
 */

const mocks = vi.hoisted(() => ({
  pause: vi.fn(),
}));

vi.mock("next-intl", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-intl")>()),
  useTranslations: () => (key: string) => key,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    subscription: {
      requestPause: {
        useMutation: () => ({
          mutate: mocks.pause,
          isPending: false,
          variables: undefined,
        }),
      },
    },
  },
}));

import { CancelSubscriptionModal } from "../CancelSubscriptionModal";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  mocks.pause.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

const button = (text: string) => {
  const b = [...document.querySelectorAll("button")].find(
    (el) => el.textContent?.trim() === text,
  );
  if (!b) throw new Error(`button ${text} not found`);
  return b as HTMLButtonElement;
};

function render(
  pauseAvailable: boolean,
  onConfirm = vi.fn(),
  organizationId = "org-a",
) {
  act(() =>
    root.render(
      <CancelSubscriptionModal
        organizationId={organizationId}
        isOpen
        onClose={() => {}}
        periodEnd="1. marts 2027"
        pauseAvailable={pauseAvailable}
        isPending={false}
        onConfirm={onConfirm}
      />,
    ),
  );
  return onConfirm;
}

function typeFeedback(value: string) {
  const area = document.querySelector("textarea") as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  )?.set;
  act(() => {
    setter?.call(area, value);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("opsigelse med årsag", () => {
  it("Fortsæt kræver en årsag; årsag og trimmet fritekst sendes ved bekræftelse", () => {
    const onConfirm = render(true);
    expect(button("next").disabled).toBe(true);

    const radio = document.querySelector(
      'input[value="missing_features"]',
    ) as HTMLInputElement;
    act(() => radio.click());
    typeFeedback("  Mangler API  ");
    expect(button("next").disabled).toBe(false);
    act(() => button("next").click());

    // En genindlæsning af abonnementsdata må ikke flytte opsigelsen.
    render(true, onConfirm, "org-b");

    // Tilbudstrinnet: Gratis forklares, og først her kan man bekræfte.
    expect(document.body.textContent).toContain("freeTitle");
    expect(document.body.textContent).toContain("freeBody");
    act(() => button("confirm").click());
    expect(onConfirm).toHaveBeenCalledWith({
      organizationId: "org-a",
      reason: "missing_features",
      feedback: "Mangler API",
    });
  });

  it("uden fritekst sendes organisation og årsag", () => {
    const onConfirm = render(false);
    act(() =>
      (
        document.querySelector('input[value="unused"]') as HTMLInputElement
      ).click(),
    );
    act(() => button("next").click());
    act(() => button("confirm").click());
    expect(onConfirm).toHaveBeenCalledWith({
      organizationId: "org-a",
      reason: "unused",
    });
  });

  it("pause tilbydes kun, når den er mulig, og sender det valgte antal måneder", () => {
    render(false);
    act(() =>
      (
        document.querySelector('input[value="other"]') as HTMLInputElement
      ).click(),
    );
    act(() => button("next").click());
    expect(document.body.textContent).not.toContain("two");

    act(() => root.unmount());
    root = createRoot(container);
    render(true);
    act(() =>
      (
        document.querySelector('input[value="other"]') as HTMLInputElement
      ).click(),
    );
    act(() => button("next").click());
    act(() => button("two").click());
    expect(mocks.pause).toHaveBeenCalledWith({
      organizationId: "org-a",
      months: 2,
    });
  });
});
