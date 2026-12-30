// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  report: undefined as unknown,
  download: vi.fn<(csv: string, filename: string) => void>(),
}));
const pass = vi.hoisted(
  () =>
    ({ children }: { children: ReactNode }) =>
      children,
);
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => "da",
}));
vi.mock("next/navigation", () => {
  const router = { push: vi.fn() };
  return { useRouter: () => router };
});
vi.mock("@/hooks/useCustomDomain", () => ({
  useCustomDomain: () => ({ isCustomDomain: false }),
  getPortalPath: (path: string) => path,
}));
vi.mock("@/lib/utils/csv-export", () => ({ downloadCSV: state.download }));
vi.mock("../_components/PortalShell", () => ({
  PortalShell: pass,
  PortalEmpty: () => null,
  PortalLoading: () => null,
  PortalQueryError: () => null,
  portalBadge: {},
  portalTable: {},
  usePortalFormat: () => ({ hours: String }),
}));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    publicPortal: {
      validateSession: {
        useQuery: () => ({
          data: {
            valid: true,
            access: {
              clientName: "Acme",
              permissions: { canViewTimeEntries: true },
            },
          },
        }),
      },
      getTimeReport: { useQuery: () => ({ data: state.report }) },
      getProjects: { useQuery: () => ({}) },
    },
  },
}));

import PortalTimeReportPage from "./page";

const entry = (description: string, projectName: string) => ({
  id: description,
  date: "2026-12-01T12:00:00Z",
  projectName,
  description,
  hours: "1.50",
  isPrepaid: false,
  isBilled: true,
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.download.mockClear();
  localStorage.setItem("portalSession", "test-session");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it("writes the portal time report cells as escapeCsv does", async () => {
  state.report = {
    entries: [
      entry('Design "v2" draft', "Website"),
      entry("=1+1", "'=1+1"),
      entry("-5", "Website"),
    ],
    summary: {
      totalHours: 4.5,
      billedHours: 4.5,
      prepaidHours: 0,
      entriesCount: 3,
    },
    byProject: [],
  };
  await act(async () => root.render(<PortalTimeReportPage />));
  const button = [...container.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "csv",
  );
  await act(async () => button?.click());

  expect(state.download.mock.calls[0][0].split("\r\n").slice(1)).toEqual([
    '"1.12.2026";"Website";"Design ""v2"" draft";"1,50";"statusBilled"',
    `"1.12.2026";"''=1+1";"'=1+1";"1,50";"statusBilled"`,
    '"1.12.2026";"Website";"-5";"1,50";"statusBilled"',
  ]);
});
