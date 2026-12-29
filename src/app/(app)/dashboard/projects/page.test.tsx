// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ projects: [] as unknown[] }));
const pass = vi.hoisted(
  () =>
    ({ children }: { children: ReactNode }) =>
      children,
);
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => "da",
}));
vi.mock("@/components/ModuleGuard", () => ({ ModuleGuard: pass }));
vi.mock("@/components/dashboard-nav", () => ({ PageHeader: () => null }));
vi.mock("@/components/projects/BulkProjectActivityTypesBar", () => ({
  BulkProjectActivityTypesBar: () => null,
}));
vi.mock("@/components/projects/BulkProjectTagsBar", () => ({
  BulkProjectTagsBar: () => null,
}));
vi.mock("@/components/ui", () => ({ ModuleDisabledState: () => null }));
vi.mock("@/components/ui/ErrorState", () => ({ ErrorState: () => null }));
vi.mock("@/components/ui/FilterPills", () => ({ FilterPills: () => null }));
vi.mock("@/hooks/useModules", () => ({
  useModules: () => ({ orgProfile: "freelancer", isPlaceholder: false }),
}));
vi.mock("@/hooks/useOrgRole", () => ({
  useOrgRole: () => ({ canManage: false }),
}));
vi.mock("@/hooks/useProjectTerm", () => ({
  useProjectTerm: () => ({ isTrade: false }),
}));
vi.mock("@/hooks/useRememberedState", () => ({
  useRememberedState: (_key: string, _allowed: unknown, fallback: string) => [
    fallback,
    () => {},
  ],
}));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    projects: {
      listWithStats: {
        useQuery: () => ({ data: { projects: state.projects } }),
      },
    },
    clients: { list: { useQuery: () => ({}) } },
  },
}));

import ProjectsPage from "./page";

const project = (id: string, name: string, client: string) => ({
  id,
  name,
  status: "active",
  client: { name: client, isDemoData: false },
  tags: [],
  stats: { periodHours: 1.5, previousPeriodHours: 0, totalHours: 2 },
});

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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("writes the project list cells as escapeCsv does", async () => {
  state.projects = [
    project("a", "Website", 'Acme "North" Ltd'),
    project("b", "=1+1", "'=1+1"),
    project("c", "-5", "Acme"),
  ];
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  await act(async () => root.render(<ProjectsPage />));
  const button = [...container.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "CSV",
  );
  await act(async () => button?.click());

  const blob = create.mock.calls[0][0] as Blob;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  // TextDecoder drops the byte order mark.
  const csv = new TextDecoder().decode(bytes);
  const lines = csv.split("\r\n").slice(1).sort();
  expect(lines).toEqual(
    [
      '"Website";"Acme ""North"" Ltd";"";"1,5";"2";"status.active"',
      `"'=1+1";"''=1+1";"";"1,5";"2";"status.active"`,
      '"-5";"Acme";"";"1,5";"2";"status.active"',
    ].sort(),
  );
});
