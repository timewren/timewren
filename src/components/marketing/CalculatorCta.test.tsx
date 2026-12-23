// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import forms from "@/i18n/messages/da/forms.json";
import { ArbejdstimerBeregner } from "./ArbejdstimerBeregner";
import { MarketingIntlProvider } from "./MarketingIntlProvider";
import { MinutterTilTimerBeregner } from "./MinutterTilTimerBeregner";
import { TimeloenBeregner } from "./TimeloenBeregner";
import { TimeprisBeregner } from "./TimeprisBeregner";
import { TimerPrMaanedBeregner } from "./TimerPrMaanedBeregner";
import { ToolUsageTracker } from "./ToolUsageTracker";

const container = document.createElement("div");
const root = createRoot(container);
afterEach(async () => {
  await act(async () => root.render(null));
  vi.unstubAllGlobals();
});

async function change(id: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(`#${id}`);
  if (!input) throw new Error(id);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it.each([
  ["timeloen-beregner", TimeloenBeregner, ["tl-timer-a"]],
  ["timeloen-beregner", TimeloenBeregner, ["tl-time"]],
  ["minutter-til-timer", MinutterTilTimerBeregner, ["mt-decimal"]],
  ["minutter-til-timer", MinutterTilTimerBeregner, ["mt-timer", "mt-minutter"]],
  ["minutter-til-timer", MinutterTilTimerBeregner, ["mt-timepris"]],
] as const)(
  "requires a valid edited result for %s (%#)",
  async (tool, Calculator, fields) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    await act(async () =>
      root.render(
        <MarketingIntlProvider locale="da" messages={{ forms }}>
          <ToolUsageTracker tool={tool}>
            <Calculator />
          </ToolUsageTracker>
        </MarketingIntlProvider>,
      ),
    );
    const link = () =>
      container.querySelector(`a[href*="register?kilde=${tool}"]`);
    expect(link()).toBeNull();
    for (const id of fields) await change(id, "");
    expect(link()).toBeNull();
    await change(fields[0], "12");
    expect(link()?.hasAttribute("data-calculator-result")).toBe(true);
    await change(fields[0], "");
    expect(link()).toBeNull();
  },
);

async function show(tool: string, calculator: React.ReactNode) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await act(async () =>
    root.render(
      <MarketingIntlProvider locale="da" messages={{ forms }}>
        <ToolUsageTracker tool={tool}>{calculator}</ToolUsageTracker>
      </MarketingIntlProvider>,
    ),
  );
}

/** Klikker uden at forlade siden og giver linkets adresse tilbage. */
async function clickLink(selector: string) {
  const link = container.querySelector<HTMLAnchorElement>(selector);
  if (!link) throw new Error(selector);
  link.addEventListener("click", (e) => e.preventDefault(), { once: true });
  await act(async () =>
    link.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    ),
  );
  return link.href;
}

it.each([
  [
    "minutter-til-timer",
    <MinutterTilTimerBeregner key="a" />,
    [
      ["mt-timer", "2"],
      ["mt-minutter", "17"],
    ],
    "2 t 17 min",
    137,
  ],
  [
    "minutter-til-timer",
    <MinutterTilTimerBeregner key="b" />,
    [["mt-decimal", "3,7"]],
    "3 t 42 min",
    222,
  ],
  [
    "arbejdstimer-beregner",
    <ArbejdstimerBeregner key="c" />,
    [
      ["at-start", "09:00"],
      ["at-end", "12:43"],
    ],
    "3 t 13 min",
    193,
  ],
] as const)(
  "%s tager resultatet med i en cookie og aldrig i adressen (%#)",
  async (tool, calculator, fields, text, minutes) => {
    await show(tool, calculator);
    for (const [id, value] of fields) await change(id, value);
    expect(container.textContent).toContain(text);
    // Intet gemmes, før den besøgende selv går videre.
    expect(document.cookie).not.toContain("tt_udkast");
    const href = await clickLink("[data-calculator-result]");
    expect(document.cookie).toContain(`tt_udkast=${minutes}`);
    expect(new URL(href).search).toBe(`?kilde=${tool}`);
    // biome-ignore lint/suspicious/noDocumentCookie: rydder testens cookie
    document.cookie = "tt_udkast=; path=/; max-age=0";
  },
);

it("mere end et døgn følger ikke med som én registrering", async () => {
  await show("minutter-til-timer", <MinutterTilTimerBeregner />);
  await change("mt-timer", "30");
  await clickLink("[data-calculator-result]");
  expect(document.cookie).not.toContain("tt_udkast");
});

it("timelønnen er udfyldt i timeprisberegneren uden at stå i linket", async () => {
  await show("timeloen-beregner", <TimeloenBeregner />);
  await change("tl-maaned", "41250");
  await change("tl-timer-a", "32");
  const href = await clickLink('a[href^="/timepris-beregner"]');
  expect(new URL(href, "https://timetrack.dk").search).toBe("");
  await show("timepris-beregner", <TimeprisBeregner />);
  const value = (id: string) =>
    container.querySelector<HTMLInputElement>(`#${id}`)?.value;
  expect(value("tp-income")).toBe("41250");
  expect(value("tp-hours")).toBe("32");
  // Næste besøg starter med beregnerens egne tal.
  await act(async () => root.render(null));
  await show("timepris-beregner", <TimeprisBeregner />);
  expect(value("tp-income")).toBe("40000");
});

it("arbejdstimer pr. måned giver en timeseddel med den valgte norm", async () => {
  const blobs: Blob[] = [];
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    blobs.push(blob as Blob);
    return "blob:test";
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  await show(
    "arbejdstimer-pr-maaned",
    <TimerPrMaanedBeregner years={[2027]} />,
  );
  const button = (text: string) =>
    [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.startsWith(text),
    );
  expect(button("Hent timeseddel")).toBeUndefined();
  await act(async () => button("30 t")?.click());
  await act(async () => button("Hent timeseddel")?.click());
  const csv = await blobs[0].text();
  expect(csv).toContain("04-01-2027;mandag;;;;;;;6;");
  expect(csv).toContain("01-01-2027;fredag;;;;;;;0;Nytårsdag");
  vi.restoreAllMocks();
});
