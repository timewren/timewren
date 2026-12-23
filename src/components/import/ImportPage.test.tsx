// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";
import type { ImportClientPreview } from "@/lib/imports/client-capacity";
import { ImportPage, type TimeImportResult } from "./ImportPage";

const state = vi.hoisted(() => ({
  gate: { isLoading: false, clientLimit: 3 as number | null },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/hooks/usePlanGate", () => ({ usePlanGate: () => state.gate }));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    onboarding: {
      updateImportInfo: { useMutation: () => ({ mutateAsync: vi.fn() }) },
    },
  },
}));

const preview = (
  names: string[],
  remaining: number | null,
  existingClients = 0,
): ImportClientPreview => ({
  newClients: names.map((name) => ({ key: name, name, timeEntries: 2 })),
  existingClients,
  capacity: {
    limit: remaining === null ? null : 3,
    active: remaining === null ? 9 : 3 - remaining,
    remaining,
    upgradeUrl: null,
  },
});
const done: TimeImportResult = {
  type: "time",
  clients: 1,
  projects: 1,
  timeEntries: 2,
  timeEntriesBilled: 0,
  timeEntriesSkipped: 0,
  totalHoursImported: 2,
  omittedClients: [],
};

let container: HTMLDivElement;
let root: Root;
const onImport = vi.fn();
const onPreview = vi.fn();

const button = (text: string) =>
  [...container.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === text,
  );
const box = (name: string) =>
  [...container.querySelectorAll("label")]
    .find((l) => l.textContent?.includes(name))
    ?.querySelector("input") as HTMLInputElement;
const click = (el: HTMLElement | undefined) => act(async () => el?.click());

async function open() {
  const messages = await loadMessages("da");
  await act(async () =>
    root.render(
      <NextIntlClientProvider locale="da" messages={messages}>
        <ImportPage
          title="Import"
          description=""
          instructions={{ title: "", steps: [] }}
          fileAccept=".csv"
          fileLabel="Fil"
          importType="time"
          importSource="toggl"
          onImport={onImport}
          onPreview={onPreview}
        />
      </NextIntlClientProvider>,
    ),
  );
  const input = container.querySelector("#import-file") as HTMLInputElement;
  Object.defineProperty(input, "files", {
    value: [new File(["a,b"], "tid.csv")],
    configurable: true,
  });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.gate = { isLoading: false, clientLimit: 3 };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  onImport.mockReset().mockResolvedValue(done);
  onPreview.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("lets the user choose clients when they do not all fit", async () => {
  onPreview.mockResolvedValue(preview(["Birk", "Cedertræ", "Dansk Tag"], 2));
  await open();
  await click(button("Tjek filen"));

  expect(onImport).not.toHaveBeenCalled();
  expect(container.textContent).toContain("Filen har 3 nye kunder");
  expect(container.textContent).toContain("Der er plads til 2 nye kunder.");
  expect(
    container.querySelector('a[href="/dashboard/settings/subscription"]'),
  ).not.toBeNull();
  expect(button("Importér")?.disabled).toBe(true);

  await click(box("Birk"));
  await click(box("Dansk Tag"));
  expect(box("Cedertræ").disabled).toBe(true);
  expect(container.textContent).toContain("2 af 2 valgt.");

  onImport.mockResolvedValue({
    ...done,
    omittedClients: [{ key: "c", name: "Cedertræ", timeEntries: 2 }],
  });
  await click(button("Importér"));
  expect(onImport.mock.calls[0][4]).toEqual(["Birk", "Dansk Tag"]);
  expect(container.textContent).toContain("1 kunde er udeladt");
  expect(container.textContent).toContain("Cedertræ: 2 tidsposter");
});

it("imports for existing clients when there is no room at all", async () => {
  onPreview.mockResolvedValue(preview(["Birk"], 0, 2));
  await open();
  await click(button("Tjek filen"));
  expect(container.querySelector("fieldset")).toBeNull();
  await click(button("Importér"));
  expect(onImport.mock.calls[0][4]).toEqual([]);
});

it("imports straight away without a limit", async () => {
  state.gate = { isLoading: false, clientLimit: null };
  await open();
  await click(button("Start import"));
  expect(onPreview).not.toHaveBeenCalled();
  expect(onImport).toHaveBeenCalledOnce();
  expect(onImport.mock.calls[0][4]).toBeUndefined();
});

it("does not stop on the check when the server reports no limit", async () => {
  state.gate = { isLoading: true, clientLimit: null };
  onPreview.mockResolvedValue(preview(["Birk"], null));
  await open();
  await click(button("Tjek filen"));
  expect(onImport).toHaveBeenCalledOnce();
});

it("shows why a check failed, and lets the user try again", async () => {
  onPreview.mockRejectedValue(new Error("Filen kan ikke læses"));
  await open();
  await click(button("Tjek filen"));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Filen kan ikke læses",
  );
  expect(button("Tjek filen")?.disabled).toBe(false);
});

