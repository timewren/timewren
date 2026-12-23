import { createTranslator } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import chrome from "@/i18n/messages/da/chrome.json";
import { Footer } from "./Footer";

vi.mock("next-intl/server", () => ({
  getTranslations: async () =>
    createTranslator({
      locale: "da",
      messages: { chrome },
      namespace: "chrome.footer",
    }),
}));

describe("footerens kalenderlinks", () => {
  it("peger på 2027 og hubben, ikke på sidste år", async () => {
    const html = renderToStaticMarkup(await Footer());
    expect(html).toContain('href="/arbejdsdage-2027"');
    expect(html).toContain('href="/arbejdsdage"');
    expect(html).not.toContain('href="/arbejdsdage-2026"');
  });
});
