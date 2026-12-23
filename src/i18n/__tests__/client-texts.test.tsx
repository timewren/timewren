import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Som i browserens bundt: "#i18n/text-catalogs" er lageret, ikke katalogerne.
vi.mock("#i18n/text-catalogs", () => import("../text-catalogs/browser"));
const toastWarning = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({
  toast: { warning: toastWarning, error: vi.fn(), dismiss: vi.fn() },
}));

import { clientLimitMessage } from "@/lib/billing/plan-gate";
import { formatTimeHuman } from "@/lib/format";
import { showUpdatePrompt } from "@/lib/pwa/update-prompt";
import { friendlyErrorMessage } from "@/lib/trpc/friendly-error";
import { ClientTexts } from "../ClientTexts";
import { withoutServerNamespaces } from "../client-messages";
import type { Locale } from "../config";
import { loadMessages } from "../messages/load";
import { publicClientMessages } from "../public-messages";
import { registerClientTexts } from "../text-catalogs/browser";

/** Det layoutet gør: beskederne i provideren og <ClientTexts> lige indenfor. */
function mount(locale: Locale, messages: Record<string, unknown>) {
  vi.stubGlobal("document", { documentElement: { lang: locale } });
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <ClientTexts>side</ClientTexts>
    </NextIntlClientProvider>,
  );
}

const networkError = () =>
  friendlyErrorMessage({ message: "Failed to fetch", data: null });

const EXPECTED = {
  da: { network: /forbindelse|internet|net/i, limit: /kunder/i },
  en: { network: /connection|internet|network|reach/i, limit: /clients/i },
  de: { network: /Verbindung|Internet|Netz/i, limit: /Kunden/i },
} as const;

describe("tekster i browseren", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    toastWarning.mockClear();
  });

  it.each(["da", "en", "de"] as const)(
    "netværksfejl, plangrænse og ny version følger sproget (%s)",
    async (locale) => {
      const all = await loadMessages(locale);
      mount(locale, withoutServerNamespaces(all));

      const sync = all.serverSync as { friendly: { network: string } };
      const format = all.sharedFormat as { update: { title: string } };
      expect(networkError()).toBe(sync.friendly.network);
      expect(networkError()).toMatch(EXPECTED[locale].network);
      expect(clientLimitMessage("gratis")).toMatch(EXPECTED[locale].limit);
      showUpdatePrompt("new_version");
      expect(toastWarning.mock.calls[0]?.[0]).toBe(format.update.title);
    },
  );

  it("offentlige sider har tRPC-klientens og formateringens tekster", () => {
    mount("en", publicClientMessages("en"));
    expect(networkError()).toMatch(EXPECTED.en.network);
    expect(formatTimeHuman(90)).not.toContain("sharedFormat");
  });

  it("en indlejret provider lægger til, og et sprogskift begynder forfra", async () => {
    const [da, en] = await Promise.all([
      loadMessages("da"),
      loadMessages("en"),
    ]);
    registerClientTexts("da", { serverSync: da.serverSync });
    registerClientTexts("da", { sharedLabels: da.sharedLabels });
    vi.stubGlobal("document", { documentElement: { lang: "da" } });
    expect(networkError()).toMatch(EXPECTED.da.network);
    expect(clientLimitMessage("gratis")).toMatch(EXPECTED.da.limit);
    registerClientTexts("en", { sharedLabels: en.sharedLabels });
    expect(clientLimitMessage("gratis", "da")).toMatch(EXPECTED.en.limit);
  });
});
