// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  members: [] as unknown[],
  weekMembers: [] as unknown[],
  search: "",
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
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(state.search),
}));
vi.mock("@/components/RoleGuard", () => ({ RoleGuard: pass }));
vi.mock("@/components/dashboard-nav", () => ({ PageHeader: () => null }));
vi.mock("@/components/ui/UserAvatar", () => ({ UserAvatar: () => null }));
vi.mock("@/components/ui/LoadingScreen", () => ({
  InlineSpinner: () => null,
}));
vi.mock("@/hooks/useTeamRealtime", () => ({ useTeamRealtime: () => {} }));
vi.mock("@/lib/utils/csv-export", () => ({ downloadCSV: state.download }));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    useUtils: () => ({}),
    team: {
      dayOverview: {
        useQuery: () => ({ data: { members: state.members } }),
      },
      weekOverview: {
        useQuery: () => ({ data: { members: state.weekMembers } }),
      },
      liveTimers: { useQuery: () => ({}) },
    },
  },
}));

import TeamDayPage from "./page";

const entry = (description: string, projectName: string) => ({
  id: description,
  startTime: null,
  endTime: null,
  segments: [],
  clientName: "Acme",
  projectName,
  description,
  hours: 1.5,
  approvalStatus: "approved",
  isBillable: true,
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.download.mockClear();
  state.search = "date=2026-12-01";
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("writes the team day cells as escapeCsv does", async () => {
  state.members = [
    {
      userId: "u1",
      name: "Sam",
      totalHours: 0,
      entries: [
        entry('Design "v2" draft', "Website"),
        entry("=1+1", "'=1+1"),
        entry("-5", "Website"),
      ],
    },
  ];
  await act(async () => root.render(<TeamDayPage />));
  const button = [...container.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "CSV",
  );
  await act(async () => button?.click());

  expect(state.download.mock.calls[0][0].split("\n").slice(1)).toEqual([
    '"Sam";"";"";"Acme";"Website";"Design ""v2"" draft";"1,50";"status.billable"',
    `"Sam";"";"";"Acme";"''=1+1";"'=1+1";"1,50";"status.billable"`,
    '"Sam";"";"";"Acme";"Website";"-5";"1,50";"status.billable"',
  ]);
});

it("writes the team week cells as escapeCsv does", async () => {
  state.search = "date=2026-12-01&view=week";
  state.weekMembers = ["Sam", "=1+1", "'=1+1", "-5"].map((name) => ({
    userId: name,
    name,
    totalHours: 1.5,
    hoursByDay: [1.5, 0, 0, 0, 0, 0, 0],
  }));
  await act(async () => root.render(<TeamDayPage />));
  const button = [...container.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "CSV",
  );
  await act(async () => button?.click());

  const hours = '"1,50";"0,00";"0,00";"0,00";"0,00";"0,00";"0,00";"1,50"';
  expect(state.download.mock.calls[0][0].split("\n").slice(1)).toEqual([
    `"Sam";${hours}`,
    `"'=1+1";${hours}`,
    `"''=1+1";${hours}`,
    `"-5";${hours}`,
  ]);
});
