// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const EVENT_ID = "0123456789abcdef0123456789abcdef";
const captureException = vi.hoisted(() => vi.fn());

vi.mock("@sentry/nextjs", () => ({ captureException }));
vi.mock("next-intl", () => {
  const t = Object.assign((key: string) => key, { rich: (key: string) => key });
  return { useTranslations: () => t };
});

import AppError from "@/app/(app)/error";
import { parseBugbottleReport } from "@/lib/feedback/report";
import {
  OPEN_FEEDBACK_EVENT,
  type OpenFeedbackDetail,
} from "@/lib/feedback/types";
import { RouteError } from "./RouteError";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

async function render(element: React.ReactElement) {
  captureException.mockReset().mockReturnValue(EVENT_ID);
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(element));
  return container;
}

const error = new Error("bang");

afterEach(() => vi.unstubAllEnvs());

describe("fejlsider", () => {
  it("uden for dashboardet: neutral tekst, ingen 'skriv til mig', rapporteret én gang", async () => {
    const page = await render(<AppError error={error} reset={() => {}} />);

    expect(page.textContent).toContain("neutralBody");
    expect(page.textContent).not.toContain("writeToMe");
    expect(captureException).toHaveBeenCalledExactlyOnceWith(error);
  });

  it("lover kun, at fejlen er sendt, når fejlsporing er slået til", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
    const off = await render(<RouteError error={error} reset={() => {}} />);
    expect(off.textContent).toContain("errorBodyUnsent");

    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://k@example.test/1");
    const on = await render(<RouteError error={error} reset={() => {}} />);
    expect(on.textContent).not.toContain("errorBodyUnsent");
  });

  it("åbner panelet som fejlrapport med id'et på den sendte fejl", async () => {
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://k@example.test/1");
    const opened: OpenFeedbackDetail[] = [];
    const panel = (e: Event) => {
      e.preventDefault();
      opened.push((e as CustomEvent<OpenFeedbackDetail>).detail);
    };
    window.addEventListener(OPEN_FEEDBACK_EVENT, panel);
    const page = await render(<RouteError error={error} reset={() => {}} />);

    const button = [...page.querySelectorAll("button")].find(
      (b) => b.textContent === "writeToMe",
    );
    await act(async () => button?.click());

    expect(opened).toEqual([{ type: "bug", errorEventId: EVENT_ID }]);
    window.removeEventListener(OPEN_FEEDBACK_EVENT, panel);
  });
});

describe("fejl-id i rapporten", () => {
  const report = (errorEventId: string) =>
    parseBugbottleReport({
      type: "bug",
      message: "Siden gik i stykker",
      context: { url: "https://x.test", viewport: "1x1", userAgent: "t" },
      errorEventId,
    });

  it("gemmes, når det er gyldigt, og droppes ellers uden at afvise rapporten", () => {
    const good = report(EVENT_ID);
    const bad = report("kunde@example.com");

    expect(good.ok && good.input.context.errorEventId).toBe(EVENT_ID);
    expect(bad.ok).toBe(true);
    expect(bad.ok && bad.input.context.errorEventId).toBeUndefined();
  });
});
