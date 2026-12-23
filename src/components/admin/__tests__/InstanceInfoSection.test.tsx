import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import da from "@/i18n/messages/da/adminSettings.json";
import en from "@/i18n/messages/en/adminSettings.json";
import { InstanceInfoSection } from "../InstanceInfoSection";

const state = vi.hoisted(() => ({ encryptionKeyValid: true }));
vi.mock("../InstanceOperations", () => ({ InstanceOperations: () => null }));
vi.mock("@/providers/trpc-provider", () => ({
  trpc: {
    admin: {
      getInstanceInfo: { useQuery: () => ({ data: { ...state } }) },
    },
  },
}));

const render = (locale: "da" | "en", encryptionKeyValid: boolean) => {
  state.encryptionKeyValid = encryptionKeyValid;
  return renderToStaticMarkup(
    <NextIntlClientProvider
      locale={locale}
      timeZone="Europe/Copenhagen"
      messages={{ adminSettings: locale === "da" ? da : en }}
    >
      <InstanceInfoSection />
    </NextIntlClientProvider>,
  );
};

describe("InstanceInfoSection", () => {
  it("warns about an unusable ENCRYPTION_KEY only when there is one", () => {
    expect(render("da", false)).toContain("ENCRYPTION_KEY på serveren");
    expect(render("en", false)).toContain('role="alert"');
    expect(render("en", true)).not.toContain('role="alert"');
  });
});
