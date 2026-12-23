import { createElement } from "react";
import { expect, it } from "vitest";
import { mailBrandFor } from "@/lib/email/mail-brand";
import { renderEmail } from "@/lib/email/render-email";
import { MAIL_DARK, MAIL_STATUS_DARK } from "./brand";
import { DripNeedHelpEmail } from "./DripNeedHelpEmail";
import { EmailCallout, EmailShell, EmailStatusText } from "./EmailShell";

function contrast(a: string, b: string) {
  const luminance = (hex: string) => {
    const [r, g, blue] = [1, 3, 5].map((i) => {
      const s = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * blue;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

it.each(Object.entries(MAIL_STATUS_DARK))(
  "%s can be read in dark mode, as a word and as a box",
  async (tone, colours) => {
    expect(contrast(colours.text, MAIL_DARK.card)).toBeGreaterThan(4.5);
    expect(contrast(MAIL_DARK.text, colours.bg)).toBeGreaterThan(4.5);

    const { html } = await renderEmail(
      createElement(
        EmailShell,
        { preview: "x" } as Parameters<typeof EmailShell>[0],
        createElement(
          EmailStatusText,
          { tone } as Parameters<typeof EmailStatusText>[0],
          "Status",
        ),
        createElement(
          EmailCallout,
          { tone } as Parameters<typeof EmailCallout>[0],
          "Boks",
        ),
      ),
    );
    expect(html).toContain(`class="tt-status-${tone}"`);
    expect(html).toContain(`class="tt-status-box tt-box-${tone}"`);
    expect(html).toContain(`.tt-status-${tone} { color: ${colours.text}`);
    expect(html).toContain(`.tt-box-${tone} { background-color: ${colours.bg}`);
  },
);

it("a personal mail has one h1", async () => {
  const { html } = await renderEmail(
    createElement(DripNeedHelpEmail, {
      userName: "Mette",
      hasTimeEntries: false,
    }),
  );
  expect(html.match(/<h1/g)).toHaveLength(1);
});

it("a TimeWren mail uses TimeWren's green, a TimeTrack mail does not", async () => {
  const render = (key: string) =>
    renderEmail(
      createElement(
        EmailShell,
        { preview: "x", mailBrand: mailBrandFor(key) } as Parameters<
          typeof EmailShell
        >[0],
        "Tekst",
      ),
    );
  expect((await render("timewren")).html).toContain("#3F5A3A");
  expect((await render("timetrack")).html).not.toContain("#3F5A3A");
});
