import { Window } from "happy-dom";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { STORE_APPS } from "@/lib/app-stores";
import { mailBrandFor } from "@/lib/email/mail-brand";
import { renderEmail } from "@/lib/email/render-email";
import { DripDayTwoEmail } from "./DripDayTwoEmail";

afterEach(() => vi.unstubAllEnvs());

it.each([
  [
    "timetrack",
    "da",
    "Start timeren i dag",
    "Chrome-udvidelse",
    "iPhone og iPad",
    "Computer",
    "https://timetrack.dk",
    "6812371822",
    "dk.mahoje.timetrack",
  ],
  [
    "timewren",
    "en",
    "Start the timer today",
    "Chrome extension",
    "iPhone and iPad",
    "Desktop",
    "https://timewren.com",
    "6832757501",
    "com.mahoje.timewren",
  ],
] as const)(
  "renders separate, usable links for %s in HTML and text",
  async (key, locale, button, extension, ios, desktop, site, id, androidPackage) => {
    vi.stubEnv("NEXT_PUBLIC_BRAND", "timetrack");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.timetrack.dk");
    const mb = mailBrandFor(key);
    const unsubscribeUrl = `${mb.appUrl}/api/unsubscribe?token=preview`;
    const { html, text } = await renderEmail(
      createElement(DripDayTwoEmail, {
        mailBrand: mb,
        locale,
        userName: "Mette",
        dashboardUrl: mb.dashboardUrl,
        unsubscribeUrl,
      }),
    );
    const window = new Window({
      settings: {
        disableJavaScriptEvaluation: true,
        disableCSSFileLoading: true,
        disableIframePageLoading: true,
      },
    });
    const document = new window.DOMParser().parseFromString(html, "text/html");
    const anchors = Array.from(document.querySelectorAll("a"));
    const plain = text.replace(/\s+/g, " ");
    for (const [label, url] of [
      [button, `${mb.dashboardUrl}?start=timer#hjem-hurtigstart`],
      // Only TimeTrack has a store listing (#1302).
      ...(key === "timetrack"
        ? [
            [
              extension,
              "https://chromewebstore.google.com/detail/omfnfamlmdfaobhcphdfhcnihcllekof",
            ],
          ]
        : []),
      [ios, `https://apps.apple.com/app/id${id}`],
      [
        "Android",
        `https://play.google.com/store/apps/details?id=${androidPackage}`,
      ],
      [desktop, `${site}/download`],
    ]) {
      expect(
        anchors
          .find((a) => a.textContent.trim() === label)
          ?.getAttribute("href"),
      ).toBe(url);
      expect(plain).toContain(`${label} ${url}`);
    }
    if (key === "timewren") {
      expect(html).not.toContain("chromewebstore.google.com");
      expect(plain).not.toContain(extension);
    }
    expect(html).toContain(`href="${unsubscribeUrl}"`);
    expect(text).toContain(unsubscribeUrl);
  },
);
it.each([
  ["timetrack", "https://instance.example/dashboard"],
  [
    "timewren",
    "https://play.google.com/store/apps/details?id=com.mahoje.timewren",
  ],
] as const)(
  "links to compatible mobile clients on self-hosted %s",
  async (key, android) => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://instance.example");
    const dashboardUrl = "https://instance.example/dashboard";
    const { html, text } = await renderEmail(
      createElement(DripDayTwoEmail, {
        mailBrand: mailBrandFor(key),
        dashboardUrl,
        userName: "Test",
        locale: "en",
      }),
    );
    expect(html).toContain(`href="${android}"`);
    expect(text.replace(/\s+/g, " ")).toContain(`Android ${android}`);
    expect(html).not.toContain("apps.apple.com");
    expect(text.replace(/\s+/g, " ")).toContain(
      `iPhone and iPad ${dashboardUrl}`,
    );
  },
);

it.each(["timetrack", "timewren"] as const)(
  "keeps both Android and desktop links when Play is unavailable for %s",
  async (key) => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.timetrack.dk");
    const app = STORE_APPS[key];
    const live = app.playLive;
    const mb = mailBrandFor(key);
    try {
      app.playLive = false;
      const { text } = await renderEmail(
        createElement(DripDayTwoEmail, {
          mailBrand: mb,
          dashboardUrl: mb.dashboardUrl,
          userName: "Test",
          locale: "en",
        }),
      );
      const download =
        key === "timetrack"
          ? "https://timetrack.dk/download"
          : "https://timewren.com/download";
      expect(text.replace(/\s+/g, " ")).toContain(
        `Android ${download} Desktop ${download}`,
      );
    } finally {
      app.playLive = live;
    }
  },
);
