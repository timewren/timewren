// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  keys: [] as Record<string, unknown>[],
}));

vi.mock("next-intl", () => ({
  useLocale: () => "da",
  useTranslations: () => {
    const t = (key: string) => key;
    return Object.assign(t, { rich: t, has: () => false });
  },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/BrandContext", () => ({
  useBrand: () => ({ name: "TimeTrack" }),
}));
vi.mock("@/components/dashboard-nav", () => ({ PageHeader: () => null }));
vi.mock("@/components/ui", () => ({
  ConfirmDialog: () => null,
  ModuleDisabledState: () => null,
}));
vi.mock("@/components/ui/LoadingScreen", () => ({ LoadingScreen: () => null }));
vi.mock("@/providers/trpc-provider", () => {
  const mutation = { useMutation: () => ({ mutate: vi.fn() }) };
  return {
    trpc: {
      useUtils: () => ({}),
      apiKeys: {
        list: { useQuery: () => ({ data: mocks.keys, isLoading: false }) },
        create: { useMutation: () => ({ mutate: mocks.create }) },
        revoke: mutation,
        delete: mutation,
      },
    },
  };
});

import ApiKeysPage from "./page";

let root: Root;

async function render() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<ApiKeysPage />));
}

async function openDialog() {
  const button = [...document.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("createKey"),
  );
  await act(async () => button?.click());
  const name = document.querySelector<HTMLInputElement>("#key-name");
  await act(async () => setInput(name, "Zapier"));
}

function setInput(input: HTMLInputElement | null, value: string) {
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set?.call(input, value);
  input?.dispatchEvent(new Event("input", { bubbles: true }));
}

const dateField = () =>
  document.querySelector<HTMLInputElement>("#expires-at") as HTMLInputElement;

async function submit() {
  await act(async () => {
    document
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  return mocks.create.mock.calls.at(-1)?.[0];
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 22, 12) });
  mocks.create.mockReset();
  vi.mocked(toast.error).mockClear();
  mocks.keys = [];
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("udløb i dialogen til nye API-nøgler (#1306)", () => {
  it("foreslår et år og gælder dagen ud", async () => {
    await render();
    await openDialog();
    expect(dateField().value).toBe("2027-12-22");
    expect((await submit()).expiresAt).toEqual(
      new Date(2027, 11, 22, 23, 59, 59),
    );
  });

  it("sender null, når uden udløb er valgt", async () => {
    await render();
    await openDialog();
    const label = [...document.querySelectorAll("label")].find((l) =>
      l.textContent?.includes("neverExpires"),
    );
    await act(async () => label?.querySelector("input")?.click());
    expect(dateField().disabled).toBe(true);
    expect((await submit()).expiresAt).toBeNull();
  });

  it("opretter ikke en nøgle, når datoen er slettet", async () => {
    await render();
    await openDialog();
    await act(async () => setInput(dateField(), ""));
    expect(await submit()).toBeUndefined();
  });

  it("afviser et årstal med for mange cifre i stedet for at sende en ugyldig dato", async () => {
    await render();
    await openDialog();
    // happy-dom kasserer femcifrede årstal, som Chrome tager imod.
    dateField().type = "text";
    await act(async () => setInput(dateField(), "20270-12-22"));
    expect(dateField().value).toBe("20270-12-22");
    expect(await submit()).toBeUndefined();
    expect(toast.error).toHaveBeenCalledWith("expiryRequired");
  });
});

describe("listen over API-nøgler", () => {
  it("viser en udløbet nøgle som udløbet, ikke aktiv", async () => {
    mocks.keys = [
      {
        id: "k1",
        name: "Gammel",
        keyPrefix: "tk_live_x",
        scopes: ["*"],
        createdAt: new Date(2025, 0, 1),
        expiresAt: new Date(2026, 0, 1),
        isRevoked: false,
      },
    ];
    await render();
    const row = document.querySelector("tbody tr")?.textContent;
    expect(row).toContain("statusExpired");
    expect(row).not.toContain("statusActive");
  });
});
