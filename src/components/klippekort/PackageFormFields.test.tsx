// @vitest-environment happy-dom
import { act, Suspense } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Both prepaid card screens (new and edit) render the same form and send the
// same values to the server.

const CLIENT = "6f1d5b9e-5c0b-4c0e-9d39-0d5f3f3f0a11";
const mocks = vi.hoisted(() => ({
  search: "",
  pkg: undefined as Record<string, unknown> | undefined,
  create: vi.fn(async (_input: unknown) => undefined),
  update: vi.fn(async (_input: unknown) => undefined),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(mocks.search),
}));
vi.mock("next-intl", () => {
  const t = Object.assign(
    (key: string, values?: object) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    { rich: (key: string) => key },
  );
  return { useTranslations: () => t, useLocale: () => "da" };
});
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/ui/ClientSearchCombobox", () => ({
  ClientSearchCombobox: (props: { value: string; onCreate?: unknown }) => (
    <i data-client={props.value} data-can-create={Boolean(props.onCreate)} />
  ),
}));
vi.mock("@/hooks/useInlineClientCreate", () => ({
  useInlineClientCreate: () => ({ createClient: vi.fn() }),
}));
vi.mock("@/providers/trpc-provider", () => {
  const mutation = (mutateAsync: unknown) => ({
    useMutation: () => ({ mutateAsync, mutate: vi.fn(), isPending: false }),
  });
  return {
    trpc: {
      useUtils: () => ({ prepaid: { invalidate: vi.fn() } }),
      clients: { list: { useQuery: () => ({ data: [] }) } },
      prepaid: {
        listTemplates: { useQuery: () => ({ data: [] }) },
        getById: { useQuery: () => ({ data: mocks.pkg, isLoading: false }) },
        create: mutation(mocks.create),
        update: mutation(mocks.update),
        createTemplate: mutation(vi.fn()),
        deleteTemplate: mutation(vi.fn()),
      },
    },
  };
});

import EditPackagePage from "@/app/(app)/dashboard/klippekort/[id]/edit/page";
import NewPackagePage from "@/app/(app)/dashboard/klippekort/new/page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const params = Promise.resolve({ id: "pkg-1" });

const SCREENS = {
  new: {
    page: <NewPackagePage />,
    sent: () => mocks.create.mock.calls[0]?.[0],
  },
  edit: {
    page: (
      <Suspense>
        <EditPackagePage params={params} />
      </Suspense>
    ),
    sent: () =>
      (mocks.update.mock.calls[0]?.[0] as { data: unknown } | undefined)?.data,
  },
};

async function render(screen: keyof typeof SCREENS) {
  await act(async () => {
    root.render(SCREENS[screen].page);
    await params;
  });
}
const field = <T extends HTMLElement = HTMLInputElement>(id: string) => {
  const el = container.querySelector<T>(`#${id}`);
  if (!el) throw new Error(`no #${id}`);
  return el;
};
async function fill(id: string, value: string) {
  const el = field<HTMLInputElement>(id);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(el),
      "value",
    )?.set?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function click(text: string) {
  const button = [...container.querySelectorAll("button")].find(
    (b) => b.textContent === text,
  );
  await act(async () => button?.click());
}
async function submit() {
  await act(async () => {
    container
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-15T10:00:00Z"));
  mocks.create.mockClear();
  mocks.update.mockClear();
  // The same card on both screens: prefilled from the link, or stored
  mocks.search = `clientId=${CLIENT}&hours=10&rate=800&name=Kort`;
  mocks.pkg = {
    name: "Kort",
    clientId: CLIENT,
    totalHours: "10",
    usedHours: "4",
    hourlyRate: "800",
    totalValue: "8000",
    purchaseDate: "2026-12-15T00:00:00Z",
    expiryDate: null,
    description: null,
    clipSizeMinutes: null,
    overdraftPolicy: "block",
    overdraftRate: null,
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe.each(["new", "edit"] as const)("%s prepaid card", (screen) => {
  it("sends the values of an hourly rate card", async () => {
    await render(screen);
    await fill("clipSizeMinutes", "30");
    await fill("expiryDate", "2027-12-31");
    await fill("description", "Aftale");
    await fill("overdraftPolicy", "invoice");
    await fill("overdraftRate", "950.5");
    await submit();
    expect(SCREENS[screen].sent()).toEqual({
      name: "Kort",
      clientId: CLIENT,
      totalHours: 10,
      hourlyRate: 800,
      purchaseDate: "2026-12-15",
      expiryDate: "2027-12-31",
      description: "Aftale",
      clipSizeMinutes: 30,
      overdraftPolicy: "invoice",
      overdraftRate: 950.5,
    });
  });

  it("calculates the hourly rate from a package price", async () => {
    await render(screen);
    await click("form.fixedPrice");
    await fill("totalHours", "3");
    await fill("totalPrice", "1000");
    expect(container.textContent).toContain(
      'form.rateKrPerHour {"rate":"333"}',
    );
    await submit();
    expect(SCREENS[screen].sent()).toMatchObject({
      totalHours: 3,
      hourlyRate: 333.33,
      clipSizeMinutes: null,
      overdraftPolicy: "block",
      // An existing card keeps the rate it has stored
      ...(screen === "new" ? { overdraftRate: null } : {}),
    });
  });

  it("sends nothing without a price, a name or hours", async () => {
    await render(screen);
    await click("form.fixedPrice");
    await fill("totalPrice", "");
    await submit();
    expect(container.textContent).toContain("form.enterPackagePrice");

    await click("form.hourlyRate");
    await fill("hourlyRate", "0");
    await submit();
    expect(container.textContent).toContain("form.enterHourlyRate");

    await fill("name", "K");
    await fill("totalHours", "");
    await submit();
    expect(container.textContent).toContain("form.nameMin");
    expect(container.textContent).toContain("form.enterHours");
    expect(SCREENS[screen].sent()).toBeUndefined();
  });
});

it("only a new card can create a client; only a used card shows what is left", async () => {
  await render("new");
  expect(container.querySelector("[data-can-create=true]")).not.toBeNull();
  expect(container.textContent).not.toContain("form.usedLeft");
  await render("edit");
  expect(container.querySelector("[data-can-create=true]")).toBeNull();
  expect(container.textContent).toContain(
    'form.usedLeft {"used":"4","left":"6"}',
  );
});
