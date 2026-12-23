// @vitest-environment happy-dom
import { act, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  main: {} as Record<string, unknown>,
  reload: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/dashboard",
  useParams: () => ({ id: "x" }),
}));
vi.mock("next-intl", async (original) => {
  const t = Object.assign((key: string) => key, {
    rich: (key: string) => key,
    has: () => true,
  });
  return {
    ...(await original<typeof import("next-intl")>()),
    useTranslations: () => t,
    useLocale: () => "da",
    useMessages: () => ({ ui: {} }),
  };
});
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({}) }));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));
vi.mock("@/hooks/usePermission", () => ({
  usePermission: () => ({ canWrite: true, canRead: true, isLoading: false }),
}));
vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({ data: null, isPending: false }),
}));
vi.mock("@/providers/trpc-provider", () => {
  // Alt andet end sidens eget opslag er tomt og stille
  const idle = {
    data: undefined,
    error: null,
    isLoading: false,
    isPending: false,
    isError: false,
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    refetch: vi.fn(),
  };
  const node = (path: string[]): unknown =>
    new Proxy(() => {}, {
      get: (_target, key: string) => node([...path, key]),
      apply: () => {
        const hook = path.at(-1);
        if (hook === "useUtils") return node(["utils"]);
        if (hook === "useQuery" && path.at(-2) === "getById") {
          return { ...idle, ...mocks.main, refetch: mocks.reload };
        }
        return idle;
      },
    });
  return { trpc: node([]) };
});

import ClientEdit from "./clients/[id]/edit/page";
import InvoicePage from "./invoices/[id]/page";
import PackageEdit from "./klippekort/[id]/edit/page";
import ProjectEdit from "./projects/[id]/edit/page";
import ProjectPage from "./projects/[id]/page";
import TaskEdit from "./tasks/[id]/edit/page";
import TaskPage from "./tasks/[id]/page";
import TemplateEdit from "./templates/[id]/edit/page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const pages: [string, unknown, string][] = [
  ["faktura", InvoicePage, "detail.notFound"],
  ["projekt", ProjectPage, "detail.notFound"],
  ["rediger projekt", ProjectEdit, "form.notFound"],
  ["opgave", TaskPage, "detail.notFound"],
  ["rediger opgave", TaskEdit, "taskPage.notFound"],
  ["rediger kunde", ClientEdit, "form.notFound"],
  ["rediger klippekort", PackageEdit, "form.notFound"],
  ["rediger skabelon", TemplateEdit, "notFound"],
];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  mocks.reload.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render(Page: unknown) {
  const Component = Page as ComponentType<{ params: Promise<{ id: string }> }>;
  // `use(params)` kræver et allerede opfyldt løfte for at rendere synkront
  const params = Object.assign(Promise.resolve({ id: "x" }), {
    status: "fulfilled",
    value: { id: "x" },
  });
  await act(async () => {
    root.render(<Component params={params} />);
  });
}

describe.each(pages)("%s", (_name, Page, notFoundKey) => {
  it("viser en indlæsningsfejl med nyt forsøg ved serverfejl", async () => {
    mocks.main = {
      error: {
        message: "Der skete en fejl hos TimeTrack.",
        data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 },
      },
    };
    await render(Page);

    expect(container.textContent).not.toContain(notFoundKey);
    expect(container.textContent).toContain("Der skete en fejl hos TimeTrack.");
    const retry = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("error.retry"),
    );
    await act(async () => retry?.click());
    expect(mocks.reload).toHaveBeenCalledOnce();
  });

  it("viser stadig 'findes ikke' ved NOT_FOUND", async () => {
    mocks.main = {
      error: { message: "Findes ikke", data: { code: "NOT_FOUND" } },
    };
    await render(Page);

    expect(container.textContent).toContain(notFoundKey);
  });
});
