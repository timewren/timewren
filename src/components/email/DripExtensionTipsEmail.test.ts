import { createElement } from "react";
import { expect, it } from "vitest";
import { STORE_APPS } from "@/lib/app-stores";
import { mailBrandFor } from "@/lib/email/mail-brand";
import { renderEmail } from "@/lib/email/render-email";
import { DripExtensionTipsEmail } from "./DripExtensionTipsEmail";

// Cron sender mailen til ethvert brand med en butiksside, så knappen skal følge
// modtagerens brand (#1302).
it("linker til modtagerbrandets egen butiksside", async () => {
  const app = STORE_APPS.timewren;
  const before = app.extensionUrl;
  const listing = "https://chromewebstore.google.com/detail/timewren-test";
  try {
    app.extensionUrl = listing;
    const { html } = await renderEmail(
      createElement(DripExtensionTipsEmail, {
        mailBrand: mailBrandFor("timewren"),
        userName: "Test",
      }),
    );
    expect(html).toContain(`href="${listing}"`);
    expect(html).not.toContain(STORE_APPS.timetrack.extensionUrl);
  } finally {
    app.extensionUrl = before;
  }
});
