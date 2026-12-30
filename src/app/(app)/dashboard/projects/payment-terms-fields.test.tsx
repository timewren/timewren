// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next-intl", async (original) => ({
  ...(await original<typeof import("next-intl")>()),
  useTranslations: () =>
    Object.assign((key: string) => key, { rich: (key: string) => key }),
  useLocale: () => "en",
}));
vi.mock("@/components/dashboard-nav", () => ({ PageHeader: () => null }));
vi.mock("@/components/tags/TagPicker", () => ({ TagPicker: () => null }));
vi.mock("@/components/ui/ClientSearchCombobox", () => ({
  ClientSearchCombobox: () => null,
}));
vi.mock("@/hooks/useInlineClientCreate", () => ({
  useInlineClientCreate: () => ({ createClient: vi.fn() }),
}));
vi.mock("@/hooks/useModules", () => ({
  useModules: () => ({
    orgProfile: "freelancer",
    isPlaceholder: false,
    isEnabled: () => true,
  }),
}));
vi.mock("@/hooks/useProjectTerm", () => ({
  useProjectTerm: () => ({ term: "project", isTrade: false }),
}));
vi.mock("@/providers/trpc-provider", () => {
  const project = {
    id: "x",
    name: "Website",
    clientId: null,
    status: "active",
    paymentTermsDays: 0,
    invoiceNote: "Order 1001",
    tags: [],
  };
  const mutation = { useMutation: () => ({ mutateAsync: vi.fn() }) };
  return {
    trpc: {
      useUtils: () => ({}),
      clients: { list: { useQuery: () => ({ data: [] }) } },
      projects: {
        getById: { useQuery: () => ({ data: project, isLoading: false }) },
        create: mutation,
        update: mutation,
      },
      tags: { setForProject: mutation },
    },
  };
});

import EditProjectPage from "./[id]/edit/page";
import NewProjectPage from "./new/page";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

// `use(params)` renders at once only with a promise marked as fulfilled.
const params = Object.assign(Promise.resolve({ id: "x" }), {
  status: "fulfilled",
  value: { id: "x" },
});

/** The field a label with this text belongs to. */
function field(label: string) {
  const found = [...container.querySelectorAll("label")].find(
    (l) => l.textContent === label,
  );
  return container.querySelector<HTMLInputElement>(`[id="${found?.htmlFor}"]`);
}

it.each<[string, ReactNode, string, string]>([
  ["new project", <NewProjectPage key="new" />, "", ""],
  [
    "edit project",
    <EditProjectPage key="edit" params={params} />,
    "0",
    "Order 1001",
  ],
])("%s uses the shared fields", async (_name, page, terms, note) => {
  await act(async () => root.render(page));
  for (const [key, value] of [
    ["paymentTerms", terms],
    ["invoiceNote", note],
  ]) {
    const input = field(`form.${key}`);
    expect(input?.value).toBe(value);
    expect(input?.classList).toContain("border-tt-kant");
    expect(input?.classList).toContain("focus:border-tt-gran");
    expect(input?.classList).toContain("focus:ring-tt-gran/25");
    const hint = document.getElementById(
      input?.getAttribute("aria-describedby") ?? "",
    );
    expect(hint?.textContent).toBe(`form.${key}Hint`);
  }
});
