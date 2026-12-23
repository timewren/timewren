// @vitest-environment happy-dom
import { act, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

type Options = { onError?: (...args: unknown[]) => void };

const mocks = vi.hoisted(() => ({
  options: new Map<string, unknown>(),
  toast: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/dashboard",
  useParams: () => ({ id: "x" }),
}));
vi.mock("next-intl", async (original) => {
  const translate = (ns?: string) =>
    Object.assign((key: string) => (ns ? `${ns}.${key}` : key), {
      rich: (key: string) => key,
      has: () => true,
      raw: () => [],
    });
  return {
    ...(await original<typeof import("next-intl")>()),
    useTranslations: translate,
    useLocale: () => "da",
    useMessages: () => ({ ui: {} }),
  };
});
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({}),
  skipToken: Symbol("skip"),
}));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: mocks.toast }),
}));
vi.mock("@/hooks/usePermission", () => ({
  usePermission: () => ({ canWrite: true, canRead: true, isLoading: false }),
}));
vi.mock("@/lib/auth-client", () => ({
  useSession: () => ({
    data: { user: { id: "u", email: "a@b.test" } },
    isPending: false,
  }),
  authClient: {},
}));
vi.mock("@/components/ModuleGuard", () => ({
  ModuleGuard: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/providers/trpc-provider", () => {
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
      apply: (_target, _this, args: unknown[]) => {
        const hook = path.at(-1);
        if (hook === "useUtils") return node(["utils"]);
        if (hook === "useMutation" && args[0]) {
          mocks.options.set(path.slice(0, -1).join("."), args[0]);
        }
        return idle;
      },
    });
  return { trpc: node([]) };
});

import { OrgAISettingsCard } from "@/components/autopilot/OrgAISettingsCard";
import { BillyExportModal } from "@/components/invoices/BillyExportModal";
import { DineroExportModal } from "@/components/invoices/DineroExportModal";
import { ClientPickerModal } from "./calendar/components/client-picker-modal";
import CalendarSetup from "./calendar/setup/page";
import HelpPage from "./help/page";
import ReportsPage from "./reports/page";
import FilterRules from "./settings/email-integration/filters/page";
import IntegrationSettings from "./settings/integrations/page";
import TagsPage from "./settings/tags/page";
import TaskPage from "./tasks/[id]/page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const params = Object.assign(Promise.resolve({ id: "x" }), {
  status: "fulfilled",
  value: { id: "x" },
});
const noop = () => {};
const block = {
  rawId: "e",
  title: "Møde",
  startTime: new Date(),
  endTime: new Date(),
};

const cases: [unknown, Record<string, unknown>, string[]][] = [
  [TaskPage, { params }, ["tasks.markDone"]],
  [ReportsPage, {}, ["reportTemplates.update"]],
  [HelpPage, {}, ["helpFeedback.submit"]],
  [TagsPage, {}, ["tags.delete"]],
  [
    FilterRules,
    {},
    ["emailTasks.deleteFilterRule", "emailTasks.toggleFilterRule"],
  ],
  [
    IntegrationSettings,
    {},
    [
      "integrations.setEconomicProductMapping",
      "integrations.setEconomicDefaultLayout",
      "integrations.setEconomicDefaultPaymentTerms",
      "integrations.setEconomicLineSettings",
    ],
  ],
  [
    CalendarSetup,
    {},
    [
      "calendar.updateSyncFilters",
      "calendar.selectCalendars",
      "calendar.updateAutoTrackMode",
      "calendar.sync",
    ],
  ],
  [
    ClientPickerModal,
    { block, onClose: noop },
    ["calendar.createMatchingRule"],
  ],
  [OrgAISettingsCard, {}, ["autopilot.testOrgAI"]],
  [
    BillyExportModal,
    { isOpen: false, onClose: noop, invoiceIds: [], invoiceId: "i" },
    ["integrations.setBillyLineSettings"],
  ],
  [
    DineroExportModal,
    { isOpen: false, onClose: noop, invoiceIds: [], invoiceId: "i" },
    ["integrations.setDineroLineSettings"],
  ],
];

describe("handlinger der fejler siger det til brugeren", () => {
  it.each(
    cases.flatMap(([component, props, procedures]) =>
      procedures.map((p) => [p, component, props] as const),
    ),
  )("%s viser en fejlbesked", async (procedure, component, props) => {
    mocks.options.clear();
    const Component = component as ComponentType<Record<string, unknown>>;
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(<Component {...props} />));
    const options = mocks.options.get(procedure) as Options | undefined;
    mocks.toast.mockClear();

    await act(async () => {
      options?.onError?.(new Error("Serveren svarede ikke"), {}, undefined);
    });

    expect(mocks.toast).toHaveBeenCalledOnce();
    expect(mocks.toast.mock.calls[0][0]).toMatch(/^common\.actionFailed\./);
    expect(mocks.toast.mock.calls[0][1]).toMatchObject({
      description: "Serveren svarede ikke",
    });
    act(() => root.unmount());
  });
});
