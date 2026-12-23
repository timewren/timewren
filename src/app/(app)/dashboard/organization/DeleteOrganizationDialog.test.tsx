// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Ejerens bekræftelse af "Slet organisation": knappen er låst, til navnet er
// skrevet rigtigt, mutationen får organisationens id og det skrevne navn,
// og en fejl fra serveren vises (fx et butiksabonnement), uden at siden
// skifter organisation.

const mocks = vi.hoisted(() => ({
  mutateAsync: vi.fn(async (_input: unknown) => ({ outcome: "deleted" })),
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock("next-intl", async (orig) => ({
  ...(await orig<typeof import("next-intl")>()),
  useTranslations: () =>
    Object.assign((key: string) => key, {
      rich: (key: string) => key,
    }),
}));
vi.mock("sonner", () => ({
  toast: { success: mocks.success, error: mocks.error },
}));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    organization: {
      deleteOrganization: {
        useMutation: () => ({ mutateAsync: mocks.mutateAsync }),
      },
    },
  },
}));

const { DeleteOrganizationDialog } = await import("./DeleteOrganizationDialog");

const org = { id: "org_1", name: "Acme ApS" };
let root: Root;
let host: HTMLDivElement;
const onDeleted = vi.fn(async (_id: string) => {});
const onClose = vi.fn();

async function open() {
  await act(async () =>
    root.render(
      <DeleteOrganizationDialog
        org={org}
        isOpen
        onClose={onClose}
        onDeleted={onDeleted}
      />,
    ),
  );
}

function input() {
  const el = document.querySelector<HTMLInputElement>("#deleteConfirmName");
  if (!el) throw new Error("ingen navnefelt");
  return el;
}

function confirmButton() {
  const el = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === "o065",
  );
  if (!el) throw new Error("ingen slet-knap");
  return el;
}

async function type(value: string) {
  const el = input();
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  await act(async () => {
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("DeleteOrganizationDialog", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.clearAllMocks();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it("er låst, til navnet er skrevet præcis", async () => {
    await open();
    expect(confirmButton().disabled).toBe(true);
    await type("Acme");
    expect(confirmButton().disabled).toBe(true);
    await type("Acme ApS");
    expect(confirmButton().disabled).toBe(false);
  });

  it("sender organisationens id og det skrevne navn, og skifter først efter sletningen", async () => {
    await open();
    await type("Acme ApS");
    await act(async () => confirmButton().click());
    expect(mocks.mutateAsync).toHaveBeenCalledWith({
      organizationId: "org_1",
      confirmName: "Acme ApS",
    });
    expect(mocks.success).toHaveBeenCalledWith("o009");
    expect(onDeleted).toHaveBeenCalledWith("org_1");
    expect(onClose).toHaveBeenCalled();
  });

  it("viser serverens fejl og bliver i dialogen", async () => {
    mocks.mutateAsync.mockRejectedValueOnce(
      new Error("Opsig abonnementet i App Store"),
    );
    await open();
    await type("Acme ApS");
    await act(async () => confirmButton().click());
    expect(mocks.error).toHaveBeenCalledWith("Opsig abonnementet i App Store");
    expect(mocks.success).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(input().value).toBe("Acme ApS");
  });

  it("falder tilbage til den faste fejltekst uden besked", async () => {
    mocks.mutateAsync.mockRejectedValueOnce(new Error(""));
    await open();
    await type("Acme ApS");
    await act(async () => confirmButton().click());
    expect(mocks.error).toHaveBeenCalledWith("o010");
  });
});
