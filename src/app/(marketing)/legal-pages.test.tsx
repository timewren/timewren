import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { legalPagesT } from "@/i18n/legal-text";

// Fejlrapporteringen gik fra Sentry (USA) til Fejlspor (Mahope, Hetzner i EU).
// Databehandlerne kommer fra den fælles liste (sub-processors.test.tsx); her
// holdes afsnittet om indholdet af en fejlrapport og fraværet af Sentry.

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
    expect(shown).not.toContain("Sentry");
  });

  it.each([
    ["/gdpr", GDPRPage],
    ["/tillid", TillidPage],
  ])("%s nævner Fejlspor og ikke Sentry", (_path, Page) => {
    const shown = text(renderToStaticMarkup(<Page />));
    expect(shown).toContain("Fejlspor (Mahope, Danmark)");
    expect(shown).not.toContain("Sentry");
  });

  it("kataloget findes på engelsk", () => {
    const en = legalPagesT("en");
    expect(en("privacy.errorMonitoring")).toContain("Hetzner in the EU");
  });
});
