import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { legalCopyT } from "@/i18n/legal-copy";

vi.mock("@/components/Navigation", () => ({ Navigation: () => null }));
vi.mock("@/components/Footer", () => ({ Footer: () => null }));
vi.mock("@/lib/brands/timewren-site-copy", async (original) => ({
  ...(await original<typeof import("@/lib/brands/timewren-site-copy")>()),
  MAIL_CORRECTED_ON: "2027-01-05",
}));

const pages = {
  "/privacy": (await import("@/app/(marketing)/privacy/page")).default,
  "/gdpr": (await import("@/app/(marketing)/gdpr/page")).default,
  "/tillid": (await import("@/app/(marketing)/tillid/page")).default,
};

describe("noten om rettelsen", () => {
  it.each(Object.entries(pages))("%s har dato og note", (_path, Page) => {
    const text = renderToStaticMarkup(<Page />).replace(/<[^>]+>/g, "");
    expect(text).toContain("Sidst opdateret: 5. januar 2027");
    for (const key of ["backup", "scaleway"] as const) {
      expect(text).toContain(
        legalCopyT()(`corrections.${key}`, { date: "5. januar 2027" }),
      );
    }
  });
});
