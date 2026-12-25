import { render } from "@react-email/render";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { PasswordChangedEmail } from "./PasswordChangedEmail";

const mail = (hasApiKeys: boolean, locale: string) =>
  render(
    createElement(PasswordChangedEmail, {
      userName: "Test",
      changedAt: new Date("2026-12-24T10:00:00.000Z"),
      dashboardUrl: "https://app.example.test/dashboard",
      hasApiKeys,
      locale,
    }),
  );

describe("mail om ændret adgangskode", () => {
  it.each([
    ["da", "Dine API-nøgler virker stadig"],
    ["en", "Your API keys still work"],
  ])(
    "nævner API-nøgler på %s, kun når kontoen har nogen",
    async (locale, text) => {
      const link = "https://app.example.test/dashboard/settings/api";
      const withKeys = await mail(true, locale);
      expect(withKeys).toContain(text);
      expect(withKeys).toContain(link);
      const without = await mail(false, locale);
      expect(without).not.toContain(text);
      expect(without).not.toContain(link);
    },
  );
});
