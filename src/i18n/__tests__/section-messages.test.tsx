import { NextIntlClientProvider, useTranslations } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import {
  dashboardMessages,
  enterpriseSectionMessages,
} from "../client-messages";
import { loadMessages } from "../messages/load";
import { SectionMessages } from "../SectionMessages";

function Texts() {
  const common = useTranslations("common");
  const section = useTranslations("enterpriseReports");
  return (
    <p>
      {common("loading")}|{section("columns.hours.label")}
    </p>
  );
}

it("giver enterprise-sektionen både sine egne og de fælles tekster", async () => {
  const all = await loadMessages("da");
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale="da" messages={dashboardMessages(all)}>
      <SectionMessages messages={enterpriseSectionMessages(all)}>
        <Texts />
      </SectionMessages>
    </NextIntlClientProvider>,
  );
  const text = (path: string) =>
    path
      .split(".")
      .reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], all);
  expect(html).toBe(
    `<p>${text("common.loading")}|${text("enterpriseReports.columns.hours.label")}</p>`,
  );
});
