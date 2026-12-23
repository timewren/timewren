import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  FREE_MAX_ACTIVE_CLIENTS,
  FREE_MAX_SEATS,
} from "@/lib/billing/plan-limits";
import Page, { metadata } from "./(marketing)/timeregistrering-app/page";

vi.mock("@/components/marketing/SEOPageLayout", async () => {
  const { createElement: h } = await import("react");
  return {
    SEOPageLayout: (p: {
      title: ReactNode;
      subtitle?: string;
      heroExtra?: ReactNode;
    }) =>
      h(
        "header",
        null,
        h("h1", null, p.title),
        h("p", null, p.subtitle),
        p.heroExtra,
      ),
  };
});

describe("app-siden og søgningen efter en gratis app", () => {
  const title = (metadata.title as { absolute: string }).absolute;
  const html = renderToStaticMarkup(createElement(Page));

  it("siger gratis i titlen og holder den under 60 tegn", () => {
    expect(title).toMatch(/gratis/i);
    expect(title.length).toBeLessThanOrEqual(60);
    expect(metadata.description?.length).toBeLessThanOrEqual(155);
  });

  it("nævner gratisplanens grænser fra konfigurationen i introen", () => {
    expect(html).toMatch(/<h1>[^<]*gratis/i);
    expect(html).toContain(
      `op til ${FREE_MAX_SEATS} brugere og ${FREE_MAX_ACTIVE_CLIENTS} kunder`,
    );
  });

  it("har butiksmærkerne øverst", () => {
    expect(html).toContain("apps.apple.com");
    expect(html).toContain("Google Play");
  });
});
