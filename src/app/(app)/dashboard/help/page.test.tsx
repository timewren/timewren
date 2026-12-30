// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMessages } from "@/i18n/messages/load";

const mocks = vi.hoisted(() => ({ paysAlunta: true }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams("topic=settings"),
}));
vi.mock("@/hooks/useBillingEnabled", () => ({
  useBillingEnabled: () => ({ showOnboardingPrices: mocks.paysAlunta }),
}));
vi.mock("@/components/dashboard-nav", () => ({
  PageHeader: () => null,
  goToShortcuts: [],
}));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    useUtils: () => ({}),
    helpFeedback: {
      myFeedback: { useQuery: () => ({ data: {} }) },
      submit: { useMutation: () => ({ mutate: vi.fn() }) },
    },
  },
}));

import HelpPage from "./page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const QUESTIONS = {
  da: "Hvad sker der, når jeg opsiger mit abonnement?",
  en: "What happens when I cancel my subscription?",
};

async function open(locale: "da" | "en", paysAlunta: boolean) {
  mocks.paysAlunta = paysAlunta;
  const messages = await loadMessages(locale);
  await act(async () =>
    root.render(
      <NextIntlClientProvider
        locale={locale}
        messages={messages}
        timeZone="Europe/Copenhagen"
      >
        <HelpPage />
      </NextIntlClientProvider>,
    ),
  );
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((b) => b.textContent?.startsWith(QUESTIONS[locale]))
      ?.click(),
  );
  return container.textContent ?? "";
}

describe("hjælpens svar om opsigelse (#1763)", () => {
  it.each([
    [
      "da",
      "Er den seneste faktura ikke betalt",
      "Skiftet til Gratis sletter ingen data",
    ],
    [
      "en",
      "If the latest invoice is not paid",
      "Moving to Free deletes no data",
    ],
  ] as const)(
    "%s: nævner en ubetalt faktura, når der betales hos Alunta",
    async (locale, unpaid, data) => {
      const text = await open(locale, true);
      expect(text).toContain(unpaid);
      expect(text).toContain(data);
    },
  );

  it("vises ikke, når der ikke betales hos Alunta", async () => {
    const text = await open("da", false);
    expect(text).toContain("Hvad er virksomhedsprofilen?");
    expect(text).not.toContain(QUESTIONS.da);
  });
});
