import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { legalPagesT } from "@/i18n/legal-text";
import { subProcessors } from "@/lib/legal/sub-processors";

// Fejlrapporteringen gik fra Sentry (USA) til Fejlspor (Mahope, Hetzner i EU).
// Databehandlerne kommer fra den fælles liste (sub-processors.test.tsx); her
// holdes afsnittet om indholdet af en fejlrapport. Sentry må kun nævnes om de
// ældre mobilapps, som stadig sendte dertil i december 2026.
const OLD_APP =
  "Mobilappen i version 1.0.2 og tidligere sender fejlrapporter til Sentry i USA.";
// Rækken på listen over databehandlere. Den er mærket "Uden for EU".
const OLD_APP_ROW = {
  name: "Functional Software, Inc. / Sentry (USA)",
  purpose: "Fejlrapporter fra mobilappen i version 1.0.2 og tidligere.",
};

vi.mock("@/components/Navigation", () => ({ Navigation: () => null }));
vi.mock("@/components/Footer", () => ({ Footer: () => null }));

const { default: PrivacyPage } = await import("./privacy/page");
const { default: GDPRPage } = await import("./gdpr/page");
const { default: TillidPage } = await import("./tillid/page");

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

describe("TimeTracks juridiske sider: fejlrapporter via Fejlspor", () => {
  const t = legalPagesT("da");

  it("/privacy viser katalogets afsnit om fejlovervågning", () => {
    const shown = text(renderToStaticMarkup(<PrivacyPage />));
    expect(shown).toContain(t("privacy.errorMonitoring"));
    expect(shown).toContain(OLD_APP);
    expect(shown).toContain(OLD_APP_ROW.purpose);
    expect(
      shown.replaceAll(OLD_APP, "").replaceAll(OLD_APP_ROW.name, ""),
    ).not.toContain("Sentry");
  });

  it.each([
    ["/gdpr", GDPRPage],
    ["/tillid", TillidPage],
  ])("%s nævner Fejlspor og kun Sentry for ældre mobilapps", (_path, Page) => {
    const shown = text(renderToStaticMarkup(<Page />));
    expect(shown).toContain("Fejlspor (Mahope, Danmark)");
    expect(shown).toContain(OLD_APP_ROW.purpose);
    expect(shown.replaceAll(OLD_APP_ROW.name, "")).not.toContain("Sentry");
  });

  it("Sentry står uden for EU, og Fejlspor gør ikke", () => {
    const core = subProcessors("core");
    expect(core.find((p) => p.id === "sentry")).toMatchObject({
      ...OLD_APP_ROW,
      location: "USA",
      outsideEu: true,
    });
    expect(core.find((p) => p.id === "fejlspor")?.outsideEu).toBe(false);
  });

  it("kataloget findes på engelsk", () => {
    const en = legalPagesT("en");
    expect(en("privacy.errorMonitoring")).toContain("Hetzner in the EU");
  });
});