it("links to the plans and asks for a new check when the room is gone", async () => {
  onPreview.mockResolvedValue(preview(["Birk"], 1));
  onImport.mockRejectedValue(
    Object.assign(new Error("Ikke plads"), {
      data: { appCode: "PLAN_LIMIT_REACHED" },
    }),
  );
  await open();
  await click(button("Tjek filen"));
  await click(button("Importér"));
  expect(container.textContent).toContain("Ikke plads");
  expect(
    container.querySelector('a[href="/dashboard/settings/subscription"]'),
  ).not.toBeNull();
  expect(button("Tjek filen")).toBeDefined();
});

it("drops the answer to a check when the file has been changed", async () => {
  let answer: (p: ImportClientPreview) => void = () => {};
  onPreview.mockReturnValue(
    new Promise<ImportClientPreview>((resolve) => {
      answer = resolve;
    }),
  );
  await open();
  await click(button("Tjek filen"));
  await act(async () => {
    container
      .querySelector("#import-file")
      ?.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => answer(preview(["Gammel fil"], 1)));
  expect(container.textContent).not.toContain("ny kunde");
  expect(onImport).not.toHaveBeenCalled();
  expect(button("Tjek filen")?.disabled).toBe(false);
});

it("asks for a choice after a refusal, also when the plan looked unlimited", async () => {
  state.gate = { isLoading: false, clientLimit: null };
  onImport.mockRejectedValue(
    Object.assign(new Error("Ikke plads"), {
      data: { appCode: "PLAN_LIMIT_REACHED" },
    }),
  );
  onPreview.mockResolvedValue(preview(["Birk", "Cedertræ"], 1));
  await open();
  await click(button("Start import"));
  await click(button("Tjek filen"));
  expect(box("Birk")).toBeDefined();
});

/** A file whose content arrives when the test says so. */
function slowFile(name: string) {
  const file = new File([name], name);
  let arrive = () => {};
  const text = new Promise<string>((resolve) => {
    arrive = () => resolve(name);
  });
  Object.defineProperty(file, "text", {
    value: () => text,
    configurable: true,
  });
  return { file, arrive: () => act(async () => arrive()) };
}
async function chooseFile(file: File) {
  const input = container.querySelector("#import-file") as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
/** Read the file again, this time slowly. */
function readSlowly(file: File) {
  const slow = slowFile(file.name);
  Object.defineProperty(file, "text", {
    value: () => slow.file.text(),
    configurable: true,
  });
  return slow.arrive;
}

it("does not check a file that was replaced while it was read", async () => {
  onPreview.mockResolvedValue(preview(["Gammel fil"], 1));
  await open();
  const old = slowFile("gammel.csv");
  await chooseFile(old.file);
  await click(button("Tjek filen"));
  expect(button("Tjekker filen...")?.disabled).toBe(true);

  await chooseFile(new File(["ny"], "ny.csv"));
  await old.arrive();
  expect(onPreview).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain("ny kunde");
  expect(button("Tjek filen")?.disabled).toBe(false);
});

it("imports nothing when the file is replaced while it is read", async () => {
  onPreview.mockResolvedValue(preview(["Birk", "Cedertræ"], 1));
  await open();
  const old = new File(["gammel"], "gammel.csv");
  await chooseFile(old);
  await click(button("Tjek filen"));
  await click(box("Birk"));

  const arrive = readSlowly(old);
  await click(button("Importér"));
  expect(button("Importerer...")?.disabled).toBe(true);
  await chooseFile(new File(["ny"], "ny.csv"));
  await arrive();
  expect(onImport).not.toHaveBeenCalled();
  expect(button("Tjek filen")?.disabled).toBe(false);
});

it("does not import an earlier choice of clients", async () => {
  onPreview.mockResolvedValue(preview(["Birk", "Cedertræ"], 1, 1));
  await open();
  const file = new File(["a"], "tid.csv");
  await chooseFile(file);
  await click(button("Tjek filen"));
  await click(box("Birk"));
  const arrive = readSlowly(file);
  await click(button("Importér"));
  await click(box("Birk"));
  await click(box("Cedertræ"));
  await arrive();
  expect(onImport).not.toHaveBeenCalled();

  Object.defineProperty(file, "text", { value: async () => "a" });
  await click(button("Importér"));
  expect(onImport.mock.calls[0][4]).toEqual(["Cedertræ"]);
});

it("hides a read error from a file that was replaced", async () => {
  await open();
  const old = new File(["gammel"], "gammel.csv");
  let fail: (e: Error) => void = () => {};
  const text = new Promise<string>((_, reject) => {
    fail = reject;
  });
  Object.defineProperty(old, "text", { value: () => text });
  await chooseFile(old);
  await click(button("Tjek filen"));
  await chooseFile(new File(["ny"], "ny.csv"));
  await act(async () => fail(new Error("Filen kan ikke læses")));
  expect(container.querySelector('[role="alert"]')).toBeNull();
});
